import { CompatibilityEngine, isProven } from '@eventschema/compatibility';
import { EventSchemaError, errorMessage, formatEventRef, type RegExpFactory } from '@eventschema/core';
import {
  createFormatRegistry,
  type FormatRegistry,
  findUnknownFields,
  type ParsedSchema,
  type PayloadCodec,
  type PayloadValidator,
  type ValidationIssue,
} from '@eventschema/schema-engine';
import { LruCache } from './cache.js';
import { applyRules } from './rules.js';
import { ValidationStatistics } from './statistics.js';
import {
  DEFAULT_VALIDATION,
  type PayloadRule,
  type ResolvedSchema,
  type SchemaRef,
  type SchemaResolver,
  type ValidationResult,
  type ValidationSettings,
} from './types.js';

export interface EventValidatorOptions extends Partial<ValidationSettings> {
  resolver: SchemaResolver;
  formats?: FormatRegistry;
  compatibility?: CompatibilityEngine;
  rules?: PayloadRule[];
  /** Pattern engine for schemas and rules. Pass a linear-time one when schemas are untrusted. */
  regExp?: RegExpFactory;
  /** Number of compiled schema versions kept in memory. */
  cacheSize?: number;
  statistics?: ValidationStatistics;
}

export interface ValidationRequest {
  schema: SchemaRef;
  payload: unknown;
}

export interface BatchResult {
  results: ValidationResult[];
  summary: { total: number; valid: number; invalid: number; outcomes: Record<string, number> };
}

interface Prepared {
  parsed: ParsedSchema;
  validator: PayloadValidator;
  /** Set once bytes are read or written, because building a codec can take longer than using it. */
  codec?: PayloadCodec;
}

const YIELD_EVERY = 500;
const describeRef = (ref: SchemaRef): string =>
  `${ref.event ?? ref.id ?? 'unnamed schema'}${ref.version === undefined || ref.version === 'latest' ? '' : ` version ${ref.version}`}`;

/** Validates payloads against registered schema versions, compiling each version once. */
export class EventValidator {
  readonly statistics: ValidationStatistics;
  readonly #resolver: SchemaResolver;
  readonly #formats: FormatRegistry;
  readonly #compatibility: CompatibilityEngine;
  readonly #rules: PayloadRule[];
  readonly #regExp: RegExpFactory | undefined;
  readonly #defaults: ValidationSettings;
  readonly #prepared: LruCache<string, Prepared>;
  readonly #readable: LruCache<string, { ok: boolean; reasons: ValidationIssue[] }>;

  constructor(options: EventValidatorOptions) {
    const {
      resolver,
      formats,
      compatibility,
      rules,
      regExp,
      cacheSize = 500,
      statistics,
      ...settings
    } = options;
    this.#resolver = resolver;
    this.#formats = formats ?? createFormatRegistry();
    this.#compatibility = compatibility ?? new CompatibilityEngine();
    this.#rules = rules ?? [];
    this.#regExp = regExp;
    this.#defaults = { ...DEFAULT_VALIDATION, ...settings };
    this.#prepared = new LruCache(cacheSize);
    this.#readable = new LruCache(cacheSize);
    this.statistics = statistics ?? new ValidationStatistics();
  }

  /** Finds the schema that a reference stands for, as validation would. */
  resolve(ref: SchemaRef): Promise<ResolvedSchema | null> {
    return this.#resolver.resolve(ref);
  }

