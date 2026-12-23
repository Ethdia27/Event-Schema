import {
  type Constraints,
  contentHash,
  type EnumNode,
  type Field,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  type NodeBase,
  type ObjectNode,
  type SchemaNode,
  type UniversalSchema,
} from '@eventschema/core';
import avro from 'avsc';
import {
  type CompileOptions,
  DEFAULT_LIMITS,
  type FormatAdapter,
  type ParsedSchema,
  type ParseLimits,
  type PayloadCodec,
  type PayloadValidator,
} from '../adapter.js';
import { ListLimit, parseDocument, parseError, tryParseDocument } from '../documents.js';
import { type Check, compileWalk, isRecord, issue, type WalkHooks } from './compiled-walk.js';

const PRIMITIVES: Record<string, SchemaNode['kind']> = {
  null: 'null',
  boolean: 'boolean',
  int: 'integer',
  long: 'integer',
  float: 'number',
  double: 'number',
  bytes: 'bytes',
  string: 'string',
};
const LOGICAL: Record<string, string[]> = {
  decimal: ['bytes', 'fixed'],
  uuid: ['string', 'fixed'],
  date: ['int'],
  'time-millis': ['int'],
  'time-micros': ['long'],
  'timestamp-millis': ['long'],
  'timestamp-micros': ['long'],
  'timestamp-nanos': ['long'],
  'local-timestamp-millis': ['long'],
  'local-timestamp-micros': ['long'],
  'local-timestamp-nanos': ['long'],
  duration: ['fixed'],
};
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KNOWN_KEYS = new Set([
  'type',
  'name',
  'namespace',
  'doc',
  'aliases',
  'fields',
  'symbols',
  'items',
  'values',
  'size',
  'default',
  'order',
  'logicalType',
  'precision',
  'scale',
]);

/** Converts Avro schemas (`.avsc` JSON) following the 1.12 specification. */
class AvroConverter {
  readonly definitions: Record<string, SchemaNode> = {};
  readonly #declared = new Set<string>();
  readonly #branches: ListLimit;

  constructor(limits: ParseLimits) {
    this.#branches = new ListLimit(limits.maxBranches, 'options');
  }

  convert(schema: JsonValue, namespace: string, at: string): SchemaNode {
    if (typeof schema === 'string') return this.#named(schema, namespace, at);
    if (Array.isArray(schema)) return this.#union(schema, namespace, at);
    if (!isPlainObject(schema)) throw parseError(`${at}: expected a type name, object or union`);
    const s = schema as JsonObject;
    const type = s.type;
    if (typeof type === 'object' && type !== null) return this.convert(type, namespace, at);
    switch (type) {
      case 'record':
      case 'error':
        return this.#record(s, namespace, at);
      case 'enum':
        return this.#enum(s, namespace, at);
      case 'fixed':
        return this.#fixed(s, namespace, at);
      case 'array':
        if (s.items === undefined) throw parseError(`${at}: array is missing "items"`);
        return {
          kind: 'array',
          native: 'array',
          items: this.convert(s.items, namespace, `${at}[]`),
          ...extras(s),
        };
      case 'map':
        if (s.values === undefined) throw parseError(`${at}: map is missing "values"`);
        return {
          kind: 'map',
          native: 'map',
          keys: { kind: 'string', native: 'string' },
          values: this.convert(s.values, namespace, `${at}{}`),
          ...extras(s),
        };
      default: {
        if (typeof type !== 'string') throw parseError(`${at}: missing "type"`);
        const node = this.#named(type, namespace, at);
        return { ...node, ...logical(s, type), ...extras(s) } as SchemaNode;
      }
    }
  }

  #named(name: string, namespace: string, at: string): SchemaNode {
    const kind = PRIMITIVES[name];
    if (kind) return { kind, native: name } as SchemaNode;
    const candidates = name.includes('.') || namespace === '' ? [name] : [`${namespace}.${name}`, name];
    const full = candidates.find((c) => this.#declared.has(c));
    if (full === undefined) throw parseError(`${at}: unknown type "${name}"`);
    return { kind: 'ref', ref: full, name: full.split('.').at(-1)! };
  }

