import {
  type Constraints,
  type EnumNode,
  type EnumValue,
  type Field,
  isPlainObject,
  type JsonObject,
  type JsonPrimitive,
  type JsonValue,
  jsonType,
  type ObjectNode,
  type SchemaNode,
  type UnionNode,
} from '@eventschema/core';
import { parseError, resolvePointer, unescapePointer } from '../documents.js';
import { acceptsNull, isImplicit, mergeNodes } from './json-schema-merge.js';
import { escapePointer, inPlaceSubschemas, walkSchema } from './json-schema-walk.js';

const OBJECT_KEYS = ['properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties'];
const OBJECT_OPAQUE = [
  'patternProperties',
  'propertyNames',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
];
const ARRAY_KEYS = ['items', 'prefixItems', 'additionalItems', 'minItems', 'maxItems', 'uniqueItems'];
const ARRAY_OPAQUE = ['contains', 'minContains', 'maxContains', 'unevaluatedItems'];
const STRING_KEYS = ['minLength', 'maxLength', 'pattern', 'format'];
const NUMBER_KEYS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];
const ANNOTATIONS = new Set(['title', 'description', 'deprecated', 'default']);
const STRUCTURAL = new Set([
  '$schema',
  '$id',
  '$ref',
  '$anchor',
  '$defs',
  'definitions',
  'type',
  'enum',
  'const',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  '$dynamicRef',
  '$recursiveRef',
  'unevaluatedProperties',
  ...OBJECT_KEYS,
  ...OBJECT_OPAQUE,
  ...ARRAY_KEYS,
  ...ARRAY_OPAQUE,
  ...STRING_KEYS,
  ...NUMBER_KEYS,
]);
const JSON_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

/** Converts a JSON Schema document into universal nodes. One instance handles one document. */
export class JsonSchemaConverter {
  readonly definitions: Record<string, SchemaNode> = {};
  readonly #document: JsonValue;
  readonly #ids = new Map<string, string>();
  readonly #anchors = new Map<string, string>();
  readonly #names = new Map<string, string>();
  readonly #takenNames = new Set<string>();
  readonly #converting = new Set<string>();
  readonly #sizes = new WeakMap<object, number>();
  /** How much the result may still repeat, and how much may still be copied on the way there. */
  #copiesLeft: number;
  #stepsLeft: number;

  /** `maxCopies` bounds what `allOf` and uninterpreted keywords may repeat from other places. */
  constructor(document: JsonValue, maxCopies: number) {
    this.#document = document;
    this.#copiesLeft = maxCopies;
    this.#stepsLeft = 20 * maxCopies;
    this.#index();
    this.#rejectInfiniteRecursion();
  }

