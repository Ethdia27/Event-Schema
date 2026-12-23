import { EventSchemaError, type FormatOptions } from '@eventschema/core';
import {
  type CompileOptions,
  DEFAULT_LIMITS,
  type FormatAdapter,
  type ParsedSchema,
  type ParseLimits,
  type PayloadCodec,
  type PayloadValidator,
  type SourceEntry,
} from './adapter.js';

const MIN_CONFIDENCE = 0.3;

/** Looks up format adapters and applies input limits before any adapter sees untrusted text. */
export class FormatRegistry {
  readonly #adapters = new Map<string, FormatAdapter>();
  readonly limits: ParseLimits;

  constructor(adapters: readonly FormatAdapter[] = [], limits: Partial<ParseLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: FormatAdapter): this {
    if (this.#adapters.has(adapter.id)) {
      throw new EventSchemaError('CONFLICT', `A format adapter named "${adapter.id}" is already registered`);
    }
    this.#adapters.set(adapter.id, adapter);
    return this;
  }

  list(): FormatAdapter[] {
    return [...this.#adapters.values()];
  }

  has(format: string): boolean {
    return this.#adapters.has(format);
  }

  get(format: string): FormatAdapter {
    const adapter = this.#adapters.get(format);
    if (!adapter) {
      throw new EventSchemaError('UNSUPPORTED_FORMAT', `Schema format "${format}" is not supported`, {
        hint: `Supported formats: ${[...this.#adapters.keys()].join(', ')}.`,
      });
    }
    return adapter;
  }

  /** Picks the adapter most confident in reading the source, or undefined when none is. */
  detect(source: string, filename?: string): FormatAdapter | undefined {
    let best: { adapter: FormatAdapter; score: number } | undefined;
    for (const adapter of this.#adapters.values()) {
      const score = adapter.detect(source, filename);
      if (score >= MIN_CONFIDENCE && (!best || score > best.score)) best = { adapter, score };
    }
    return best?.adapter;
  }

  parse(format: string, source: string, options: FormatOptions = {}): ParsedSchema {
    const adapter = this.get(format);
    this.#checkSize(source);
    return withoutOverflow(() => adapter.parse(source, options, this.limits));
  }

  listEntries(format: string, source: string): SourceEntry[] {
    const adapter = this.get(format);
    this.#checkSize(source);
    return adapter.listEntries?.(source, this.limits) ?? [];
  }

  compile(parsed: ParsedSchema, options: CompileOptions = {}): PayloadValidator {
    return withoutOverflow(() => this.get(parsed.schema.format).compile(parsed, options));
  }

  codec(parsed: ParsedSchema): PayloadCodec {
    return this.get(parsed.schema.format).codec(parsed);
  }

  #checkSize(source: string): void {
    const bytes = Buffer.byteLength(source);
    if (bytes > this.limits.maxSourceBytes) {
      throw new EventSchemaError(
        'PAYLOAD_TOO_LARGE',
        `Schema source is ${bytes} bytes; the limit is ${this.limits.maxSourceBytes}`,
      );
    }
  }
}

/** Long chains of references can exhaust the stack although the document itself is flat. */
function withoutOverflow<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new EventSchemaError(
      'SCHEMA_PARSE_ERROR',
      'The schema is nested too deeply, or refers in long chains',
    );
  }
}
