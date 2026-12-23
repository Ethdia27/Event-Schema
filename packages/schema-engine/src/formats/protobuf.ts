import {
  contentHash,
  type EnumNode,
  EventSchemaError,
  type Field,
  type FormatOptions,
  type JsonValue,
  type ObjectNode,
  type SchemaNode,
  type UniversalSchema,
} from '@eventschema/core';
import protobuf from 'protobufjs';
import protojson from 'protobufjs/ext/protojson.js';
import type {
  CompileOptions,
  FormatAdapter,
  ParsedSchema,
  ParseLimits,
  PayloadCodec,
  PayloadValidator,
  SourceEntry,
  ValidationIssue,
} from '../adapter.js';
import { joinPath, ListLimit, parseError } from '../documents.js';
import { payloadNames } from '../unknown-fields.js';
import { type Check, compileWalk, isRecord, issue, type WalkHooks } from './compiled-walk.js';

const SCALARS: Record<string, SchemaNode['kind']> = {
  double: 'number',
  float: 'number',
  int32: 'integer',
  sint32: 'integer',
  uint32: 'integer',
  fixed32: 'integer',
  sfixed32: 'integer',
  int64: 'integer',
  sint64: 'integer',
  uint64: 'integer',
  fixed64: 'integer',
  sfixed64: 'integer',
  bool: 'boolean',
  string: 'string',
  bytes: 'bytes',
};

/** Well-known types whose JSON form is not an object with their fields. */
const WELL_KNOWN: Record<string, SchemaNode> = {
  Timestamp: { kind: 'string', logicalType: 'timestamp' },
  Duration: { kind: 'string', logicalType: 'duration' },
  FieldMask: { kind: 'string', logicalType: 'field-mask' },
  Struct: { kind: 'object', fields: [], additional: true },
  Value: { kind: 'any' },
  ListValue: { kind: 'array', items: { kind: 'any' } },
  NullValue: { kind: 'null' },
  Any: { kind: 'object', fields: [], additional: true },
  Empty: { kind: 'object', fields: [], additional: false },
  DoubleValue: { kind: 'number', nullable: true },
  FloatValue: { kind: 'number', nullable: true },
  Int64Value: { kind: 'integer', nullable: true },
  UInt64Value: { kind: 'integer', nullable: true },
  Int32Value: { kind: 'integer', nullable: true },
  UInt32Value: { kind: 'integer', nullable: true },
  BoolValue: { kind: 'boolean', nullable: true },
  StringValue: { kind: 'string', nullable: true },
  BytesValue: { kind: 'bytes', nullable: true },
};
const WRAPPED: Record<string, string> = {
  DoubleValue: 'double',
  FloatValue: 'float',
  Int64Value: 'int64',
  UInt64Value: 'uint64',
  Int32Value: 'int32',
  UInt32Value: 'uint32',
  BoolValue: 'bool',
  StringValue: 'string',
  BytesValue: 'bytes',
};

interface ProtoDocument {
  root: protobuf.Root;
  message: protobuf.Type;
}

interface Features {
  field_presence?: string;
  enum_type?: string;
}
const featuresOf = (object: protobuf.ReflectionObject): Features =>
  (object as unknown as { _features?: Features })._features ?? {};
const fullName = (object: protobuf.ReflectionObject): string => object.fullName.replace(/^\./, '');

/**
 * The parser searches all fields of a message for each one it adds, so very long messages have to be
 * refused before it runs. Fields are counted with the parser's own tokenizer.
 */