  /** Validates one payload. Problems with the event are outcomes; only infrastructure failures throw. */
  async validate(
    ref: SchemaRef,
    payload: unknown,
    overrides: Partial<ValidationSettings> = {},
  ): Promise<ValidationResult> {
    const settings = { ...this.#defaults, ...overrides };
    const schema = await this.#resolver.resolve(ref);
    const started = performance.now();
    const result = schema
      ? await this.#validateResolved(schema, payload, settings, started)
      : unresolved(`No schema is registered for ${describeRef(ref)}.`, started);
    this.statistics.record(result);
    return result;
  }

  /** Decodes wire bytes with the codec of the schema's format, then validates the value. */
  async validateBytes(
    ref: SchemaRef,
    bytes: Uint8Array,
    overrides: Partial<ValidationSettings> = {},
  ): Promise<{ result: ValidationResult; payload: unknown }> {
    const schema = await this.#resolver.resolve(ref);
    if (schema && this.#formats.has(schema.format)) {
      const started = performance.now();
      let payload: unknown;
      try {
        const strictness = overrides.strictness ?? this.#defaults.strictness;
        const failFast = overrides.failFast ?? this.#defaults.failFast;
        payload = this.#codec(this.#prepare(schema, strictness, failFast)).decode(bytes);
      } catch (error) {
        const result = finish('invalid_payload', schema, started, {
          message: `The bytes could not be decoded as ${schema.format}.`,
          errors: [{ path: '', code: 'decode', message: errorMessage(error), severity: 'error' }],
        });
        this.statistics.record(result);
        return { result, payload: undefined };
      }
      return { result: await this.validate(ref, payload, overrides), payload };
    }
    return { result: await this.validate(ref, undefined, overrides), payload: undefined };
  }

  /** Encodes a payload for the wire, the way the format of the schema does it. Throws if it does not fit. */
  encode(schema: ResolvedSchema, payload: unknown): Uint8Array {
    const { strictness, failFast } = this.#defaults;
    return this.#codec(this.#prepare(schema, strictness, failFast)).encode(payload);
  }

  #codec(prepared: Prepared): PayloadCodec {
    prepared.codec ??= this.#formats.codec(prepared.parsed);
    return prepared.codec;
  }

  /** Validates many payloads, and lets other work run in between. */
  async validateBatch(
    requests: readonly ValidationRequest[],
    overrides: Partial<ValidationSettings> = {},
  ): Promise<BatchResult> {
    const results: ValidationResult[] = [];
    for await (const { result } of this.validateStream(requests, overrides)) results.push(result);
    const outcomes: Record<string, number> = {};
    for (const { outcome } of results) outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    const valid = outcomes.valid ?? 0;
    return { results, summary: { total: results.length, valid, invalid: results.length - valid, outcomes } };
  }