  convertRoot(): SchemaNode {
    const root = this.convert(this.#document, '');
    // A recursive root is also a definition. Point to it, so that there is only one copy to compare.
    return Object.hasOwn(this.definitions, '#') ? { kind: 'ref', ref: '#', name: '#' } : root;
  }

  convert(schema: JsonValue, pointer: string): SchemaNode {
    if (schema === true) return { kind: 'any' };
    if (schema === false) return { kind: 'never' };
    if (!isPlainObject(schema))
      throw parseError(`Expected a schema at #${pointer}, found ${jsonType(schema)}`);
    const s = schema as JsonObject;

    let node = this.#ownAssertions(s, pointer);
    if (typeof s.$ref === 'string') {
      const reference = this.#reference(s.$ref, pointer);
      if (node.kind === 'any' && !node.opaque && !node.constraints) node = reference;
      else
        node =
          this.#intersect(reference, node) ??
          this.#keepOpaque(node, '$ref', this.#closure({ $ref: s.$ref }, pointer));
    }
    for (const [i, part] of (Array.isArray(s.allOf) ? s.allOf : []).entries()) {
      const merged = this.#intersect(node, this.convert(part, `${pointer}/allOf/${i}`));
      if (!merged) {
        node = this.#keepOpaque(node, 'allOf', this.#closure({ allOf: s.allOf! }, pointer));
        break;
      }
      // The result so far was only a step on the way, unless it was there before.
      if (i > 0 && merged !== node) this.#copiesLeft += this.#sizeOf(node);
      node = merged;
    }
    for (const mode of ['anyOf', 'oneOf'] as const) {
      const list = s[mode];
      if (!Array.isArray(list)) continue;
      const union = this.#union(list, mode, `${pointer}/${mode}`);
      const merged = union && this.#intersect(node, union);
      node = merged ?? this.#keepOpaque(node, mode, this.#closure({ [mode]: list }, pointer));
    }
    if (s.not !== undefined) node = this.#keepOpaque(node, 'not', this.#closure({ not: s.not }, pointer));
    if (s.if !== undefined && (s.then !== undefined || s.else !== undefined)) {
      const conditional: JsonObject = { if: s.if };
      if (s.then !== undefined) conditional.then = s.then;
      if (s.else !== undefined) conditional.else = s.else;
      node = this.#keepOpaque(node, 'if', this.#closure(conditional, pointer));
    }
    for (const key of ['$dynamicRef', '$recursiveRef'] as const) {
      // Dynamic scoping depends on the whole document, so any edit to the document may matter.
      if (s[key] !== undefined) node = this.#keepOpaque(node, key, this.#document);
    }
    if (s.unevaluatedProperties !== undefined && s.unevaluatedProperties !== true) {
      node = this.#unevaluated(s, node, pointer);
    }
    return this.#annotate(node, s);
  }

  // --- keywords -------------------------------------------------------------------------------------

  /** Everything asserted by the schema itself, before references and combinators are applied. */
  #ownAssertions(s: JsonObject, pointer: string): SchemaNode {
    let types = (Array.isArray(s.type) ? s.type : s.type === undefined ? [] : [s.type]) as string[];
    const explicit = types.length > 0;
    if (types.includes('number')) types = types.filter((t) => t !== 'integer');

    if (Array.isArray(s.enum) || s.const !== undefined) return this.#enum(s, types, pointer);

    if (!explicit) {
      types = [
        ...([...OBJECT_KEYS, ...OBJECT_OPAQUE].some((k) => s[k] !== undefined) ? ['object'] : []),
        ...([...ARRAY_KEYS, ...ARRAY_OPAQUE].some((k) => s[k] !== undefined) ? ['array'] : []),
        ...(STRING_KEYS.some((k) => s[k] !== undefined) ? ['string'] : []),
        ...(NUMBER_KEYS.some((k) => s[k] !== undefined) ? ['number'] : []),
      ];
      if (types.length === 0) return { kind: 'any' };
      if (types.length > 1) {
        const keys = Object.keys(s).filter(
          (k) => STRUCTURAL.has(k) && !['$ref', 'allOf', 'anyOf', 'oneOf'].includes(k),
        );
        const mixed = Object.fromEntries(keys.map((k) => [k, s[k]!]));
        return { kind: 'any', opaque: { untyped: this.#closure(mixed, pointer) } };
      }
    }
    const nullable = types.includes('null');
    const others = types.filter((t) => t !== 'null');
    if (others.length === 0) return { kind: 'null' };
    if (JSON_TYPES.filter((t) => t !== 'integer').every((t) => types.includes(t))) {
      if (![...STRUCTURAL].some((k) => k !== 'type' && s[k] !== undefined)) return { kind: 'any' };
    }
    const nodes = others.map((type) => this.#typed(s, type, pointer));
    if (!explicit) nodes[0]!.extensions = { implicitType: true };
    if (nodes.length === 1) return nullable ? { ...nodes[0]!, nullable: true } : nodes[0]!;
    return { kind: 'union', mode: 'anyOf', variants: nodes, ...(nullable ? { nullable: true } : {}) };
  }

  #typed(s: JsonObject, type: string, pointer: string): SchemaNode {
    switch (type) {
      case 'object':
        return this.#object(s, pointer);
      case 'array':
        return this.#array(s, pointer);
      case 'string':
        return { kind: 'string', ...constraints(s, STRING_KEYS) };
      case 'integer':
        return { kind: 'integer', ...constraints(s, NUMBER_KEYS) };
      case 'number':
        return { kind: 'number', ...constraints(s, NUMBER_KEYS) };
      case 'boolean':
        return { kind: 'boolean' };
      default:
        throw parseError(`Unknown type ${JSON.stringify(type)} at #${pointer}`);
    }
  }

  #object(s: JsonObject, pointer: string): ObjectNode {
    const properties = (s.properties ?? {}) as JsonObject;
    const required = new Set((s.required ?? []) as string[]);
    const additional: ObjectNode['additional'] =
      s.additionalProperties === undefined
        ? true
        : typeof s.additionalProperties === 'boolean'
          ? s.additionalProperties
          : this.convert(s.additionalProperties, `${pointer}/additionalProperties`);

    const fields: Field[] = Object.entries(properties).map(([name, schema]) => {
      const source = isPlainObject(schema) ? (schema as JsonObject) : {};
      return {
        name,
        schema: this.convert(schema, `${pointer}/properties/${escapePointer(name)}`),
        required: required.has(name),
        ...(Object.hasOwn(source, 'default') ? { default: { value: source.default! } } : {}),
        ...(typeof source.description === 'string' ? { description: source.description } : {}),
        ...(source.deprecated === true ? { deprecated: true } : {}),
      };
    });
    for (const name of required) {
      if (Object.hasOwn(properties, name)) continue;
      const schema: SchemaNode =
        additional === true ? { kind: 'any' } : additional === false ? { kind: 'never' } : additional;
      fields.push({ name, schema, required: true });
    }
    return {
      kind: 'object',
      fields,
      additional,
      ...constraints(s, ['minProperties', 'maxProperties']),
      ...this.#opaqueKeywords(s, OBJECT_OPAQUE, pointer),
    };
  }

  #array(s: JsonObject, pointer: string): SchemaNode {
    // Drafts before 2020-12 write positional items as an array in `items` plus `additionalItems`.
    const legacyTuple = Array.isArray(s.items);
    const prefix = (legacyTuple ? s.items : s.prefixItems) as JsonValue[] | undefined;
    const rest = legacyTuple ? s.additionalItems : s.items;
    const prefixKey = legacyTuple ? 'items' : 'prefixItems';
    const restKey = legacyTuple ? 'additionalItems' : 'items';
    return {
      kind: 'array',
      items: rest === undefined ? { kind: 'any' } : this.convert(rest, `${pointer}/${restKey}`),
      ...(prefix ? { prefix: prefix.map((p, i) => this.convert(p, `${pointer}/${prefixKey}/${i}`)) } : {}),
      ...constraints(s, ['minItems', 'maxItems', 'uniqueItems']),
      ...this.#opaqueKeywords(s, ARRAY_OPAQUE, pointer),
    };
  }