  #union(branches: JsonValue[], namespace: string, at: string): SchemaNode {
    if (branches.length === 0) throw parseError(`${at}: a union needs at least one branch`);
    if (branches.some(Array.isArray))
      throw parseError(`${at}: a union cannot directly contain another union`);
    this.#branches.add(branches.length);
    const nodes = branches.map((b, i) => this.convert(b, namespace, `${at}<${i}>`));
    const labels = nodes.map((n) => (n.kind === 'ref' ? n.ref : (n.native ?? n.kind)));
    const seen = new Set<string>();
    const duplicate = labels.find((l) => seen.size === seen.add(l).size);
    if (duplicate) throw parseError(`${at}: a union cannot contain "${duplicate}" twice`);
    const variants = nodes.filter((n) => n.kind !== 'null');
    const nullable = variants.length < nodes.length;
    // Branch order decides which branch a field default belongs to, so it is kept.
    const extensions = { branches: labels };
    if (variants.length === 0) return { kind: 'null', native: 'null' };
    if (variants.length === 1 && nullable) return { ...variants[0]!, nullable: true, extensions };
    return { kind: 'union', mode: 'anyOf', variants, extensions, ...(nullable ? { nullable: true } : {}) };
  }

  #declare(s: JsonObject, namespace: string, at: string): { full: string; short: string; namespace: string } {
    if (typeof s.name !== 'string') throw parseError(`${at}: ${String(s.type)} is missing "name"`);
    const qualified = s.name.includes('.');
    const own = qualified
      ? s.name.slice(0, s.name.lastIndexOf('.'))
      : typeof s.namespace === 'string'
        ? s.namespace
        : namespace;
    const short = s.name.slice(s.name.lastIndexOf('.') + 1);
    const full = own ? `${own}.${short}` : short;
    if (![short, ...own.split('.').filter(Boolean)].every((part) => NAME.test(part))) {
      throw parseError(`${at}: "${full}" is not a valid Avro name`);
    }
    if (Object.hasOwn(PRIMITIVES, short)) throw parseError(`${at}: "${short}" is a primitive type name`);
    if (this.#declared.has(full)) throw parseError(`${at}: type "${full}" is defined twice`);
    this.#declared.add(full);
    return { full, short, namespace: own };
  }

  #aliases(s: JsonObject, namespace: string): { aliases?: string[] } {
    if (!Array.isArray(s.aliases) || s.aliases.length === 0) return {};
    return {
      aliases: s.aliases.map((a) =>
        String(a).includes('.') || !namespace ? String(a) : `${namespace}.${a}`,
      ),
    };
  }

  #record(s: JsonObject, outer: string, at: string): SchemaNode {
    const { full, short, namespace } = this.#declare(s, outer, at);
    if (!Array.isArray(s.fields)) throw parseError(`${at}: record "${full}" is missing "fields"`);
    const names = new Set<string>();
    const fields = s.fields.map((raw, i): Field => {
      const where = `${full}.fields[${i}]`;
      if (!isPlainObject(raw)) throw parseError(`${where}: expected an object`);
      const f = raw as JsonObject;
      if (typeof f.name !== 'string' || !NAME.test(f.name)) throw parseError(`${where}: invalid field name`);
      if (names.has(f.name)) throw parseError(`${where}: field "${f.name}" is defined twice`);
      names.add(f.name);
      if (f.type === undefined) throw parseError(`${full}.${f.name}: missing "type"`);
      const order: JsonObject = typeof f.order === 'string' ? { order: f.order } : {};
      const custom = Object.fromEntries(Object.entries(f).filter(([k]) => !KNOWN_KEYS.has(k)));
      const extensions: JsonObject = { ...order, ...custom };
      return {
        name: f.name,
        schema: this.convert(f.type, namespace, `${full}.${f.name}`),
        // Every Avro field is present in encoded data, whether or not it has a default.
        required: true,
        ...(Object.hasOwn(f, 'default') ? { default: { value: f.default! } } : {}),
        ...(Array.isArray(f.aliases) ? { aliases: f.aliases.map(String) } : {}),
        ...(typeof f.doc === 'string' ? { description: f.doc } : {}),
        ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
      };
    });
    const node: ObjectNode = {
      kind: 'object',
      native: 'record',
      name: short,
      ...(namespace ? { namespace } : {}),
      ...this.#aliases(s, namespace),
      fields,
      additional: true,
      ...extras(s),
    };
    this.definitions[full] = node;
    return { kind: 'ref', ref: full, name: short };
  }

  #enum(s: JsonObject, outer: string, at: string): SchemaNode {
    const { full, short, namespace } = this.#declare(s, outer, at);
    const symbols = s.symbols;
    if (!Array.isArray(symbols) || !symbols.every((x) => typeof x === 'string' && NAME.test(x))) {
      throw parseError(`${at}: enum "${full}" needs a list of valid symbols`);
    }
    if (new Set(symbols).size !== symbols.length) throw parseError(`${at}: enum "${full}" repeats a symbol`);
    if (s.default !== undefined && !symbols.includes(s.default)) {
      throw parseError(`${at}: the default of enum "${full}" is not one of its symbols`);
    }
    this.definitions[full] = {
      kind: 'enum',
      native: 'enum',
      name: short,
      ...(namespace ? { namespace } : {}),
      ...this.#aliases(s, namespace),
      values: symbols.map((value) => ({ value: value as string })),
      ...(typeof s.default === 'string' ? { default: { value: s.default } } : {}),
      ...extras(s),
    };
    return { kind: 'ref', ref: full, name: short };
  }

  #fixed(s: JsonObject, outer: string, at: string): SchemaNode {
    const { full, short, namespace } = this.#declare(s, outer, at);
    if (typeof s.size !== 'number' || !Number.isInteger(s.size) || s.size < 0) {
      throw parseError(`${at}: fixed "${full}" needs a non-negative "size"`);
    }
    const refined = logical(s, 'fixed');
    this.definitions[full] = {
      kind: 'bytes',
      native: 'fixed',
      name: short,
      ...(namespace ? { namespace } : {}),
      ...this.#aliases(s, namespace),
      ...refined,
      constraints: { ...refined.constraints, size: s.size },
      ...extras(s),
    };
    return { kind: 'ref', ref: full, name: short };
  }
}

