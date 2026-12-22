import type { JsonPrimitive, JsonValue } from './json.js';

/**
 * The universal schema model.
 *
 * Every format adapter converts its source into this representation. The model covers what the supported
 * formats have in common. Whatever a format can express beyond that is preserved in `extensions`
 * (informative) or `opaque` (affects which data is accepted, but cannot be reasoned about here).
 */
export interface UniversalSchema {
  /** Identifier of the adapter that produced this schema, e.g. `avro`. */
  format: string;
  /** Which compatibility rules apply. Differs from `format` for wrappers such as AsyncAPI. */
  dialect: string;
  /** Short name of the root type, when the source declares one. */
  name?: string;
  namespace?: string;
  description?: string;
  root: SchemaNode;
  /**
   * Further contracts that travel with the payload, such as message headers. Each part names its own
   * dialect because an Avro payload can carry headers described with JSON Schema.
   */
  parts?: Record<string, { dialect: string; root: SchemaNode }>;
  /** Media type of the encoded payload, when the source declares one. */
  contentType?: string;
  /** Named types that `ref` nodes point to. */
  definitions: Record<string, SchemaNode>;
  /** Document-level information without a universal equivalent, keyed by format. */
  extensions: Record<string, JsonValue>;
  diagnostics: Diagnostic[];
}

export interface Diagnostic {
  severity: 'info' | 'warning';
  code: string;
  message: string;
  path?: string;
}

export interface NodeBase {
  name?: string;
  namespace?: string;
  aliases?: string[];
  /** The type name used by the source format, e.g. `sint32` or `long`. */
  native?: string;
  /** Meaning layered over the physical type, e.g. `timestamp-millis`, `decimal`, `uuid`. */
  logicalType?: string;
  nullable?: boolean;
  title?: string;
  description?: string;
  deprecated?: boolean;
  constraints?: Constraints;
  /** Assertions that restrict valid data but that the model does not interpret. */
  opaque?: Record<string, JsonValue>;
  /** Informative format-specific data. Changes here never affect compatibility on their own. */
  extensions?: Record<string, JsonValue>;
}

export interface Bound {
  value: number;
  exclusive: boolean;
}

export interface Constraints {
  lower?: Bound;
  upper?: Bound;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minProperties?: number;
  maxProperties?: number;
  /** Exact byte length (Avro `fixed`). */
  size?: number;
  precision?: number;
  scale?: number;
}

export type ScalarKind = 'null' | 'boolean' | 'integer' | 'number' | 'string' | 'bytes' | 'any' | 'never';

export interface ScalarNode extends NodeBase {
  kind: ScalarKind;
}

export interface EnumValue {
  value: JsonPrimitive;
  /** Wire number, for formats that number their enum values. */
  number?: number;
  description?: string;
  deprecated?: boolean;
}

export interface EnumNode extends NodeBase {
  kind: 'enum';
  values: EnumValue[];
  /** Value a reader substitutes for one it does not know. */
  default?: { value: JsonPrimitive };
  /** True when readers must tolerate unknown values (proto3 enums). */
  open?: boolean;
}

export interface ArrayNode extends NodeBase {
  kind: 'array';
  items: SchemaNode;
  /** Positional item schemas (JSON Schema `prefixItems`). `items` then applies to the rest. */
  prefix?: SchemaNode[];
}

export interface MapNode extends NodeBase {
  kind: 'map';
  keys: SchemaNode;
  values: SchemaNode;
}

export interface Field {
  name: string;
  schema: SchemaNode;
  /** The field must be present in encoded data. */
  required: boolean;
  /** Wrapped so that a `null` default differs from no default. */
  default?: { value: JsonValue };
  aliases?: string[];
  /** Wire identifier (Protobuf field number). */
  id?: number;
  /** Mutually exclusive group the field belongs to (Protobuf `oneof`). */
  group?: string;
  description?: string;
  deprecated?: boolean;
  extensions?: Record<string, JsonValue>;
}

export interface ObjectNode extends NodeBase {
  kind: 'object';
  fields: Field[];
  /** What happens to properties that are not listed in `fields`. */
  additional: boolean | SchemaNode;
  /** Wire identifiers and names that must not be reused. */
  reserved?: { ids: Array<[number, number]>; names: string[] };
}

export interface UnionNode extends NodeBase {
  kind: 'union';
  mode: 'anyOf' | 'oneOf';
  variants: SchemaNode[];
  discriminator?: string;
}

export interface RefNode extends NodeBase {
  kind: 'ref';
  /** Key into `UniversalSchema.definitions`. */
  ref: string;
}

