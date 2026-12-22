import { isPlainObject, type JsonObject, type JsonValue } from '@eventschema/core';

const SINGLE = [
  'additionalProperties',
  'additionalItems',
  'contains',
  'contentSchema',
  'else',
  'if',
  'items',
  'not',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
];
const LISTS = ['allOf', 'anyOf', 'oneOf', 'prefixItems', 'items'];
const MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'];
/** Keywords whose subschemas apply to the same value as the schema that contains them. */
const IN_PLACE_SINGLE = ['if', 'then', 'else', 'not'];
const IN_PLACE_LISTS = ['allOf', 'anyOf', 'oneOf'];
const IN_PLACE_MAPS = ['dependentSchemas', 'dependencies'];

export const escapePointer = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1');

export interface Subschema {
  pointer: string;
  schema: JsonObject;
}

function* children(schema: JsonObject, pointer: string, singles: string[], lists: string[], maps: string[]) {
  for (const key of singles) {
    if (isPlainObject(schema[key])) yield { pointer: `${pointer}/${key}`, schema: schema[key] as JsonObject };
  }
  for (const key of lists) {
    const list = schema[key];
    if (!Array.isArray(list)) continue;
    for (const [i, item] of list.entries()) {
      if (isPlainObject(item)) yield { pointer: `${pointer}/${key}/${i}`, schema: item as JsonObject };
    }
  }
  for (const key of maps) {
    const map = schema[key];
    if (!isPlainObject(map)) continue;
    for (const [name, item] of Object.entries(map)) {
      if (isPlainObject(item)) {
        yield { pointer: `${pointer}/${key}/${escapePointer(name)}`, schema: item as JsonObject };
      }
    }
  }
}

/** Direct subschemas of a schema, in a fixed keyword order. */
export function subschemas(schema: JsonObject, pointer: string): Iterable<Subschema> {
  return children(schema, pointer, SINGLE, LISTS, MAPS);
}

export function inPlaceSubschemas(schema: JsonObject, pointer: string): Iterable<Subschema> {
  return children(schema, pointer, IN_PLACE_SINGLE, IN_PLACE_LISTS, IN_PLACE_MAPS);
}

/** Every schema object inside a schema, including itself. Does not follow references. */
export function* walkSchema(schema: JsonValue, pointer = ''): Generator<Subschema> {
  if (!isPlainObject(schema)) return;
  const stack: Subschema[] = [{ pointer, schema: schema as JsonObject }];
  while (stack.length > 0) {
    const next = stack.pop()!;
    yield next;
    stack.push(...[...subschemas(next.schema, next.pointer)].reverse());
  }
}

/** Copies a schema and rewrites each `$ref` in a schema position. Data such as `enum` is left alone. */
export function mapRefs(schema: JsonValue, rewrite: (ref: string, pointer: string) => string): JsonValue {
  const copy = structuredClone(schema);
  for (const { schema: node, pointer } of walkSchema(copy)) {
    if (typeof node.$ref === 'string') node.$ref = rewrite(node.$ref, pointer);
  }
  return copy;
}