function assertFieldCounts(source: string, limits: ParseLimits): void {
  const messages = new ListLimit(limits.maxMessageFields, 'fields');
  // The outermost entry stands for the file. A `oneof` counts towards the message around it.
  const open = [{ kind: 'file', statements: 0 }];
  const close = (): void => {
    const { kind, statements } = open.pop()!;
    if (kind === 'oneof') open.at(-1)!.statements += statements;
    else if (kind !== 'enum' && kind !== 'file') messages.add(statements);
  };
  const recent = ['', ''];
  try {
    const tokens = protobuf.tokenize(source, true);
    for (let token = tokens.next(); token !== null; token = tokens.next()) {
      if (token === ';') open.at(-1)!.statements++;
      else if (token === '{') open.push({ kind: recent[0]!, statements: 0 });
      else if (token === '}' && open.length > 1) close();
      recent.shift();
      recent.push(token);
    }
  } catch (error) {
    if (EventSchemaError.is(error)) throw error;
    // The parser stops at the same place, and says what is wrong there.
  }
  while (open.length > 0) close();
}

function parseProto(source: string, limits: ParseLimits): { root: protobuf.Root; package: string } {
  assertFieldCounts(source, limits);
  const root = new protobuf.Root();
  let parsed: protobuf.IParserResult;
  try {
    parsed = protobuf.parse(source, root, {
      keepCase: true,
      alternateCommentMode: true,
      preferTrailingComment: true,
    });
  } catch (error) {
    throw parseError(`Not a valid Protobuf file: ${(error as Error).message}`);
  }
  for (const file of [...(parsed.imports ?? []), ...(parsed.weakImports ?? [])]) {
    const common = protobuf.common.get(file);
    if (!common) {
      throw parseError(
        `Cannot resolve import "${file}"`,
        { import: file },
        'Only google/protobuf/*.proto imports are available. Copy other messages into this file.',
      );
    }
    root.addJSON((common as { nested: Record<string, protobuf.AnyNestedObject> }).nested);
  }
  try {
    root.resolveAll();
  } catch (error) {
    throw parseError(`Not a valid Protobuf file: ${(error as Error).message}`);
  }
  return { root, package: parsed.package ?? '' };
}

/** Messages defined in the file itself, excluding imported well-known types. */
function topLevelMessages(root: protobuf.Root): protobuf.Type[] {
  const out: protobuf.Type[] = [];
  const visit = (space: protobuf.NamespaceBase): void => {
    for (const child of space.nestedArray) {
      if (child instanceof protobuf.Type) {
        if (!fullName(child).startsWith('google.protobuf.')) out.push(child);
      } else if (child instanceof protobuf.Namespace) visit(child);
    }
  };
  visit(root);
  return out;
}

function selectMessage(root: protobuf.Root, options: FormatOptions): protobuf.Type {
  const messages = topLevelMessages(root);
  const requested = options.messageType;
  if (typeof requested === 'string') {
    const found = root.lookup(requested, [protobuf.Type]);
    if (found instanceof protobuf.Type) return found;
    throw parseError(`Message "${requested}" is not defined`, { available: messages.map(fullName) });
  }
  if (messages.length === 0) throw parseError('The file does not define a message');
  if (messages.length === 1) return messages[0]!;
  // The event is usually the one message that no other message refers to.
  const referenced = new Set<string>();
  const collect = (type: protobuf.Type, owner: string): void => {
    for (const field of type.fieldsArray) {
      if (field.resolvedType && fullName(field.resolvedType) !== owner)
        referenced.add(fullName(field.resolvedType));
    }
    for (const nested of type.nestedArray) if (nested instanceof protobuf.Type) collect(nested, owner);
  };
  for (const message of messages) collect(message, fullName(message));
  const roots = messages.filter((m) => !referenced.has(fullName(m)));
  if (roots.length === 1) return roots[0]!;
  throw parseError(
    'The file defines several messages and none of them is clearly the event',
    { available: messages.map(fullName) },
    'Set the "messageType" option to the event message.',
  );
}

class ProtoConverter {
  readonly definitions: Record<string, SchemaNode> = {};