export type SchemaNode = ScalarNode | EnumNode | ArrayNode | MapNode | ObjectNode | UnionNode | RefNode;
export type NodeKind = SchemaNode['kind'];

/** Follows `ref` nodes until it reaches a concrete node. Annotations on the reference win. */
export function resolveNode(schema: UniversalSchema, node: SchemaNode): Exclude<SchemaNode, RefNode> {
  const seen = new Set<string>();
  let nullable = false;
  let current: SchemaNode = node;
  while (current.kind === 'ref') {
    if (seen.has(current.ref)) return { kind: 'any', description: `Circular alias ${current.ref}` };
    seen.add(current.ref);
    nullable ||= current.nullable === true;
    const target: SchemaNode | undefined = schema.definitions[current.ref];
    if (!target) return { kind: 'any', description: `Unresolved reference ${current.ref}` };
    current = target;
  }
  return nullable && !current.nullable ? { ...current, nullable: true } : current;
}

/** A short, human-readable type label such as `array<Address>` or `string (uuid) | null`. */
export function describeType(node: SchemaNode): string {
  const base = (() => {
    switch (node.kind) {
      case 'ref':
        return node.name ?? node.ref;
      case 'array':
        return `array<${describeType(node.items)}>`;
      case 'map':
        return `map<${describeType(node.keys)}, ${describeType(node.values)}>`;
      case 'union':
        return node.variants.map(describeType).join(' | ') || 'never';
      case 'enum':
        return node.name
          ? `enum ${node.name}`
          : `enum(${node.values.map((v) => String(v.value)).join(', ')})`;
      case 'object':
        return node.name ? `object ${node.name}` : 'object';
      default:
        return node.native ?? node.kind;
    }
  })();
  const refined = node.logicalType ? `${base} (${node.logicalType})` : base;
  return node.nullable ? `${refined} | null` : refined;
}

export interface FieldEntry {
  path: string;
  field: Field;
  node: Exclude<SchemaNode, RefNode>;
  depth: number;
}

/**
 * Lists every field reachable from the root in document order. Recursive types are entered once per
 * branch, so the walk always terminates.
 */
export function listFields(schema: UniversalSchema, limit = 10_000): FieldEntry[] {
  const out: FieldEntry[] = [];
  const visit = (node: SchemaNode, path: string, stack: readonly string[], depth: number): void => {
    if (out.length >= limit) return;
    let trail = stack;
    if (node.kind === 'ref') {
      if (stack.includes(node.ref)) return;
      trail = [...stack, node.ref];
    }
    const target = resolveNode(schema, node);
    switch (target.kind) {
      case 'object':
        for (const field of target.fields) {
          if (out.length >= limit) return;
          const fieldPath = path ? `${path}.${field.name}` : field.name;
          out.push({ path: fieldPath, field, node: resolveNode(schema, field.schema), depth });
          visit(field.schema, fieldPath, trail, depth + 1);
        }
        if (typeof target.additional === 'object') visit(target.additional, `${path}{}`, trail, depth + 1);
        break;
      case 'array':
        target.prefix?.forEach((item, i) => {
          visit(item, `${path}[${i}]`, trail, depth);
        });
        visit(target.items, `${path}[]`, trail, depth);
        break;
      case 'map':
        visit(target.values, `${path}{}`, trail, depth);
        break;
      case 'union':
        for (const [i, variant] of target.variants.entries()) {
          visit(variant, `${path}<${variantLabel(schema, variant, i)}>`, trail, depth);
        }
        break;
    }
  };
  visit(schema.root, '', [], 0);
  return out;
}

export function variantLabel(schema: UniversalSchema, node: SchemaNode, index: number): string {
  if (node.kind === 'ref') return node.name ?? node.ref;
  if (node.name) return node.name;
  if (node.title) return node.title;
  const target = resolveNode(schema, node);
  return target.kind === 'object' || target.kind === 'union' ? `variant ${index + 1}` : describeType(target);
}

/** One field as people read it, in a list or a table. */
export interface FieldSummary {
  path: string;
  name: string;
  type: string;
  required: boolean;
  nullable: boolean;
  deprecated: boolean;
  description: string | null;
  depth: number;
}

export function summariseFields(schema: UniversalSchema, limit = 2000): FieldSummary[] {
  return listFields(schema, limit).map(({ path, field, node, depth }) => ({
    path,
    name: field.name,
    type: describeType({ ...field.schema, nullable: false }),
    required: field.required,
    nullable: node.nullable === true,
    deprecated: field.deprecated === true || node.deprecated === true,
    description: field.description ?? field.schema.description ?? node.description ?? null,
    depth,
  }));
}