  #enum(s: JsonObject, types: string[], pointer: string): SchemaNode {
    let values = Array.isArray(s.enum) ? s.enum : [s.const!];
    if (Array.isArray(s.enum) && s.const !== undefined) values = s.enum.filter((v) => v === s.const);
    if (types.length > 0) {
      values = values.filter((v) => {
        const type = jsonType(v);
        return types.includes(type) || (type === 'integer' && types.includes('number'));
      });
    }
    if (values.some((v) => typeof v === 'object' && v !== null)) {
      const { enum: _e, const: _c, ...rest } = s;
      const base = this.#ownAssertions(rest, pointer);
      return { ...base, opaque: { ...base.opaque, enum: values } } as SchemaNode;
    }
    const nullable = values.includes(null);
    const concrete = [...new Set(values.filter((v) => v !== null))] as JsonPrimitive[];
    if (concrete.length === 0) return nullable ? { kind: 'null' } : { kind: 'never' };
    return {
      kind: 'enum',
      values: concrete.map((value): EnumValue => ({ value })),
      ...constraints(s, [...STRING_KEYS, ...NUMBER_KEYS]),
      ...(nullable ? { nullable: true } : {}),
    };
  }

  #union(list: JsonValue[], mode: 'anyOf' | 'oneOf', pointer: string): SchemaNode | null {
    const converted = list.map((item, i) => this.convert(item, `${pointer}/${i}`));
    const accepting = converted.filter((node) => this.#acceptsNull(node)).length;
    // With oneOf, a null accepted by two branches is rejected. That cannot be expressed as `nullable`.
    if (mode === 'oneOf' && accepting > 1) return null;
    const variants = converted
      .filter((node) => node.kind !== 'null' && node.kind !== 'never')
      .map((node): SchemaNode => {
        if (!node.nullable) return node;
        const { nullable: _n, ...rest } = node;
        return rest as SchemaNode;
      });
    const nullable = accepting > 0 ? { nullable: true } : {};
    if (variants.length === 0) return accepting > 0 ? { kind: 'null' } : { kind: 'never' };
    if (variants.length === 1) return { ...variants[0]!, ...nullable };
    if (variants.some((v) => v.kind === 'any' && !v.opaque) && mode === 'anyOf') return { kind: 'any' };

    const enumeration = mergeEnumVariants(variants);
    if (enumeration) return { ...enumeration, ...nullable };
    const union: UnionNode = { kind: 'union', mode, variants, ...nullable };
    const discriminator = this.#discriminator(variants);
    return discriminator ? { ...union, discriminator } : union;
  }

  /** A property that is required in every variant and holds a different constant in each. */
  #discriminator(variants: SchemaNode[]): string | undefined {
    const objects = variants.map((v) => this.#deref(v));
    if (!objects.every((o): o is ObjectNode => o?.kind === 'object')) return undefined;
    return objects[0]?.fields.find((candidate) => {
      const constants = objects.map((o) => {
        const field = o.fields.find((f) => f.name === candidate.name);
        const node = field?.required ? this.#deref(field.schema) : undefined;
        return node?.kind === 'enum' && node.values.length === 1 && !node.nullable
          ? node.values[0]!.value
          : undefined;
      });
      return !constants.includes(undefined) && new Set(constants).size === constants.length;
    })?.name;
  }

  #unevaluated(s: JsonObject, node: SchemaNode, pointer: string): SchemaNode {
    const fullyModelled = node.kind === 'object' && !node.opaque && node.additional === true;
    if (fullyModelled) {
      const value = s.unevaluatedProperties!;
      const additional = value === false ? false : this.convert(value, `${pointer}/unevaluatedProperties`);
      return { ...node, additional };
    }
    return this.#keepOpaque(node, 'unevaluatedProperties', this.#closure(s, pointer));
  }

  #annotate(node: SchemaNode, s: JsonObject): SchemaNode {
    const extensions: Record<string, JsonValue> = { ...node.extensions };
    for (const [key, value] of Object.entries(s)) {
      if (!STRUCTURAL.has(key) && !ANNOTATIONS.has(key)) extensions[key] = value;
    }
    return {
      ...node,
      ...(typeof s.title === 'string' ? { title: s.title } : {}),
      ...(typeof s.description === 'string' ? { description: s.description } : {}),
      ...(s.deprecated === true ? { deprecated: true } : {}),
      ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
    };
  }

  // --- opaque keywords --------------------------------------------------------------------------------

  #opaqueKeywords(s: JsonObject, keys: string[], pointer: string): { opaque?: Record<string, JsonValue> } {
    const present = keys.filter((k) => s[k] !== undefined);
    if (present.length === 0) return {};
    return { opaque: Object.fromEntries(present.map((k) => [k, this.#closure({ [k]: s[k]! }, pointer)])) };
  }

  #keepOpaque(node: SchemaNode, key: string, value: JsonValue): SchemaNode {
    return { ...node, opaque: { ...node.opaque, [key]: value } };
  }

  /** The keyword together with every definition it can reach, so that a change in either is noticed. */
  #closure(fragment: JsonObject, pointer: string): JsonValue {
    const reachable: JsonObject = {};
    const visit = (schema: JsonValue, at: string): void => {
      for (const { schema: node, pointer: where } of walkSchema(schema, at)) {
        if (typeof node.$ref !== 'string') continue;
        const target = this.#resolve(node.$ref, where);
        const name = this.#nameFor(target);
        if (Object.hasOwn(reachable, name)) continue;
        const definition = resolvePointer(this.#document, target) as JsonValue;
        reachable[name] = definition;
        visit(definition, target);
      }
    };
    visit(fragment, pointer);
    const closure = Object.keys(reachable).length > 0 ? { ...fragment, $reachable: reachable } : fragment;
    this.#spend(closure);
    return closure;
  }

  // --- references ---------------------------------------------------------------------------------------

  #reference(ref: string, pointer: string): SchemaNode {
    const target = this.#resolve(ref, pointer);
    const name = this.#nameFor(target);
    if (!Object.hasOwn(this.definitions, name) && !this.#converting.has(name)) {
      this.#converting.add(name);
      this.definitions[name] = this.convert(resolvePointer(this.#document, target) as JsonValue, target);
      this.#converting.delete(name);
    }
    return { kind: 'ref', ref: name, name };
  }

  #resolve(ref: string, from: string): string {
    const hash = ref.indexOf('#');
    const document = hash === -1 ? ref : ref.slice(0, hash);
    const fragment = hash === -1 ? '' : ref.slice(hash + 1);
    let base = document === '' ? this.#resourceOf(from) : this.#ids.get(document);
    if (base === undefined) {
      const root = this.#rootId();
      const absolute = root && URL.canParse(document, root) ? new URL(document, root).href : undefined;
      base = absolute === undefined ? undefined : this.#ids.get(absolute);
    }
    if (base === undefined) {
      throw parseError(
        `Reference "${ref}" at #${from} points outside the document`,
        { ref, pointer: from },
        'EventSchema never fetches remote schemas. Copy the referenced schema into $defs.',
      );
    }
    const target =
      fragment === '' || fragment.startsWith('/')
        ? `${base}${fragment}`
        : this.#anchors.get(`${base}#${fragment}`);
    if (target === undefined || resolvePointer(this.#document, target) === undefined) {
      throw parseError(`Reference "${ref}" at #${from} does not resolve`, { ref, pointer: from });
    }
    // Normalise percent-encoding so that equivalent references share one definition.
    return target
      .split('/')
      .map((part) => escapePointer(unescapePointer(part)))
      .join('/');
  }

  #rootId(): string | undefined {
    return isPlainObject(this.#document) && typeof this.#document.$id === 'string'
      ? this.#document.$id
      : undefined;
  }

  /** Pointer of the nearest enclosing schema that has its own `$id`. */
  #resourceOf(pointer: string): string {
    let best = '';
    for (const candidate of this.#ids.values()) {
      if (candidate.length > best.length && (pointer === candidate || pointer.startsWith(`${candidate}/`))) {
        best = candidate;
      }
    }
    return best;
  }

  #index(): void {
    const root = this.#rootId();
    for (const { schema, pointer } of walkSchema(this.#document)) {
      if (typeof schema.$id === 'string') {
        if (schema.$id.startsWith('#'))
          this.#anchors.set(`${this.#resourceOf(pointer)}${schema.$id}`, pointer);
        else {
          this.#ids.set(schema.$id, pointer);
          if (root && URL.canParse(schema.$id, root)) this.#ids.set(new URL(schema.$id, root).href, pointer);
        }
      }
      if (typeof schema.$anchor === 'string') {
        this.#anchors.set(`${this.#resourceOf(pointer)}#${schema.$anchor}`, pointer);
      }
    }
  }

  #nameFor(pointer: string): string {
    const known = this.#names.get(pointer);
    if (known !== undefined) return known;
    const segments = pointer.split('/').map(unescapePointer);
    const parent = segments.at(-2);
    const short =
      parent === '$defs' || parent === 'definitions' || parent === 'schemas' ? segments.at(-1)! : undefined;
    const name =
      pointer === '' ? '#' : short !== undefined && !this.#takenNames.has(short) ? short : `#${pointer}`;
    this.#names.set(pointer, name);
    this.#takenNames.add(name);
    return name;
  }

  /** A schema that applies itself to the same value can never finish evaluating. */
  #rejectInfiniteRecursion(): void {
    const done = new Set<string>();
    const visit = (schema: JsonObject, pointer: string, trail: Set<string>): void => {
      if (trail.has(pointer)) {
        throw parseError(`The schema at #${pointer} refers to itself without consuming any data`, {
          pointer,
        });
      }
      if (done.has(pointer)) return;
      trail.add(pointer);
      for (const child of inPlaceSubschemas(schema, pointer)) visit(child.schema, child.pointer, trail);
      if (typeof schema.$ref === 'string') {
        const target = this.#resolve(schema.$ref, pointer);
        const definition = resolvePointer(this.#document, target);
        if (isPlainObject(definition)) visit(definition as JsonObject, target, trail);
      }
      trail.delete(pointer);
      done.add(pointer);
    };
    for (const { schema, pointer } of walkSchema(this.#document)) visit(schema, pointer, new Set());
  }

  #deref(node: SchemaNode): SchemaNode | null {
    let current: SchemaNode = node;
    for (let hops = 0; current.kind === 'ref'; hops++) {
      const target: SchemaNode | undefined = this.definitions[current.ref];
      if (!target || hops > 50) return null;
      current = current.nullable && !target.nullable ? { ...target, nullable: true } : target;
    }
    return current;
  }

  #intersect(a: SchemaNode, b: SchemaNode): SchemaNode | null {
    return mergeNodes(a, b, { deref: (node) => this.#deref(node), spend: (copy) => this.#spend(copy) });
  }

  #spend(copy: object): void {
    const size = this.#sizeOf(copy);
    this.#copiesLeft -= size;
    this.#stepsLeft -= size;
    if (this.#copiesLeft >= 0 && this.#stepsLeft >= 0) return;
    throw parseError(
      'The schema repeats large definitions in too many places',
      undefined,
      'Refer to them with a plain "$ref", without "allOf" or other keywords next to it.',
    );
  }

  #sizeOf(value: unknown): number {
    if (value === null || typeof value !== 'object') return 0;
    let size = this.#sizes.get(value);
    if (size === undefined) {
      size = Array.isArray(value) ? value.length : 1;
      for (const child of Object.values(value)) size += this.#sizeOf(child);
      this.#sizes.set(value, size);
    }
    return size;
  }

  #acceptsNull(node: SchemaNode): boolean {
    const target = this.#deref(node);
    return target
      ? acceptsNull(target) || (target.kind === 'union' && target.variants.some((v) => this.#acceptsNull(v)))
      : false;
  }
}

/** `oneOf: [{ const: 'a', description }, …]` is the documented way to describe enum values. */
function mergeEnumVariants(variants: SchemaNode[]): EnumNode | null {
  const values: EnumValue[] = [];
  for (const variant of variants) {
    if (variant.kind !== 'enum' || variant.opaque || variant.constraints) return null;
    for (const value of variant.values) {
      const description =
        value.description ??
        (variant.values.length === 1 ? (variant.description ?? variant.title) : undefined);
      values.push(description ? { ...value, description } : value);
    }
  }
  return new Set(values.map((v) => v.value)).size === values.length ? { kind: 'enum', values } : null;
}

function constraints(s: JsonObject, keys: string[]): { constraints?: Constraints } {
  const out: Constraints = {};
  for (const key of keys) {
    const value = s[key];
    if (value === undefined) continue;
    if (key === 'minimum' || key === 'exclusiveMinimum') {
      const bound = { value: value as number, exclusive: key === 'exclusiveMinimum' };
      if (!out.lower || bound.value > out.lower.value || (bound.value === out.lower.value && bound.exclusive))
        out.lower = bound;
    } else if (key === 'maximum' || key === 'exclusiveMaximum') {
      const bound = { value: value as number, exclusive: key === 'exclusiveMaximum' };
      if (!out.upper || bound.value < out.upper.value || (bound.value === out.upper.value && bound.exclusive))
        out.upper = bound;
    } else if (key === 'uniqueItems') {
      if (value === true) out.uniqueItems = true;
    } else if (key.startsWith('min') && value === 0) {
      // A minimum of zero accepts everything.
    } else {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? { constraints: out } : {};
}

export { isImplicit };