  message(type: protobuf.Type): SchemaNode {
    const name = fullName(type);
    if (!Object.hasOwn(this.definitions, name)) {
      const node: ObjectNode = {
        kind: 'object',
        native: 'message',
        name: type.name,
        namespace: type.parent ? fullName(type.parent) : '',
        fields: [],
        additional: true,
      };
      this.definitions[name] = node;
      if (type.comment) node.description = type.comment;
      if (type.options?.deprecated === true) node.deprecated = true;
      const reserved = splitReserved(type.reserved);
      if (reserved) node.reserved = reserved;
      node.fields = [...type.fieldsArray].sort((a, b) => a.id - b.id).map((f) => this.#field(f));
    }
    return { kind: 'ref', ref: name, name: type.name };
  }

  #field(field: protobuf.Field): Field {
    const explicit = field.hasPresence && !field.map && !field.repeated;
    const element = this.#type(field);
    const schema: SchemaNode =
      field instanceof protobuf.MapField
        ? {
            kind: 'map',
            native: 'map',
            keys: { kind: SCALARS[field.keyType] ?? 'string', native: field.keyType } as SchemaNode,
            values: element,
          }
        : field.repeated
          ? { kind: 'array', native: 'repeated', items: element, extensions: { packed: field.packed } }
          : element;
    const oneof =
      field.partOf && !(field.partOf as { isProto3Optional?: boolean }).isProto3Optional
        ? field.partOf.name
        : undefined;
    const defaultValue = field.options?.default as JsonValue | undefined;
    const extensions: Record<string, JsonValue> = {};
    const jsonName = (field as unknown as { jsonName?: string }).jsonName;
    if (jsonName && jsonName !== field.name) extensions.jsonName = jsonName;
    if (explicit) extensions.presence = 'explicit';
    return {
      name: field.name,
      id: field.id,
      schema,
      required: field.required,
      ...(defaultValue === undefined ? {} : { default: { value: defaultValue } }),
      ...(oneof ? { group: oneof } : {}),
      ...(field.comment ? { description: field.comment } : {}),
      ...(field.options?.deprecated === true ? { deprecated: true } : {}),
      ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
    };
  }

  #type(field: protobuf.Field): SchemaNode {
    const scalar = SCALARS[field.type];
    if (scalar) return { kind: scalar, native: field.type } as SchemaNode;
    const type = field.resolvedType;
    if (!type) throw parseError(`Field ${fullName(field)} has unknown type "${field.type}"`);
    const name = fullName(type);
    if (name.startsWith('google.protobuf.')) {
      const known = WELL_KNOWN[type.name];
      if (known) return { ...known, native: name } as SchemaNode;
    }
    return type instanceof protobuf.Enum ? this.#enum(type) : this.message(type);
  }

  #enum(type: protobuf.Enum): SchemaNode {
    const name = fullName(type);
    if (!Object.hasOwn(this.definitions, name)) {
      const open = featuresOf(type).enum_type !== 'CLOSED';
      const values = Object.entries(type.values);
      if (open && values.length > 0 && values[0]![1] !== 0) {
        throw parseError(`The first value of enum "${name}" must be 0`);
      }
      const node: EnumNode = {
        kind: 'enum',
        native: 'enum',
        name: type.name,
        namespace: type.parent ? fullName(type.parent) : '',
        open,
        values: values.map(([value, number]) => ({
          value,
          number,
          ...(type.comments[value] ? { description: type.comments[value] } : {}),
          ...(type.valuesOptions?.[value]?.deprecated === true ? { deprecated: true } : {}),
        })),
      };
      if (type.comment) node.description = type.comment;
      const reserved = splitReserved(type.reserved);
      if (reserved) node.extensions = { reserved: reserved as unknown as JsonValue };
      this.definitions[name] = node;
    }
    return { kind: 'ref', ref: name, name: type.name };
  }
}

function splitReserved(reserved: Array<number[] | string> | undefined): ObjectNode['reserved'] {
  if (!reserved || reserved.length === 0) return undefined;
  return {
    ids: reserved.filter((r): r is number[] => Array.isArray(r)).map((r) => [r[0]!, r[1]!]),
    names: reserved.filter((r): r is string => typeof r === 'string'),
  };
}

