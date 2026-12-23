import {
  contentHash,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  resolveNode,
  type UniversalSchema,
} from '@eventschema/core';
import type { ErrorObject, Options, ValidateFunction } from 'ajv';
import { Ajv } from 'ajv';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import draft06 from 'ajv/dist/refs/json-schema-draft-06.json' with { type: 'json' };
import addFormats from 'ajv-formats';
import {
  type CompileOptions,
  DEFAULT_LIMITS,
  type FormatAdapter,
  jsonCodec,
  type ParsedSchema,
  type ParseLimits,
  type PayloadValidator,
  type ValidationIssue,
} from '../adapter.js';
import {
  joinPath,
  ListLimit,
  parseDocument,
  parseError,
  pointerToPath,
  preview,
  tryParseDocument,
} from '../documents.js';
import { JsonSchemaConverter } from './json-schema-convert.js';
import { walkSchema } from './json-schema-walk.js';

export const DRAFTS = ['2020-12', '2019-09', '07', '06'] as const;
export type Draft = (typeof DRAFTS)[number];

export function detectDraft(document: JsonValue): Draft {
  const uri = isPlainObject(document) ? document.$schema : undefined;
  if (uri === undefined) return '2020-12';
  const known = /^https?:\/\/json-schema\.org\/(?:draft\/(2020-12|2019-09)|draft-(0[67]))\/schema#?$/.exec(
    String(uri),
  );
  const draft = known?.[1] ?? known?.[2];
  if (!draft) {
    throw parseError(
      `JSON Schema dialect ${JSON.stringify(uri)} is not supported`,
      { $schema: uri },
      `Supported drafts: ${DRAFTS.join(', ')}. Omit $schema to use 2020-12.`,
    );
  }
  return draft as Draft;
}

function createAjv(draft: Draft, options: Options): Ajv {
  const settings: Options = { strict: false, logger: false, unicodeRegExp: true, ...options };
  const Constructor = draft === '2020-12' ? Ajv2020 : draft === '2019-09' ? Ajv2019 : Ajv;
  const ajv = new Constructor(settings) as Ajv;
  if (draft === '06') ajv.addMetaSchema(draft06);
  // ajv-formats is published as CommonJS; its callable default sits one level deeper under NodeNext.
  (addFormats as unknown as { default: (a: Ajv) => void }).default(ajv);
  return ajv;
}

const metaValidators = new Map<Draft, Ajv>();
function metaValidator(draft: Draft): Ajv {
  let ajv = metaValidators.get(draft);
  if (!ajv) {
    ajv = createAjv(draft, { allErrors: true });
    metaValidators.set(draft, ajv);
  }
  return ajv;
}

/** Parses a JSON Schema held in memory. Wrapping formats use this after extracting a payload schema. */
export function parseJsonSchemaDocument(
  document: JsonValue,
  limits: ParseLimits,
): {
  schema: UniversalSchema;
  document: JsonValue;
} {
  if (!isPlainObject(document) && typeof document !== 'boolean') {
    throw parseError('A JSON Schema must be an object or a boolean');
  }
  const draft = detectDraft(document);
  const ajv = metaValidator(draft);
  if (!ajv.validateSchema(document as JsonObject)) {
    const problems = (ajv.errors ?? []).slice(0, 20).map((e) => ({
      pointer: `#${e.instancePath}`,
      message: Array.isArray(e.params.allowedValues)
        ? `must be one of ${e.params.allowedValues.join(', ')}`
        : (e.message ?? 'is invalid'),
    }));
    const first = problems[0];
    throw parseError(`Not a valid draft ${draft} JSON Schema: ${first?.pointer} ${first?.message}`, problems);
  }
  assertPatterns(document);
  const branches = new ListLimit(limits.maxBranches, 'options or parts');
  const definitions = new Set<string>();
  for (const { schema } of walkSchema(document)) {
    for (const list of [schema.allOf, schema.anyOf, schema.oneOf])
      if (Array.isArray(list)) branches.add(list.length);
    if (typeof schema.$ref === 'string') definitions.add(`ref ${schema.$ref}`);
    if (typeof schema.pattern === 'string') definitions.add(schema.pattern);
    if (isPlainObject(schema.patternProperties))
      for (const pattern of Object.keys(schema.patternProperties)) definitions.add(pattern);
  }
  if (definitions.size > limits.maxDefinitions)
    throw parseError(
      `The schema has ${definitions.size} different references and patterns; at most ${limits.maxDefinitions} are supported`,
    );
  const converter = new JsonSchemaConverter(document, 4 * limits.maxNodes);
  const root = converter.convertRoot();
  const source = isPlainObject(document) ? (document as JsonObject) : {};
  const schema: UniversalSchema = {
    format: 'json-schema',
    dialect: 'json-schema',
    root,
    definitions: converter.definitions,
    extensions: { 'json-schema': { draft, ...(typeof source.$id === 'string' ? { $id: source.$id } : {}) } },
    diagnostics: [],
  };
  if (typeof source.title === 'string') schema.name = source.title;
  if (typeof source.description === 'string') schema.description = source.description;
  const target = resolveNode(schema, root);
  if (target.kind !== 'object' && target.kind !== 'union') {
    schema.diagnostics.push({
      severity: 'warning',
      code: 'non_object_root',
      message: 'Event payloads are normally objects. Other root types cannot gain fields later.',
    });
  }
  if (target.extensions?.implicitType) {
    schema.diagnostics.push({
      severity: 'warning',
      code: 'implicit_type',
      message: 'The root schema has no "type", so it also accepts values that are not objects.',
    });
  }
  return { schema, document };
}

