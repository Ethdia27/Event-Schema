import type {
  Constraints,
  EnumNode,
  Field,
  JsonPrimitive,
  JsonValue,
  ObjectNode,
  ScalarKind,
  SchemaNode,
  UniversalSchema,
} from '@eventschema/core';
import { resolveNode } from '@eventschema/core';
import { pascalCase, Scope } from './names.js';

/** A type as it is used in one place. Everything with a structure of its own is a named declaration. */
export type TypeUse = { nullable: boolean } & (
  | { kind: 'scalar'; scalar: Exclude<ScalarKind, 'null'>; native?: string; constraints: Constraints }
  | { kind: 'null' }
  | { kind: 'array'; items: TypeUse; prefix: TypeUse[]; constraints: Constraints }
  | { kind: 'map'; keys: TypeUse; values: TypeUse; constraints: Constraints }
  | { kind: 'named'; name: string }
);

export interface PlannedField {
  /** Name in the payload. */
  name: string;
  type: TypeUse;
  required: boolean;
  doc: string[];
  deprecated: boolean;
}

interface DeclarationBase {
  name: string;
  doc: string[];
  deprecated: boolean;
}

export interface ObjectDeclaration extends DeclarationBase {
  kind: 'object';
  fields: PlannedField[];
  additional: boolean | TypeUse;
}

export interface EnumDeclaration extends DeclarationBase {
  kind: 'enum';
  values: Array<{ value: Exclude<JsonPrimitive, null>; doc: string[] }>;
  /** Readers must accept values that are not listed. */
  open: boolean;
}

export interface UnionDeclaration extends DeclarationBase {
  kind: 'union';
  variants: TypeUse[];
}

/** A root or a definition that is neither an object, an enum nor a union. */
export interface AliasDeclaration extends DeclarationBase {
  kind: 'alias';
  type: TypeUse;
}

export type Declaration = ObjectDeclaration | EnumDeclaration | UnionDeclaration | AliasDeclaration;

export interface TypePlan {
  root: string;
  /** Declarations in the order in which the payload mentions them, starting with the root. */
  declarations: Declaration[];
  /** Rules of the schema that no generated type expresses. */
  notes: string[];
}

/** Assigns names and flattens nesting once, so that every language produces the same structure. */
export function planTypes(schema: UniversalSchema, rootName: string): TypePlan {
  return new Planner(schema).plan(rootName);
}

/** Names that mean something else in one of the target languages. */
const RESERVED = new Set(
  (
    'Annotated Any Array BaseModel BigInteger Boolean Byte ConfigDict Double Enum Field Float Integer IOException JsonNode JsonProperty JsonValue ' +
    'List Literal Long Map Never Number Object ObjectMapper Optional Override Record String TypeAliasType TypeReference Union'
  ).split(' '),
);
const asModel = (name: string): string => `${name}Model`;

class Planner {
  readonly #schema: UniversalSchema;
  readonly #scope = new Scope();
  readonly #declarations: Declaration[] = [];
  readonly #byRef = new Map<string, string>();
  readonly #notes = new Set<string>();

  constructor(schema: UniversalSchema) {
    this.#schema = schema;
  }