const RANGES: Record<string, readonly [bigint, bigint]> = {
  int32: [-(2n ** 31n), 2n ** 31n - 1n],
  uint32: [0n, 2n ** 32n - 1n],
  int64: [-(2n ** 63n), 2n ** 63n - 1n],
  uint64: [0n, 2n ** 64n - 1n],
};
for (const [alias, base] of [
  ['sint32', 'int32'],
  ['sfixed32', 'int32'],
  ['fixed32', 'uint32'],
  ['sint64', 'int64'],
  ['sfixed64', 'int64'],
  ['fixed64', 'uint64'],
] as const) {
  RANGES[alias] = RANGES[base]!;
}
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:[Zz]|[+-]\d{2}:\d{2})$/;
const DURATION = /^-?\d+(?:\.\d{1,9})?s$/;
const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/;
const NON_FINITE = new Set(['NaN', 'Infinity', '-Infinity']);

function scalarCheck(node: SchemaNode): Check {
  const native = node.native ?? node.kind;
  const base = WRAPPED[native.replace('google.protobuf.', '')] ?? native;
  const range = RANGES[base];
  if (range) {
    return (value, path, issues) => {
      const integer = toBigInt(value);
      if (integer === undefined)
        issues.push(issue(path, 'type', 'must be an integer, or a string holding one', value, base));
      else if (integer < range[0] || integer > range[1]) {
        issues.push(issue(path, 'range', `is outside the range of ${base}`, value, base));
      }
    };
  }
  const type =
    (ok: (v: unknown) => boolean, message: string, code = 'type'): Check =>
    (value, path, issues) => {
      if (!ok(value)) issues.push(issue(path, code, message, value, base));
    };
  switch (base) {
    case 'double':
    case 'float':
      return type((v) => typeof v === 'number' || NON_FINITE.has(v as string), 'must be a number');
    case 'bool':
      return type((v) => typeof v === 'boolean', 'must be a boolean');
    case 'string':
      return type((v) => typeof v === 'string', 'must be a string');
    case 'bytes':
      return type(
        (v) => v instanceof Uint8Array || (typeof v === 'string' && BASE64.test(v)),
        'must be base64 text',
      );
    case 'google.protobuf.Timestamp':
      return type(
        (v) =>
          v instanceof Date || (typeof v === 'string' && TIMESTAMP.test(v) && !Number.isNaN(Date.parse(v))),
        'must be an RFC 3339 timestamp',
        'format',
      );
    case 'google.protobuf.Duration':
      return type(
        (v) => typeof v === 'string' && DURATION.test(v),
        'must be a duration such as "3.5s"',
        'format',
      );
    case 'google.protobuf.FieldMask':
      return type((v) => typeof v === 'string', 'must be a string');
    case 'google.protobuf.NullValue':
      return type((v) => v === null || v === 'NULL_VALUE', 'must be null');
    default:
      return () => undefined;
  }
}

function toBigInt(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isInteger(value) ? BigInt(value) : undefined;
  return typeof value === 'string' && /^-?\d{1,20}$/.test(value) ? BigInt(value) : undefined;
}