function assertPatterns(document: JsonValue): void {
  for (const { schema, pointer } of walkSchema(document)) {
    const patterns = [
      ...(typeof schema.pattern === 'string' ? [schema.pattern] : []),
      ...(isPlainObject(schema.patternProperties) ? Object.keys(schema.patternProperties) : []),
    ];
    for (const pattern of patterns) {
      try {
        new RegExp(pattern, 'u');
      } catch {
        throw parseError(`Invalid regular expression ${JSON.stringify(pattern)} at #${pointer}`, {
          pointer,
          pattern,
        });
      }
    }
  }
}

function usesUnevaluated(document: JsonValue): boolean {
  for (const { schema } of walkSchema(document))
    if (schema.unevaluatedProperties !== undefined || schema.unevaluatedItems !== undefined) return true;
  return false;
}

export function compileJsonSchema(document: JsonValue, options: CompileOptions): PayloadValidator {
  const settings: Options = {
    allErrors: !options.failFast,
    validateFormats: options.assertFormats !== false,
    validateSchema: false,
    verbose: true,
    // Copying the target of a reference to each place that uses it can turn a small schema into gigabytes.
    inlineRefs: 20,
  };
  // Both take far longer than they save on large schemas. The first is only needed for these keywords.
  if (!usesUnevaluated(document)) settings.unevaluated = false;
  settings.code = { optimize: false };
  if (options.regExp) {
    const factory = options.regExp;
    // Ajv shares compiled patterns by their string form, so each one must print as its own source.
    const engine = Object.assign(
      (pattern: string) => {
        const compiled = factory(pattern);
        return { test: (input: string) => compiled.test(input), toString: () => pattern };
      },
      { code: 'eventschemaRegExp' },
    );
    settings.code.regExp = engine as unknown as NonNullable<Options['code']>['regExp'] & object;
  }
  // A fresh instance per schema keeps `$id`s of unrelated schemas (and tenants) apart.
  const ajv = createAjv(detectDraft(document), settings);
  let validate: ValidateFunction;
  try {
    validate = ajv.compile(document as JsonObject);
  } catch (error) {
    throw parseError(`The schema cannot be compiled: ${(error as Error).message}`);
  }
  return {
    validate(payload) {
      return validate(payload) ? [] : toIssues(validate.errors ?? []);
    },
  };
}

function toIssues(errors: ErrorObject[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const error of errors) {
    if (error.keyword === 'if') continue; // The failing `then` or `else` branch reports the cause.
    const issue = toIssue(error);
    const key = `${issue.path}\0${issue.code}\0${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(issue);
  }
  return issues;
}

function toIssue(error: ErrorObject): ValidationIssue {
  const params = error.params as Record<string, JsonValue>;
  let path = pointerToPath(error.instancePath);
  let message = error.message ?? 'is invalid';
  let expected: JsonValue | undefined;
  let actual: JsonValue | undefined = preview(error.data);
  switch (error.keyword) {
    case 'required':
    case 'dependentRequired':
      path = joinPath(path, String(params.missingProperty));
      message = 'is required';
      actual = undefined;
      break;
    case 'additionalProperties':
    case 'unevaluatedProperties':
      path = joinPath(path, String(params.additionalProperty ?? params.unevaluatedProperty));
      message = 'is not a known field';
      actual = undefined;
      break;
    case 'type':
      expected = params.type;
      break;
    case 'enum':
      expected = params.allowedValues;
      message = `must be one of ${JSON.stringify(params.allowedValues)}`;
      break;
    case 'const':
      expected = params.allowedValue;
      message = `must be ${JSON.stringify(params.allowedValue)}`;
      break;
    case 'format':
      expected = params.format;
      break;
    case 'pattern':
      expected = params.pattern;
      break;
    default:
      if (params.limit !== undefined) expected = params.limit;
  }
  return {
    path,
    code: error.keyword,
    message,
    severity: 'error',
    ...(expected === undefined ? {} : { expected }),
    ...(actual === undefined ? {} : { actual }),
  };
}

const KEYWORDS = ['type', 'properties', '$defs', 'definitions', 'allOf', 'anyOf', 'oneOf', 'enum', '$ref'];

export const jsonSchemaAdapter: FormatAdapter = {
  id: 'json-schema',
  label: 'JSON Schema',
  fileExtensions: ['.json', '.yaml', '.yml'],
  detect(source) {
    const document = tryParseDocument(source, DEFAULT_LIMITS);
    if (!isPlainObject(document)) return 0;
    if (typeof document.$schema === 'string' && document.$schema.includes('json-schema.org')) return 1;
    if (isPlainObject(document.properties) || document.type === 'object') return 0.7;
    return KEYWORDS.some((k) => Object.hasOwn(document, k)) ? 0.4 : 0;
  },
  parse(source, options, limits): ParsedSchema {
    const parsed = parseJsonSchemaDocument(parseDocument(source, limits), limits);
    return {
      ...parsed,
      fingerprint: contentHash({ format: 'json-schema', options, document: parsed.document }),
    };
  },
  compile: (parsed, options) => compileJsonSchema(parsed.document as JsonValue, options),
  codec: () => jsonCodec,
};