  /**
   * Validates a stream in order, one item at a time. Reads no further than the consumer asks for, so
   * back-pressure reaches the source and memory use does not grow with the length of the stream.
   */
  async *validateStream<T extends ValidationRequest>(
    requests: Iterable<T> | AsyncIterable<T>,
    overrides: Partial<ValidationSettings> = {},
  ): AsyncGenerator<{ request: T; result: ValidationResult }> {
    let count = 0;
    for await (const request of requests) {
      yield { request, result: await this.validate(request.schema, request.payload, overrides) };
      if (++count % YIELD_EVERY === 0) await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async #validateResolved(
    schema: ResolvedSchema,
    payload: unknown,
    settings: ValidationSettings,
    started: number,
  ): Promise<ValidationResult> {
    if (!this.#formats.has(schema.format)) {
      return finish('unsupported_format', schema, started, {
        message: `Schema format "${schema.format}" is not supported by this validator.`,
      });
    }
    const warnings: ValidationIssue[] = [];
    const deprecated = schema.state === 'deprecated';
    if (deprecated && settings.onDeprecated !== 'allow') {
      const replacement = schema.deprecation?.replacementVersion;
      const message = [
        `Version ${schema.version} of ${schema.event} is deprecated.`,
        schema.deprecation?.message,
        replacement ? `Use version ${replacement}.` : undefined,
      ]
        .filter(Boolean)
        .join(' ');
      if (settings.onDeprecated === 'reject')
        return finish('deprecated_schema', schema, started, { message });
      warnings.push({ path: '', code: 'deprecated_schema', message, severity: 'warning' });
    }
    if (settings.readerVersion !== undefined && settings.readerVersion !== schema.version) {
      const readable = await this.#checkReader(schema, settings.readerVersion);
      if (!readable.ok) {
        return finish('compatibility_violation', schema, started, {
          message: `A consumer built for version ${settings.readerVersion} cannot read version ${schema.version} of ${schema.event}.`,
          errors: readable.reasons,
          warnings,
        });
      }
    }

    const { validator, parsed } = this.#prepare(schema, settings.strictness, settings.failFast);
    let issues: ValidationIssue[];
    try {
      issues = validator.validate(payload);
      if (settings.strictness === 'strict' && !(settings.failFast && issues.length > 0)) {
        const known = new Set(issues.map((i) => i.path));
        issues = issues.concat(
          findUnknownFields(parsed.schema, payload, 'error').filter((i) => !known.has(i.path)),
        );
      }
      if (this.#rules.length > 0 && !(settings.failFast && issues.length > 0)) {
        const context = { event: schema.event, namespace: schema.namespace, version: schema.version };
        issues = issues.concat(applyRules(this.#rules, payload, context, this.#regExp));
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      issues = [
        { path: '', code: 'max_depth', message: 'is nested too deeply to validate', severity: 'error' },
      ];
    }
    const errors = issues.filter((i) => i.severity === 'error');
    warnings.push(...issues.filter((i) => i.severity === 'warning'));
    const limit = settings.failFast ? 1 : settings.maxIssues;
    return finish(errors.length > 0 ? 'invalid_payload' : 'valid', schema, started, {
      message:
        errors.length > 0
          ? `The payload does not match ${schema.event} version ${schema.version}: ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}.`
          : `The payload matches ${schema.event} version ${schema.version}.`,
      errors: errors.slice(0, limit),
      warnings: warnings.slice(0, settings.maxIssues),
      omitted: Math.max(0, errors.length - limit) + Math.max(0, warnings.length - settings.maxIssues),
    });
  }

  #prepare(
    schema: ResolvedSchema,
    strictness: ValidationSettings['strictness'],
    failFast: boolean,
  ): Prepared {
    const assertFormats = strictness !== 'lenient';
    const key = `${schema.format}|${schema.fingerprint}|${assertFormats}|${failFast}`;
    let prepared = this.#prepared.get(key);
    if (!prepared) {
      const parsed = this.#formats.parse(schema.format, schema.source, schema.formatOptions);
      const validator = this.#formats.compile(parsed, {
        assertFormats,
        failFast,
        ...(this.#regExp ? { regExp: this.#regExp } : {}),
      });
      prepared = { parsed, validator };
      this.#prepared.set(key, prepared);
    }
    return prepared;
  }

  async #checkReader(
    writer: ResolvedSchema,
    readerVersion: number,
  ): Promise<{ ok: boolean; reasons: ValidationIssue[] }> {
    const key = `${writer.id}|${readerVersion}|${writer.version}`;
    const known = this.#readable.get(key);
    if (known) return known;
    const reader = await this.#resolver.resolve({ id: writer.id, version: readerVersion });
    if (!reader) {
      throw new EventSchemaError(
        'VERSION_NOT_FOUND',
        `readerVersion ${readerVersion} of ${formatEventRef({ namespace: writer.namespace, name: writer.event })} does not exist`,
      );
    }
    const parse = (s: ResolvedSchema) => this.#formats.parse(s.format, s.source, s.formatOptions).schema;
    const { changes, backward } = this.#compatibility.compare(parse(writer), parse(reader));
    const verdict = {
      ok: isProven(backward),
      reasons: changes
        .filter((c) => !isProven(c.backward.verdict))
        .map(
          (c): ValidationIssue => ({
            path: c.path,
            code: c.backward.rule,
            message: c.backward.reason,
            severity: 'error',
          }),
        ),
    };
    this.#readable.set(key, verdict);
    return verdict;
  }
}

function unresolved(message: string, started: number): ValidationResult {
  return {
    outcome: 'unknown_schema',
    valid: false,
    message,
    schema: null,
    errors: [],
    warnings: [],
    omittedIssues: 0,
    durationMs: performance.now() - started,
  };
}

function finish(
  outcome: ValidationResult['outcome'],
  schema: ResolvedSchema,
  started: number,
  details: { message: string; errors?: ValidationIssue[]; warnings?: ValidationIssue[]; omitted?: number },
): ValidationResult {
  return {
    outcome,
    valid: outcome === 'valid',
    message: details.message,
    schema: {
      id: schema.id,
      namespace: schema.namespace,
      event: schema.event,
      version: schema.version,
      format: schema.format,
      deprecated: schema.state === 'deprecated',
    },
    errors: details.errors ?? [],
    warnings: details.warnings ?? [],
    omittedIssues: details.omitted ?? 0,
    durationMs: performance.now() - started,
  };
}