  plan(rootName: string): TypePlan {
    const name = this.#claim(pascalCase(rootName));
    const { root } = this.#schema;
    if (root.kind === 'ref') this.#byRef.set(root.ref, name);
    this.#declare(name, root.kind === 'ref' ? resolveNode(this.#schema, root) : root, 'payload');
    for (const [part, { root: node }] of Object.entries(this.#schema.parts ?? {})) {
      const partName = this.#claim(pascalCase(`${rootName} ${part}`));
      this.#declare(partName, node.kind === 'ref' ? resolveNode(this.#schema, node) : node, part);
    }
    return { root: name, declarations: this.#declarations, notes: [...this.#notes] };
  }

  #claim(name: string): string {
    return this.#scope.claim(name, RESERVED, asModel);
  }

  /** Adds a declaration under a name that was claimed before. Reserves its place before its children. */
  #declare(name: string, node: Exclude<SchemaNode, { kind: 'ref' }>, path: string): void {
    const base = { name, doc: describe(node), deprecated: node.deprecated === true };
    const index = this.#declarations.length;
    this.#declarations.push({
      ...base,
      kind: 'alias',
      type: { kind: 'scalar', scalar: 'any', constraints: {}, nullable: true },
    });
    this.#note(node, path);
    let declaration: Declaration;
    // The root and definitions keep `null` as a possible value through an alias of a nullable type.
    if (node.nullable && (node.kind === 'object' || node.kind === 'enum' || node.kind === 'union')) {
      const { nullable: _nullable, ...inner } = node;
      const value = this.#claim(`${name}Value`);
      this.#declare(value, inner as typeof node, path);
      declaration = { ...base, kind: 'alias', type: { kind: 'named', name: value, nullable: true } };
    } else if (node.kind === 'object' && !isMap(node))
      declaration = { ...base, ...this.#object(name, node, path) };
    else if (node.kind === 'enum') declaration = { ...base, ...this.#enum(node) };
    else if (node.kind === 'union')
      declaration = { ...base, kind: 'union', variants: this.#variants(name, node, path) };
    else declaration = { ...base, kind: 'alias', type: this.#use(node, name, path) };
    this.#declarations[index] = declaration;
  }

  #object(name: string, node: ObjectNode, path: string): Omit<ObjectDeclaration, keyof DeclarationBase> {
    if (node.constraints?.minProperties !== undefined || node.constraints?.maxProperties !== undefined) {
      this.#notes.add(`${path}: the number of properties is limited.`);
    }
    const groups = new Set(node.fields.flatMap((f) => (f.group ? [f.group] : [])));
    for (const group of groups) {
      const members = node.fields.filter((f) => f.group === group).map(payloadName);
      this.#notes.add(`${path}: at most one of ${members.join(', ')} may be set (oneof ${group}).`);
    }
    return {
      kind: 'object',
      fields: node.fields.map((field) => {
        const at = path === 'payload' ? payloadName(field) : `${path}.${payloadName(field)}`;
        return {
          name: payloadName(field),
          type: this.#use(field.schema, `${name}${pascalCase(field.name)}`, at),
          // Avro writers fill in defaults, so payloads may leave these fields out.
          required: field.required && !(this.#schema.dialect === 'avro' && field.default !== undefined),
          doc: describeField(this.#schema, field),
          deprecated: field.deprecated === true || field.schema.deprecated === true,
        };
      }),
      additional:
        typeof node.additional === 'object'
          ? this.#use(node.additional, `${name}Value`, `${path}.*`)
          : node.additional,
    };
  }

  #enum(node: EnumNode): Omit<EnumDeclaration, keyof DeclarationBase> {
    return {
      kind: 'enum',
      open: node.open === true,
      values: node.values.flatMap(({ value, description }) =>
        value === null ? [] : [{ value, doc: description ? lines(description) : [] }],
      ),
    };
  }

  #variants(name: string, node: Extract<SchemaNode, { kind: 'union' }>, path: string): TypeUse[] {
    if (node.mode === 'oneOf' && node.variants.length > 1)
      this.#notes.add(`${path}: exactly one variant must match.`);
    return node.variants
      .filter((v) => v.kind !== 'null')
      .map((variant, i) =>
        this.#use(variant, `${name}${pascalCase(variant.name ?? variant.title ?? `Option ${i + 1}`)}`, path),
      );
  }

  /** `suggested` names the type if it turns out to need a declaration. */
  #use(node: SchemaNode, suggested: string, path: string): TypeUse {
    const nullable = node.nullable === true;
    switch (node.kind) {
      case 'ref': {
        const target = this.#schema.definitions[node.ref];
        if (!target) return { kind: 'scalar', scalar: 'any', constraints: {}, nullable: true };
        // Definitions of simple values read better in place than behind a name.
        if (isInline(target))
          return this.#use({ ...target, nullable: nullable || target.nullable === true }, suggested, path);
        let name = this.#byRef.get(node.ref);
        if (name === undefined) {
          name = this.#claim(pascalCase(target.name ?? node.name ?? node.ref.split('/').at(-1)!));
          this.#byRef.set(node.ref, name);
          this.#declare(name, target.kind === 'ref' ? resolveNode(this.#schema, target) : target, path);
        }
        return { kind: 'named', name, nullable };
      }
      case 'array': {
        this.#note(node, path);
        const { constraints = {} } = node;
        if (constraints.uniqueItems) this.#notes.add(`${path}: the items must be unique.`);
        return {
          kind: 'array',
          items: this.#use(node.items, `${suggested}Item`, `${path}[]`),
          prefix: (node.prefix ?? []).map((item, i) =>
            this.#use(item, `${suggested}Item${i + 1}`, `${path}[${i}]`),
          ),
          constraints,
          nullable,
        };
      }
      case 'map':
        this.#note(node, path);
        return {
          kind: 'map',
          keys: this.#use(node.keys, `${suggested}Key`, `${path}{key}`),
          values: this.#use(node.values, `${suggested}Value`, `${path}{}`),
          constraints: node.constraints ?? {},
          nullable,
        };
      case 'object':
        if (isMap(node)) {
          this.#note(node, path);
          return {
            kind: 'map',
            keys: { kind: 'scalar', scalar: 'string', constraints: {}, nullable: false },
            values: this.#use(node.additional as SchemaNode, `${suggested}Value`, `${path}{}`),
            constraints: node.constraints ?? {},
            nullable,
          };
        }
        return this.#named(node, suggested, path);
      case 'enum':
        return this.#named(node, suggested, path);
      case 'union': {
        const variants = node.variants.filter((v) => v.kind !== 'null');
        const hasNull = nullable || variants.length < node.variants.length;
        if (variants.length === 0) return { kind: 'null', nullable: true };
        if (variants.length === 1 && !node.opaque) {
          const only = this.#use(variants[0]!, suggested, path);
          return hasNull ? { ...only, nullable: true } : only;
        }
        return { ...this.#named({ ...node, variants }, suggested, path), nullable: hasNull };
      }
      case 'null':
        return { kind: 'null', nullable: true };
      default:
        this.#note(node, path);
        return {
          kind: 'scalar',
          scalar: node.kind,
          constraints: node.constraints ?? {},
          nullable: nullable || node.kind === 'any',
          ...(node.native
            ? {
                native:
                  node.native === 'bytes' && this.#schema.dialect === 'avro' ? 'avro-bytes' : node.native,
              }
            : {}),
        };
    }
  }

  #named(
    node: Extract<SchemaNode, { kind: 'object' | 'enum' | 'union' }>,
    suggested: string,
    path: string,
  ): TypeUse {
    const name = this.#claim(node.name ? pascalCase(node.name) : pascalCase(suggested));
    const { nullable, ...inner } = node;
    this.#declare(name, inner as typeof node, path);
    return { kind: 'named', name, nullable: nullable === true };
  }

  #note(node: SchemaNode, path: string): void {
    for (const keyword of Object.keys(node.opaque ?? {}))
      this.#notes.add(`${path}: "${keyword}" is not expressed in the types.`);
  }
}

