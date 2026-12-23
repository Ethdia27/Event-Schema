import {
  type Bound,
  type Constraints,
  canonicalize,
  deepEqual,
  type EnumNode,
  type Field,
  type JsonValue,
  jsonType,
  type ObjectNode,
  type SchemaNode,
  type UnionNode,
} from '@eventschema/core';

/**
 * Intersection of schema nodes, used to flatten `allOf`. `merge` returns null when the exact
 * intersection cannot be written in the universal model; the caller then keeps the keyword opaque.
 */
const MAX_VARIANTS = 16;

export interface MergeContext {
  deref(node: SchemaNode): SchemaNode | null;
  /** Counts what the result repeats from its parts, and throws once a schema repeats too much. */
  spend(copy: SchemaNode): void;
}

export const isImplicit = (node: SchemaNode): boolean => node.extensions?.implicitType === true;

export function mergeNodes(a: SchemaNode, b: SchemaNode, ctx: MergeContext, depth = 0): SchemaNode | null {
  if (depth > 24) return null;
  if (a.kind === 'ref' && b.kind === 'ref' && a.ref === b.ref && !a.nullable && !b.nullable) return a;
  if (a.kind === 'any' && isBare(a)) return b;
  if (b.kind === 'any' && isBare(b)) return a;
  const left = a.kind === 'ref' ? ctx.deref(a) : a;
  const right = b.kind === 'ref' ? ctx.deref(b) : b;
  if (!left || !right) return null;
  if (left.kind === 'never' || right.kind === 'never') return { kind: 'never' };

  const nullable = acceptsNull(left) && acceptsNull(right);
  const opaque = mergeOpaque(left.opaque, right.opaque);
  const finish = (node: SchemaNode | null): SchemaNode | null => {
    if (!node) return null;
    if (node.kind === 'never') return nullable ? { kind: 'null' } : node;
    ctx.spend(node);
    const { nullable: _n, opaque: _o, ...rest } = node;
    return {
      ...describe(left),
      ...describe(right),
      ...rest,
      ...(nullable && node.kind !== 'null' && node.kind !== 'any' ? { nullable: true } : {}),
      ...(opaque ? { opaque } : {}),
    } as SchemaNode;
  };

  if (left.kind === 'any') return finish(right);
  if (right.kind === 'any') return finish(left);
  if (left.kind === 'null' || right.kind === 'null') {
    return nullable ? finish({ kind: 'null' }) : { kind: 'never' };
  }
  if (left.kind === 'union' || right.kind === 'union') return finish(mergeUnion(left, right, ctx, depth));
  if (left.kind === 'enum' || right.kind === 'enum') return finish(mergeEnum(left, right));
  if (left.kind === 'object' && right.kind === 'object') return finish(mergeObjects(left, right, ctx, depth));
  if (left.kind === 'array' && right.kind === 'array') {
    if (left.prefix || right.prefix) return null;
    const items = mergeNodes(left.items, right.items, ctx, depth + 1);
    const constraints = mergeConstraints(left.constraints, right.constraints);
    if (!items || constraints === null) return null;
    return finish({
      ...withoutImplicit(left, right),
      kind: 'array',
      items,
      ...(constraints ? { constraints } : {}),
    });
  }
  if (left.kind === right.kind || isNumeric(left, right)) {
    const constraints = mergeConstraints(left.constraints, right.constraints);
    if (constraints === null) return null;
    const { constraints: _c, ...base } = left.kind === 'integer' ? left : right;
    return finish({
      ...base,
      ...withoutImplicit(left, right),
      ...(constraints ? { constraints } : {}),
    } as SchemaNode);
  }
  // Keywords of an untyped schema only constrain values of their own type, so the typed side wins.
  if (isImplicit(left) && isImplicit(right)) return null;
  if (isImplicit(left)) return finish(right);
  if (isImplicit(right)) return finish(left);
  return finish({ kind: 'never' });
}

function withoutImplicit(a: SchemaNode, b: SchemaNode): Partial<SchemaNode> {
  const { implicitType: _l, ...left } = a.extensions ?? {};
  const { implicitType: _r, ...right } = b.extensions ?? {};
  const extensions: Record<string, JsonValue> = { ...left, ...right };
  if (isImplicit(a) && isImplicit(b)) extensions.implicitType = true;
  return Object.keys(extensions).length > 0 ? { extensions } : { extensions: undefined };
}

function isNumeric(a: SchemaNode, b: SchemaNode): boolean {
  const numeric = (n: SchemaNode) => n.kind === 'integer' || n.kind === 'number';
  return numeric(a) && numeric(b);
}

function isBare(node: SchemaNode): boolean {
  return !node.opaque && !node.constraints;
}

function describe(node: SchemaNode): Partial<SchemaNode> {
  return {
    ...(node.title ? { title: node.title } : {}),
    ...(node.description ? { description: node.description } : {}),
    ...(node.deprecated ? { deprecated: true } : {}),
  };
}

export function acceptsNull(node: SchemaNode): boolean {
  return node.nullable === true || node.kind === 'null' || node.kind === 'any' || isImplicit(node);
}

function mergeOpaque(
  a: Record<string, JsonValue> | undefined,
  b: Record<string, JsonValue> | undefined,
): Record<string, JsonValue> | undefined {
  if (!a || !b) return a ?? b;
  const out: Record<string, JsonValue> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const existing = out[key];
    if (existing === undefined || deepEqual(existing, value)) out[key] = value;
    else {
      const both = [existing, value].map((v) => ({ v, k: canonicalize(v) }));
      both.sort((x, y) => (x.k < y.k ? -1 : 1));
      out[key] = { allOf: both.map((x) => x.v) };
    }
  }
  return out;
}