const hooks: WalkHooks = {
  scalar: scalarCheck,
  enumeration(node) {
    const names = new Set(node.values.map((v) => v.value));
    const numbers = new Set(node.values.map((v) => v.number));
    return (value, path, issues) => {
      if (typeof value === 'string' && names.has(value)) return;
      if (typeof value === 'number' && Number.isInteger(value) && (node.open || numbers.has(value))) return;
      issues.push(
        issue(path, 'enum', `must be one of ${[...names].map((n) => JSON.stringify(n)).join(', ')}`, value),
      );
    };
  },
  union: () => () => undefined, // Protobuf has no unions; `oneof` is checked per object below.
  fieldNames: payloadNames,
  mapKey(node) {
    if (node.kind === 'string') return null;
    const check = node.kind === 'boolean' ? null : scalarCheck(node);
    return (value, path, issues) => {
      if (check) check(value, path, issues);
      else if (value !== 'true' && value !== 'false')
        issues.push(issue(path, 'type', 'key must be true or false', value));
    };
  },
  object(node) {
    const groups = new Map<string, Field[]>();
    for (const field of node.fields) {
      if (field.group) groups.set(field.group, [...(groups.get(field.group) ?? []), field]);
    }
    if (groups.size === 0) return null;
    return (value, path, issues) => {
      if (!isRecord(value)) return;
      for (const [group, fields] of groups) {
        const set = fields.filter((f) =>
          payloadNames(f).some((n) => value[n] !== undefined && value[n] !== null),
        );
        if (set.length > 1) {
          const names = set.map((f) => f.name).join(', ');
          issues.push(
            issue(joinPath(path, group), 'oneof', `allows only one of its fields, but ${names} are set`),
          );
        }
      }
    };
  },
};

/** ProtoJSON treats an explicit null as "not set" for every field. */
function dropNulls(check: Check): Check {
  return (value, path, issues) => {
    const found: ValidationIssue[] = [];
    check(value, path, found);
    for (const item of found) if (item.actual !== null || item.path === path) issues.push(item);
  };
}

function compile(schema: UniversalSchema, options: CompileOptions): PayloadValidator {
  const check = dropNulls(compileWalk(schema, hooks));
  return {
    validate(payload) {
      const issues: ValidationIssue[] = [];
      check(payload, '', issues);
      return options.failFast ? issues.slice(0, 1) : issues;
    },
  };
}

export const protobufAdapter: FormatAdapter = {
  id: 'protobuf',
  label: 'Protocol Buffers',
  fileExtensions: ['.proto'],
  detect(source, filename) {
    if (filename?.endsWith('.proto')) return 1;
    if (/^\s*(?:syntax\s*=\s*["']proto[23]["']|edition\s*=)/m.test(source)) return 0.95;
    return /^\s*message\s+\w+\s*\{/m.test(source) ? 0.8 : 0;
  },
  parse(source, options, limits): ParsedSchema {
    if (source.trim() === '') throw parseError('The schema source is empty');
    const { root } = parseProto(source, limits);
    const message = selectMessage(root, options);
    const converter = new ProtoConverter();
    const node = converter.message(message);
    const file = message.root as protobuf.Root;
    const schema: UniversalSchema = {
      format: 'protobuf',
      dialect: 'protobuf',
      name: message.name,
      namespace: message.parent ? fullName(message.parent) : '',
      root: node,
      definitions: converter.definitions,
      extensions: { protobuf: { messageType: fullName(message) } },
      diagnostics: [],
    };
    if (message.comment) schema.description = message.comment;
    if (/^\s*syntax\s*=/m.test(source) === false && !/^\s*edition\s*=/m.test(source)) {
      schema.diagnostics.push({
        severity: 'warning',
        code: 'missing_syntax',
        message: 'The file does not declare a syntax, so it is read as proto2.',
      });
    }
    const document: ProtoDocument = { root: file, message };
    // Fields are hashed by number, so neither formatting nor declaration order changes the fingerprint.
    const fingerprint = contentHash({
      format: 'protobuf',
      options,
      root: node,
      definitions: converter.definitions,
    });
    return { schema, document, fingerprint };
  },
  compile: (parsed, options) => compile(parsed.schema, options),
  codec(parsed): PayloadCodec {
    const { message } = parsed.document as ProtoDocument;
    return {
      encode: (payload) => message.encode(protojson.fromJson(message, payload)).finish(),
      decode: (bytes) => protojson.toJson(message, message.decode(bytes)),
    };
  },
  listEntries(source: string, limits: ParseLimits): SourceEntry[] {
    const { root } = parseProto(source, limits);
    return topLevelMessages(root).map((m) => ({
      name: fullName(m),
      ...(m.comment ? { description: m.comment } : {}),
      options: { messageType: fullName(m) },
    }));
  },
};