/** Invalid logical types are ignored, as the specification requires, leaving the underlying type. */
function logical(s: JsonObject, base: string): { logicalType?: string; constraints?: Constraints } {
  const type = s.logicalType;
  if (typeof type !== 'string' || !LOGICAL[type]?.includes(base)) return {};
  if (type !== 'decimal') return { logicalType: type };
  const { precision, scale = 0 } = s;
  const valid =
    typeof precision === 'number' &&
    precision > 0 &&
    typeof scale === 'number' &&
    scale >= 0 &&
    scale <= precision;
  return valid ? { logicalType: type, constraints: { precision, scale } } : {};
}

function extras(s: JsonObject): Pick<NodeBase, 'description' | 'extensions'> {
  const custom = Object.fromEntries(Object.entries(s).filter(([k]) => !KNOWN_KEYS.has(k)));
  return {
    ...(typeof s.doc === 'string' ? { description: s.doc } : {}),
    ...(Object.keys(custom).length > 0 ? { extensions: custom } : {}),
  };
}

export function parseAvroDocument(
  document: JsonValue,
  limits: ParseLimits,
): { schema: UniversalSchema; document: JsonValue } {
  const converter = new AvroConverter(limits);
  const root = converter.convert(document, '', 'schema');
  try {
    avroType(document);
  } catch (error) {
    // avsc also checks that defaults match their field types.
    throw parseError(`Not a valid Avro schema: ${(error as Error).message}`);
  }
  const target = root.kind === 'ref' ? converter.definitions[root.ref] : root;
  const schema: UniversalSchema = {
    format: 'avro',
    dialect: 'avro',
    root,
    definitions: converter.definitions,
    extensions: {},
    diagnostics: [],
  };
  if (target?.name) schema.name = target.name;
  if (target?.namespace) schema.namespace = target.namespace;
  if (target?.description) schema.description = target.description;
  if (target?.kind !== 'object') {
    schema.diagnostics.push({
      severity: 'warning',
      code: 'non_object_root',
      message: 'Event payloads are normally records. Other root types cannot gain fields later.',
    });
  }
  return { schema, document };
}

function avroType(document: JsonValue): avro.Type {
  return avro.Type.forSchema(structuredClone(document) as avro.Schema, {
    wrapUnions: 'always',
    noAnonymousTypes: false,
  });
}

const INT = [-(2 ** 31), 2 ** 31 - 1] as const;
const INT64 = [-(2n ** 63n), 2n ** 63n - 1n] as const;

const scalarCheck = (node: SchemaNode): Check => {
  const native = node.native ?? node.kind;
  const type =
    (ok: (v: unknown) => boolean, message: string): Check =>
    (value, path, issues) => {
      if (!ok(value)) issues.push(issue(path, 'type', message, value, native));
    };
  switch (native) {
    case 'null':
      return type((v) => v === null, 'must be null');
    case 'boolean':
      return type((v) => typeof v === 'boolean', 'must be a boolean');
    case 'int':
      return (value, path, issues) => {
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          issues.push(issue(path, 'type', 'must be an integer', value, native));
        } else if (value < INT[0] || value > INT[1]) {
          issues.push(issue(path, 'range', 'does not fit in 32 bits', value, native));
        }
      };
    case 'long':
      return (value, path, issues) => {
        if (typeof value === 'bigint') {
          if (value < INT64[0] || value > INT64[1])
            issues.push(issue(path, 'range', 'does not fit in 64 bits', value, native));
        } else if (typeof value !== 'number' || !Number.isInteger(value)) {
          issues.push(issue(path, 'type', 'must be an integer', value, native));
        } else if (!Number.isSafeInteger(value)) {
          issues.push(
            issue(path, 'range', 'is too large to represent exactly as a JSON number', value, native),
          );
        }
      };
    case 'float':
    case 'double':
      return type((v) => typeof v === 'number', 'must be a number');
    case 'string':
      return type((v) => typeof v === 'string', 'must be a string');
    case 'bytes':
    case 'fixed':
      return (value, path, issues) => {
        const length =
          value instanceof Uint8Array ? value.length : typeof value === 'string' ? value.length : undefined;
        if (length === undefined || (typeof value === 'string' && /[^\u0000-\u00ff]/.test(value))) {
          issues.push(
            issue(path, 'type', 'must be bytes, or a string with one character per byte', value, native),
          );
        } else if (node.constraints?.size !== undefined && length !== node.constraints.size) {
          issues.push(
            issue(path, 'size', `must be exactly ${node.constraints.size} bytes long`, value, native),
          );
        }
      };
    default:
      return () => undefined;
  }
};

