import type { Field, ObjectNode, SchemaNode, UniversalSchema } from '@eventschema/core';
import type { ValidationIssue } from '../adapter.js';
import { joinPath, preview } from '../documents.js';

/** Appends issues for one value. Returning early after the first issue is the caller's decision. */
export type Check = (value: unknown, path: string, issues: ValidationIssue[]) => void;

/** The parts of payload validation that differ between formats without a JSON Schema validator. */
export interface WalkHooks {
  scalar(node: SchemaNode): Check;
  enumeration(node: Extract<SchemaNode, { kind: 'enum' }>): Check;
  union(node: Extract<SchemaNode, { kind: 'union' }>, variants: Check[]): Check;
  /** Property names under which a field may appear in the payload; the first is canonical. */
  fieldNames(field: Field): string[];
  mapKey(node: SchemaNode): Check | null;
  /** Removes a wrapper that an encoding puts around optional values. */
  unwrap?(node: SchemaNode, value: unknown): unknown;
  /** Rules spanning several fields, such as Protobuf `oneof`. */
  object?(node: ObjectNode): Check | null;
}

export function issue(
  path: string,
  code: string,
  message: string,
  value?: unknown,
  expected?: string,
): ValidationIssue {
  return {
    path,
    code,
    message,
    severity: 'error',
    ...(expected === undefined ? {} : { expected }),
    ...(value === undefined ? {} : { actual: preview(value) }),
  };
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);

/** Turns a schema into nested closures once, so that validating a payload does no schema lookups. */
export function compileWalk(schema: UniversalSchema, hooks: WalkHooks): Check {
  const cache = new Map<string, Check>();

  const compile = (node: SchemaNode): Check => {
    const check = compileInner(node);
    if (!node.nullable) return check;
    const unwrap = hooks.unwrap;
    if (unwrap && node.kind !== 'union') {
      return (value, path, issues) => {
        if (value !== null) check(unwrap(node, value), path, issues);
      };
    }
    return (value, path, issues) => {
      if (value !== null) check(value, path, issues);
    };
  };

  const compileInner = (node: SchemaNode): Check => {
    switch (node.kind) {
      case 'ref': {
        const existing = cache.get(node.ref);
        if (existing) return existing;
        let target: Check = () => undefined;
        const lazy: Check = (value, path, issues) => target(value, path, issues);
        cache.set(node.ref, lazy);
        const definition = schema.definitions[node.ref];
        if (definition) target = compile(definition);
        return lazy;
      }
      case 'object':
        return compileObject(node);
      case 'array': {
        const item = compile(node.items);
        return (value, path, issues) => {
          if (!Array.isArray(value)) {
            issues.push(issue(path, 'type', 'must be an array', value, 'array'));
            return;
          }
          for (let i = 0; i < value.length; i++) item(value[i], `${path}[${i}]`, issues);
        };
      }
      case 'map': {
        const entry = compile(node.values);
        const key = hooks.mapKey(node.keys);
        return (value, path, issues) => {
          if (!isRecord(value)) {
            issues.push(issue(path, 'type', 'must be an object', value, 'map'));
            return;
          }
          for (const name of Object.keys(value)) {
            const at = joinPath(path, name);
            key?.(name, at, issues);
            entry(value[name], at, issues);
          }
        };
      }
      case 'union':
        return hooks.union(node, node.variants.map(compile));
      case 'enum':
        return hooks.enumeration(node);
      default:
        return hooks.scalar(node);
    }
  };

  const compileObject = (node: ObjectNode): Check => {
    const fields = node.fields.map((field) => ({
      field,
      names: hooks.fieldNames(field),
      check: compile(field.schema),
    }));
    const extra = hooks.object?.(node) ?? null;
    return (value, path, issues) => {
      if (!isRecord(value)) {
        issues.push(issue(path, 'type', 'must be an object', value, 'object'));
        return;
      }
      for (const { field, names, check } of fields) {
        const name = names.find((n) => value[n] !== undefined);
        if (name === undefined) {
          if (field.required) issues.push(issue(joinPath(path, names[0]!), 'required', 'is required'));
          continue;
        }
        check(value[name], joinPath(path, name), issues);
      }
      extra?.(value, path, issues);
    };
  };

  return compile(schema.root);
}