export function mergeConstraints(a?: Constraints, b?: Constraints): Constraints | undefined | null {
  if (!a || !b) return a ?? b;
  const out: Constraints = { ...a, ...b };
  const lower = tighter(a.lower, b.lower, (x, y) => x > y);
  const upper = tighter(a.upper, b.upper, (x, y) => x < y);
  if (lower) out.lower = lower;
  if (upper) out.upper = upper;
  for (const key of ['minLength', 'minItems', 'minProperties'] as const) {
    if (a[key] !== undefined && b[key] !== undefined) out[key] = Math.max(a[key], b[key]);
  }
  for (const key of ['maxLength', 'maxItems', 'maxProperties'] as const) {
    if (a[key] !== undefined && b[key] !== undefined) out[key] = Math.min(a[key], b[key]);
  }
  for (const key of ['multipleOf', 'pattern', 'format'] as const) {
    if (a[key] !== undefined && b[key] !== undefined && a[key] !== b[key]) return null;
  }
  if (a.uniqueItems || b.uniqueItems) out.uniqueItems = true;
  return out;
}

function tighter(a: Bound | undefined, b: Bound | undefined, wins: (x: number, y: number) => boolean) {
  if (!a || !b) return a ?? b;
  if (a.value === b.value) return { value: a.value, exclusive: a.exclusive || b.exclusive };
  return wins(a.value, b.value) ? a : b;
}

function mergeEnum(a: SchemaNode, b: SchemaNode): SchemaNode | null {
  const base = (a.kind === 'enum' ? a : b) as EnumNode;
  const other = a.kind === 'enum' ? b : a;
  const constraints = mergeConstraints(a.constraints, b.constraints);
  if (constraints === null) return null;
  const common = other.kind === 'enum' ? new Set(other.values.map((v) => v.value)) : null;
  const keep =
    common !== null
      ? base.values.filter((v) => common.has(v.value))
      : isImplicit(other)
        ? base.values
        : base.values.filter((v) => matchesKind(v.value, other));
  if (keep.length === 0) return { kind: 'never' };
  return { ...base, values: keep, ...(constraints ? { constraints } : {}) };
}

function matchesKind(value: unknown, node: SchemaNode): boolean {
  const type = jsonType(value);
  return type === node.kind || (node.kind === 'number' && type === 'integer');
}

function mergeUnion(a: SchemaNode, b: SchemaNode, ctx: MergeContext, depth: number): SchemaNode | null {
  const left = a.kind === 'union' ? a : null;
  const right = b.kind === 'union' ? b : null;
  if (left && right && left.mode !== right.mode) return null;
  const lefts = left ? left.variants : [a];
  const rights = right ? right.variants : [b];
  if (lefts.length * rights.length > MAX_VARIANTS) return null;
  const variants: SchemaNode[] = [];
  for (const l of lefts) {
    for (const r of rights) {
      const merged = mergeNodes(l, r, ctx, depth + 1);
      if (!merged) return null;
      if (merged.kind !== 'never') variants.push(merged);
    }
  }
  if (variants.length === 0) return { kind: 'never' };
  if (variants.length === 1) return variants[0]!;
  const { variants: _v, discriminator: _d, ...rest } = (left ?? right) as UnionNode;
  return { ...rest, variants };
}

function mergeObjects(a: ObjectNode, b: ObjectNode, ctx: MergeContext, depth: number): SchemaNode | null {
  const constraints = mergeConstraints(a.constraints, b.constraints);
  if (constraints === null) return null;
  const asNode = (value: ObjectNode['additional']): SchemaNode =>
    value === true ? { kind: 'any' } : value === false ? { kind: 'never' } : value;
  const additionalNode = mergeNodes(asNode(a.additional), asNode(b.additional), ctx, depth + 1);
  if (!additionalNode) return null;
  const additional: ObjectNode['additional'] =
    additionalNode.kind === 'never'
      ? false
      : additionalNode.kind === 'any' && isBare(additionalNode)
        ? true
        : additionalNode;

  // `additionalProperties` does not apply to names matched by the same schema's `patternProperties`.
  const hasPatterns = (o: ObjectNode) => o.opaque?.patternProperties !== undefined && o.additional !== true;
  if (hasPatterns(a) || hasPatterns(b)) return null;

  const [lefts, rights] = [a, b].map((o) => new Map(o.fields.map((f) => [f.name, f]))) as [
    Map<string, Field>,
    Map<string, Field>,
  ];
  const names = [...new Set([...lefts.keys(), ...rights.keys()])];
  const fields: Field[] = [];
  for (const name of names) {
    const left = lefts.get(name);
    const right = rights.get(name);
    const schema = mergeNodes(
      left?.schema ?? asNode(a.additional),
      right?.schema ?? asNode(b.additional),
      ctx,
      depth + 1,
    );
    if (!schema) return null;
    const required = Boolean(left?.required || right?.required);
    if (schema.kind === 'never') {
      if (required) return { kind: 'never' };
      if (additional === false) continue;
    }
    const fallback = right?.default ?? left?.default;
    const description = right?.description ?? left?.description;
    fields.push({
      ...(left ?? right)!,
      name,
      schema,
      required,
      ...(fallback ? { default: fallback } : {}),
      ...(description ? { description } : {}),
      ...(left?.deprecated || right?.deprecated ? { deprecated: true } : {}),
    });
  }
  return {
    ...withoutImplicit(a, b),
    kind: 'object',
    fields,
    additional,
    ...(constraints ? { constraints } : {}),
  } as ObjectNode;
}
