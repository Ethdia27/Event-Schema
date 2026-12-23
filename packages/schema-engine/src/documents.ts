import { EventSchemaError, errorMessage, isPlainObject, type JsonValue } from '@eventschema/core';
import { parse as parseYaml } from 'yaml';
import type { ParseLimits } from './adapter.js';

export function parseError(message: string, details?: unknown, hint?: string): EventSchemaError {
  return new EventSchemaError('SCHEMA_PARSE_ERROR', message, {
    ...(details === undefined ? {} : { details }),
    ...(hint === undefined ? {} : { hint }),
  });
}

/** Parses JSON or YAML and enforces the structural limits. */
export function parseDocument(source: string, limits: ParseLimits): JsonValue {
  let document: unknown;
  const trimmed = source.trimStart();
  if (trimmed === '') throw parseError('The schema source is empty');
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      document = JSON.parse(source);
    } catch (error) {
      throw parseError(`The schema is not valid JSON: ${errorMessage(error)}`);
    }
  } else {
    try {
      document = parseYaml(source, { maxAliasCount: 50 });
    } catch (error) {
      throw parseError(`The schema is not valid JSON or YAML: ${errorMessage(error)}`);
    }
  }
  assertLimits(document, limits);
  return document as JsonValue;
}

function assertLimits(document: unknown, limits: ParseLimits): void {
  let count = 0;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: document, depth: 0 }];
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    if (++count > limits.maxNodes) throw parseError(`The schema has more than ${limits.maxNodes} values`);
    if (value === null || typeof value !== 'object') continue;
    if (depth >= limits.maxDepth)
      throw parseError(`The schema is nested deeper than ${limits.maxDepth} levels`);
    if (!Array.isArray(value) && !isPlainObject(value)) {
      throw parseError('The schema contains values that JSON cannot represent');
    }
    for (const child of Object.values(value)) stack.push({ value: child, depth: depth + 1 });
  }
}

/** Parses without throwing, for format detection. */
export function tryParseDocument(source: string, limits: ParseLimits): JsonValue | undefined {
  try {
    return parseDocument(source, limits);
  } catch {
    return undefined;
  }
}

export function unescapePointer(segment: string): string {
  return decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Resolves a JSON pointer such as `/components/schemas/Order`. */
export function resolvePointer(document: unknown, pointer: string): unknown {
  if (pointer === '' || pointer === '/') return document;
  let current: unknown = document;
  for (const raw of pointer.replace(/^\//, '').split('/')) {
    if (current === null || typeof current !== 'object') return undefined;
    const key = unescapePointer(raw);
    if (!Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Converts a JSON pointer into the path notation used in reports: `items[0].sku`. */
export function pointerToPath(pointer: string): string {
  if (pointer === '') return '';
  let path = '';
  for (const raw of pointer.slice(1).split('/'))
    path = joinPath(path, raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  return path;
}

export function joinPath(base: string, segment: string | number): string {
  if (typeof segment === 'number' || /^\d+$/.test(segment)) return `${base}[${segment}]`;
  return base ? `${base}.${segment}` : segment;
}

/** Shortens a value for display in an issue so that reports never echo whole payloads. */
export function preview(value: unknown): JsonValue {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value as JsonValue;
  if (typeof value === 'string') return value.length > 80 ? `${value.slice(0, 77)}...` : value;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value instanceof Uint8Array) return `bytes(${value.length})`;
  return typeof value === 'object' ? 'object' : String(value);
}

/** Counts the lengths of several lists against one limit, by the sum of their squares. */
export class ListLimit {
  #left: number;
  readonly #limit: number;
  readonly #items: string;

  constructor(limit: number, items: string) {
    this.#left = limit * limit;
    this.#limit = limit;
    this.#items = items;
  }

  add(length: number): void {
    this.#left -= length * length;
    if (this.#left >= 0) return;
    throw parseError(
      length > this.#limit
        ? `The schema has a list of ${length} ${this.#items}; at most ${this.#limit} are supported`
        : `The schema has too many long lists of ${this.#items}`,
    );
  }
}