/** Objects that only describe their additional properties are maps in every language. */
const isMap = (node: ObjectNode): boolean => node.fields.length === 0 && typeof node.additional === 'object';
const isInline = (node: SchemaNode): boolean =>
  !['object', 'enum', 'union', 'ref'].includes(node.kind) || (node.kind === 'object' && isMap(node));

/** Protobuf's JSON mapping writes the camel-case name. */
function payloadName(field: Field): string {
  const jsonName = field.extensions?.jsonName;
  return typeof jsonName === 'string' ? jsonName : field.name;
}

const lines = (text: string): string[] =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trimEnd());

function describe(node: SchemaNode): string[] {
  const text = node.description ?? node.title;
  return text ? lines(text) : [];
}

function describeField(schema: UniversalSchema, field: Field): string[] {
  const target = resolveNode(schema, field.schema);
  const own =
    field.description ??
    field.schema.description ??
    (field.schema.kind === 'ref' ? undefined : field.schema.title);
  const facts: string[] = [];
  const format = target.logicalType ?? target.constraints?.format;
  if (format) facts.push(`Format: ${format}.`);
  if (target.kind === 'bytes')
    facts.push(schema.dialect === 'protobuf' ? 'Base64 in JSON.' : 'One character per byte in JSON.');
  if (field.default) facts.push(`Default: ${preview(field.default.value)}.`);
  return [...(own ? lines(own) : []), ...facts];
}

const preview = (value: JsonValue): string => {
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

/** Names of the declarations that a declaration mentions. */
export function references(declaration: Declaration): Set<string> {
  const out = new Set<string>();
  const visit = (type: TypeUse): void => {
    if (type.kind === 'named') out.add(type.name);
    else if (type.kind === 'array') [type.items, ...type.prefix].forEach(visit);
    else if (type.kind === 'map') [type.keys, type.values].forEach(visit);
  };
  switch (declaration.kind) {
    case 'object':
      for (const field of declaration.fields) visit(field.type);
      if (typeof declaration.additional === 'object') visit(declaration.additional);
      break;
    case 'union':
      declaration.variants.forEach(visit);
      break;
    case 'alias':
      visit(declaration.type);
      break;
  }
  return out;
}

/** Orders declarations so that each comes after those it mentions, and reports which are recursive. */
export function dependencyOrder(plan: TypePlan): { ordered: Declaration[]; recursive: Set<string> } {
  const byName = new Map(plan.declarations.map((d) => [d.name, d]));
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const queue = [from];
    for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
      for (const next of references(byName.get(name)!)) {
        if (next === to) return true;
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };
  const recursive = new Set(plan.declarations.filter((d) => reaches(d.name, d.name)).map((d) => d.name));
  const ordered: Declaration[] = [];
  const done = new Set<string>();
  const visit = (declaration: Declaration): void => {
    if (done.has(declaration.name)) return;
    done.add(declaration.name);
    for (const name of references(declaration)) visit(byName.get(name)!);
    ordered.push(declaration);
  };
  plan.declarations.forEach(visit);
  return { ordered, recursive };
}
