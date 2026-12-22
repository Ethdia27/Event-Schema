import { type Field, resolveNode, type SchemaNode, type UniversalSchema } from '@eventschema/core';
import type { ValidationIssue } from './adapter.js';
import { joinPath } from './documents.js';
import { isRecord } from './formats/compiled-walk.js';

/** Names under which a field may appear in a payload. Protobuf JSON accepts two spellings. */
export function payloadNames(field: Field): string[] {
  const jsonName = field.extensions?.jsonName;
  return typeof jsonName === 'string' && jsonName !== field.name ? [jsonName, field.name] : [field.name];
}

/**
 * Finds payload fields that the schema does not describe. Most formats tolerate them, so this is a
 * separate pass that callers opt into.
 */
export function findUnknownFields(
  schema: UniversalSchema,
  payload: unknown,
  severity: ValidationIssue['severity'],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const visit = (nodes: SchemaNode[], value: unknown, path: string): void => {
    // A union is explored as the set of its variants: a field is known if any variant describes it.
    const options = nodes.flatMap((node) => flatten(schema, node));
    if (options.some((n) => n.kind === 'any' || (n.opaque && Object.keys(n.opaque).length > 0))) return;
    if (Array.isArray(value)) {
      const arrays = options.filter((n) => n.kind === 'array');
      value.forEach((item, i) => {
        const items = arrays.map((a) => a.prefix?.[i] ?? a.items);
        if (items.length > 0) visit(items, item, `${path}[${i}]`);
      });
      return;
    }
    if (!isRecord(value)) return;
    const maps = options.filter((n) => n.kind === 'map');
    const objects = options.filter((n) => n.kind === 'object');
    if (maps.length === 0 && objects.length === 0) return;
    for (const [key, child] of Object.entries(value)) {
      const candidates: SchemaNode[] = maps.map((m) => m.values);
      for (const object of objects) {
        const field = object.fields.find((f) => payloadNames(f).includes(key));
        if (field) candidates.push(field.schema);
        else if (typeof object.additional === 'object') candidates.push(object.additional);
      }
      const at = joinPath(path, key);
      if (candidates.length > 0) visit(candidates, child, at);
      else
        issues.push({ path: at, code: 'unknown_field', message: 'is not described by the schema', severity });
    }
  };
  visit([schema.root], payload, '');
  return issues;
}

function flatten(
  schema: UniversalSchema,
  node: SchemaNode,
  depth = 0,
): Array<Exclude<SchemaNode, { kind: 'ref' }>> {
  const target = resolveNode(schema, node);
  if (target.kind !== 'union' || depth > 8) return [target];
  return target.variants.flatMap((v) => flatten(schema, v, depth + 1));
}
