import type { FormatOptions, JsonValue, RegExpFactory, UniversalSchema } from '@eventschema/core';

export interface ParsedSchema {
  schema: UniversalSchema;
  /** The format-native document. Only the adapter that produced it may interpret it. */
  document: unknown;
  /** Hash of the normalised content, including the format options. */
  fingerprint: string;
}

export interface ValidationIssue {
  /** Location in the payload, e.g. `items[0].sku`. Empty for the payload itself. */
  path: string;
  /** Stable machine-readable reason, e.g. `required`, `type`, `enum`. */
  code: string;
  message: string;
  severity: 'error' | 'warning';
  expected?: JsonValue;
  actual?: JsonValue;
}

export interface CompileOptions {
  /** Stop at the first issue instead of collecting all of them. */
  failFast?: boolean;
  /** Assert string formats such as `email` and `date-time`. Defaults to true. */
  assertFormats?: boolean;
  /** Pattern engine. Servers that compile untrusted schemas should pass a linear-time one. */
  regExp?: RegExpFactory;
}

export interface PayloadValidator {
  validate(payload: unknown): ValidationIssue[];
}

/** Converts between wire bytes and payload values. */
export interface PayloadCodec {
  encode(payload: unknown): Uint8Array;
  decode(bytes: Uint8Array): unknown;
}

/** One selectable event inside a source that can describe several, such as an AsyncAPI document. */
export interface SourceEntry {
  name: string;
  description?: string;
  /** Pass these to `parse` to select the entry. */
  options: FormatOptions;
}

export interface ParseLimits {
  maxSourceBytes: number;
  maxDepth: number;
  maxNodes: number;
  /**
   * The most options or parts in one `allOf`, `anyOf`, `oneOf` or Avro union. Several long lists count
   * together, by the sum of their squares, because that is how the cost of compiling them grows.
   */
  maxBranches: number;
  /** The most different references and patterns in one JSON Schema. */
  maxDefinitions: number;
  /** The most fields in one Protobuf message. Several long messages count together in the same way. */
  maxMessageFields: number;
}

export const DEFAULT_LIMITS: ParseLimits = {
  maxSourceBytes: 1_048_576,
  maxDepth: 128,
  maxNodes: 50_000,
  maxBranches: 500,
  maxDefinitions: 2500,
  maxMessageFields: 2500,
};

/**
 * Everything the platform needs to know about a schema format. Register an implementation with
 * `FormatRegistry` to add a format; no other package has to change.
 */
export interface FormatAdapter {
  readonly id: string;
  readonly label: string;
  readonly fileExtensions: readonly string[];
  /** How confident the adapter is that it can read the source, from 0 to 1. Must not throw. */
  detect(source: string, filename?: string): number;
  /** Throws `EventSchemaError` with code `SCHEMA_PARSE_ERROR` for malformed input. */
  parse(source: string, options: FormatOptions, limits: ParseLimits): ParsedSchema;
  compile(parsed: ParsedSchema, options: CompileOptions): PayloadValidator;
  codec(parsed: ParsedSchema): PayloadCodec;
  /** Lists the events in a source. Formats with one event per source can omit this. */
  listEntries?(source: string, limits: ParseLimits): SourceEntry[];
}

export const jsonCodec: PayloadCodec = {
  encode: (payload) => new TextEncoder().encode(JSON.stringify(payload)),
  decode: (bytes) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
};