const hooks: WalkHooks = {
  scalar: scalarCheck,
  enumeration(node: EnumNode) {
    const allowed = new Set(node.values.map((v) => v.value));
    return (value, path, issues) => {
      if (!allowed.has(value as string)) {
        const list = [...allowed].map((v) => JSON.stringify(v)).join(', ');
        issues.push(issue(path, 'enum', `must be one of ${list}`, value));
      }
    };
  },
  /**
   * Accepts both the Avro JSON encoding (`{"string": "x"}`) and the bare value, because applications
   * hand over decoded objects at least as often as Avro JSON.
   */
  union(node, variants) {
    const labels = node.variants.map((v) => (v.kind === 'ref' ? v.ref : (v.native ?? v.kind)));
    return (value, path, issues) => {
      if (isRecord(value)) {
        const keys = Object.keys(value);
        const index = keys.length === 1 ? labels.indexOf(keys[0]!) : -1;
        if (index !== -1) return variants[index]!(value[keys[0]!], `${path}<${labels[index]}>`, issues);
      }
      let closest: ReturnType<typeof issue>[] | undefined;
      for (const variant of variants) {
        const found: ReturnType<typeof issue>[] = [];
        variant(value, path, found);
        if (found.length === 0) return;
        const typeMismatch = found.length === 1 && found[0]!.path === path && found[0]!.code === 'type';
        if (!typeMismatch && (!closest || found.length < closest.length)) closest = found;
      }
      issues.push(issue(path, 'union', `must match one of: ${labels.join(', ')}`, value));
      if (closest) issues.push(...closest);
    };
  },
  fieldNames: (field) => [field.name],
  mapKey: () => null,
  unwrap(node, value) {
    const branches = node.extensions?.branches;
    if (!Array.isArray(branches) || !isRecord(value)) return value;
    const keys = Object.keys(value);
    return keys.length === 1 && branches.includes(keys[0]!) ? value[keys[0]!] : value;
  },
};

/** Avro requires every field, but encoders fill in defaults, so those fields may be omitted. */
function relaxDefaults(schema: UniversalSchema): UniversalSchema {
  const relax = (node: SchemaNode): SchemaNode =>
    node.kind === 'object'
      ? {
          ...node,
          fields: node.fields.map((f) => ({ ...f, required: !f.default })),
        }
      : node;
  return {
    ...schema,
    definitions: Object.fromEntries(Object.entries(schema.definitions).map(([k, v]) => [k, relax(v)])),
  };
}

export function compileAvro(schema: UniversalSchema, options: CompileOptions): PayloadValidator {
  const check = compileWalk(relaxDefaults(schema), hooks);
  return {
    validate(payload) {
      const issues: ReturnType<typeof issue>[] = [];
      check(payload, '', issues);
      return options.failFast ? issues.slice(0, 1) : issues;
    },
  };
}

export function avroCodec(document: JsonValue): PayloadCodec {
  const type = avro.Type.forSchema(structuredClone(document) as avro.Schema, { wrapUnions: 'auto' });
  return {
    encode: (payload) => type.toBuffer(payload),
    decode: (bytes) => type.fromBuffer(Buffer.from(bytes)),
  };
}

export const avroAdapter: FormatAdapter = {
  id: 'avro',
  label: 'Apache Avro',
  fileExtensions: ['.avsc'],
  detect(source, filename) {
    if (filename?.endsWith('.avsc')) return 1;
    const document = tryParseDocument(source, DEFAULT_LIMITS);
    if (!isPlainObject(document)) return 0;
    if (document.type === 'record' && Array.isArray(document.fields)) return 0.95;
    return document.type === 'enum' && Array.isArray(document.symbols) ? 0.9 : 0;
  },
  parse(source, options, limits): ParsedSchema {
    // A bare type name such as "string" is valid Avro but not useful as an event, so JSON is required.
    const parsed = parseAvroDocument(parseDocument(source, limits), limits);
    return { ...parsed, fingerprint: contentHash({ format: 'avro', options, document: parsed.document }) };
  },
  compile: (parsed, options) => compileAvro(parsed.schema, options),
  codec: (parsed) => avroCodec(parsed.document as JsonValue),
};
