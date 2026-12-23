import {
  contentHash,
  type FormatOptions,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  type UniversalSchema,
} from '@eventschema/core';
import {
  DEFAULT_LIMITS,
  type FormatAdapter,
  jsonCodec,
  type ParsedSchema,
  type SourceEntry,
} from '../adapter.js';
import {
  parseDocument,
  parseError,
  resolvePointer,
  tryParseDocument,
  unescapePointer,
} from '../documents.js';
import { avroCodec, compileAvro, parseAvroDocument } from './avro.js';
import { compileJsonSchema, parseJsonSchemaDocument } from './json-schema.js';
import { escapePointer, mapRefs, walkSchema } from './json-schema-walk.js';

/**
 * Reads AsyncAPI 2.x and 3.x documents. AsyncAPI describes messages and channels but delegates payloads
 * to another schema language, so this adapter extracts one message and hands its payload to the adapter
 * for that language. The compatibility rules follow the payload language.
 */
interface Message {
  name: string;
  pointer: string;
  description?: string;
  channels: Array<{ address: string; action: string }>;
}

interface AsyncDocument {
  kind: 'json-schema' | 'avro';
  payload: JsonValue;
}

const JSON_SCHEMA_FORMATS =
  /^application\/(?:schema\+(?:json|yaml)|vnd\.aai\.asyncapi(?:\+(?:json|yaml))?)(?:;|$)/;
const AVRO_FORMATS = /^application\/vnd\.apache\.avro/;

function assertVersion(document: JsonValue): JsonObject {
  if (!isPlainObject(document) || typeof document.asyncapi !== 'string') {
    throw parseError('Not an AsyncAPI document: the "asyncapi" version field is missing');
  }
  if (!/^[23]\./.test(document.asyncapi)) {
    throw parseError(`AsyncAPI ${document.asyncapi} is not supported`, undefined, 'Use AsyncAPI 2.x or 3.x.');
  }
  return document as JsonObject;
}

/** Follows local references so that each message is identified by where it is defined. */
function follow(document: JsonObject, pointer: string): { value: unknown; pointer: string } {
  let at = pointer;
  for (let hops = 0; hops < 32; hops++) {
    const value = resolvePointer(document, at);
    if (!isPlainObject(value) || typeof value.$ref !== 'string') return { value, pointer: at };
    if (!value.$ref.startsWith('#/')) {
      throw parseError(`Reference "${value.$ref}" points outside the document`, { pointer: at });
    }
    at = value.$ref.slice(1);
  }
  throw parseError(`References starting at #${pointer} never resolve`);
}

function collectMessages(document: JsonObject): Message[] {
  const found = new Map<string, Message>();
  const add = (pointer: string, channel?: { address: string; action: string }, fallback?: string): void => {
    const target = follow(document, pointer);
    if (!isPlainObject(target.value)) throw parseError(`#${pointer} is not a message`);
    const existing = found.get(target.pointer);
    if (existing) {
      if (channel) existing.channels.push(channel);
      return;
    }
    const value = target.value as JsonObject;
    const last = unescapePointer(target.pointer.split('/').at(-1)!);
    const name = typeof value.name === 'string' ? value.name : last === 'message' ? (fallback ?? last) : last;
    const description = value.description ?? value.summary ?? value.title;
    found.set(target.pointer, {
      name,
      pointer: target.pointer,
      ...(typeof description === 'string' ? { description } : {}),
      channels: channel ? [channel] : [],
    });
  };

  const channels = isPlainObject(document.channels) ? (document.channels as JsonObject) : {};
  for (const key of Object.keys(channels)) {
    const base = `/channels/${escapePointer(key)}`;
    const channel = follow(document, base);
    if (!isPlainObject(channel.value)) continue;
    const c = channel.value as JsonObject;
    if (String(document.asyncapi).startsWith('2.')) {
      for (const action of ['publish', 'subscribe']) {
        const operation = c[action];
        if (!isPlainObject(operation) || operation.message === undefined) continue;
        const at = `${channel.pointer}/${action}/message`;
        const message = follow(document, at);
        const oneOf = isPlainObject(message.value) ? message.value.oneOf : undefined;
        const targets = Array.isArray(oneOf) ? oneOf.map((_, i) => `${message.pointer}/oneOf/${i}`) : [at];
        for (const target of targets) add(target, { address: key, action }, key);
      }
    } else if (isPlainObject(c.messages)) {
      const address = typeof c.address === 'string' ? c.address : key;
      for (const name of Object.keys(c.messages)) {
        add(`${channel.pointer}/messages/${escapePointer(name)}`, { address, action: 'channel' }, name);
      }
    }
  }
  const components = document.components as JsonObject | undefined;
  if (isPlainObject(components?.messages)) {
    for (const name of Object.keys(components.messages)) add(`/components/messages/${escapePointer(name)}`);
  }
  return [...found.values()];
}

function selectMessage(messages: Message[], options: FormatOptions): Message {
  const available = messages.map((m) => m.name);
  if (typeof options.message === 'string') {
    const matches = messages.filter((m) => m.name === options.message);
    if (matches.length === 1) return matches[0]!;
    throw parseError(
      matches.length === 0
        ? `Message "${options.message}" is not defined`
        : `More than one message is named "${options.message}"`,
      { available },
    );
  }
  if (messages.length === 0) throw parseError('The AsyncAPI document does not define any messages');
  if (messages.length === 1) return messages[0]!;
  throw parseError(
    `The AsyncAPI document defines ${messages.length} messages`,
    { available },
    'Set the "message" option to choose one, or register each message as its own event.',
  );
}

/** Copies a schema out of the document, bringing along every definition it refers to. */
function extractSchema(document: JsonObject, pointer: string): JsonValue {
  const definitions: JsonObject = {};
  const names = new Map<string, string>();
  const rewrite = (ref: string): string => {
    if (!ref.startsWith('#')) throw parseError(`Reference "${ref}" points outside the document`, { ref });
    const target = ref.slice(1);
    let name = names.get(target);
    if (name === undefined) {
      const short = unescapePointer(target.split('/').at(-1) || 'root');
      name = short;
      for (let i = 2; Object.hasOwn(definitions, name); i++) name = `${short}_${i}`;
      names.set(target, name);
      const definition = resolvePointer(document, target);
      if (definition === undefined) throw parseError(`Reference "${ref}" does not resolve`, { ref });
      definitions[name] = true;
      definitions[name] = mapRefs(definition as JsonValue, rewrite);
    }
    return `#/$defs/${escapePointer(name)}`;
  };
  const schema = mapRefs(resolvePointer(document, pointer) as JsonValue, rewrite);
  if (!isPlainObject(schema)) return schema;
  const local = isPlainObject(schema.$defs) ? (schema.$defs as JsonObject) : {};
  for (const { schema: node } of walkSchema(schema)) delete node.discriminator;
  return Object.keys(definitions).length > 0
    ? ({ ...schema, $defs: { ...local, ...definitions } } as JsonObject)
    : (schema as JsonObject);
}

export const asyncApiAdapter: FormatAdapter = {
  id: 'asyncapi',
  label: 'AsyncAPI',
  fileExtensions: ['.yaml', '.yml', '.json'],
  detect(source) {
    const document = tryParseDocument(source, DEFAULT_LIMITS);
    return isPlainObject(document) && typeof document.asyncapi === 'string' ? 1 : 0;
  },
  listEntries(source, limits): SourceEntry[] {
    return collectMessages(assertVersion(parseDocument(source, limits))).map((m) => ({
      name: m.name,
      ...(m.description ? { description: m.description } : {}),
      options: { message: m.name },
    }));
  },
  parse(source, options, limits): ParsedSchema {
    const document = assertVersion(parseDocument(source, limits));
    const message = selectMessage(collectMessages(document), options);
    const definition = resolvePointer(document, message.pointer) as JsonObject;
    if (definition.payload === undefined) throw parseError(`Message "${message.name}" has no payload schema`);

    let payloadPointer = `${message.pointer}/payload`;
    let format = definition.schemaFormat;
    const wrapped = follow(document, payloadPointer);
    // AsyncAPI 3 moves schemaFormat next to the schema.
    if (
      isPlainObject(wrapped.value) &&
      wrapped.value.schemaFormat !== undefined &&
      wrapped.value.schema !== undefined
    ) {
      format = wrapped.value.schemaFormat as JsonValue;
      payloadPointer = `${wrapped.pointer}/schema`;
    }
    const mediaType = typeof format === 'string' ? format : 'application/vnd.aai.asyncapi';
    const kind = AVRO_FORMATS.test(mediaType)
      ? 'avro'
      : JSON_SCHEMA_FORMATS.test(mediaType)
        ? 'json-schema'
        : null;
    if (!kind) {
      throw parseError(
        `Payload format "${mediaType}" is not supported inside AsyncAPI`,
        { schemaFormat: mediaType },
        'Supported payload formats: JSON Schema and Avro.',
      );
    }
    const payload =
      kind === 'avro'
        ? (follow(document, payloadPointer).value as JsonValue)
        : extractSchema(document, payloadPointer);
    const parsed =
      kind === 'avro' ? parseAvroDocument(payload, limits) : parseJsonSchemaDocument(payload, limits);

    const schema: UniversalSchema = {
      ...parsed.schema,
      format: 'asyncapi',
      name: message.name,
      extensions: {
        ...parsed.schema.extensions,
        asyncapi: {
          version: document.asyncapi!,
          message: message.name,
          channels: message.channels.map((c) => ({ ...c })),
          ...(isPlainObject(document.info) ? { info: document.info as JsonObject } : {}),
        },
      },
    };
    if (message.description) schema.description = message.description;
    const contentType = definition.contentType ?? document.defaultContentType;
    if (typeof contentType === 'string') schema.contentType = contentType;
    let headers: JsonValue = null;
    if (definition.headers !== undefined) {
      headers = extractSchema(document, `${message.pointer}/headers`);
      const parsedHeaders = parseJsonSchemaDocument(headers, limits).schema;
      const prefix = (name: string) => `headers:${name}`;
      for (const [name, node] of Object.entries(parsedHeaders.definitions)) {
        schema.definitions[prefix(name)] = renameRefs(node, prefix) as typeof node;
      }
      schema.parts = {
        headers: {
          dialect: 'json-schema',
          root: renameRefs(parsedHeaders.root, prefix) as typeof parsedHeaders.root,
        },
      };
    }
    const content: AsyncDocument = { kind, payload };
    const fingerprint = contentHash({
      format: 'asyncapi',
      kind,
      payload,
      headers,
      contentType: contentType ?? null,
      name: message.name,
      description: message.description ?? null,
    });
    return { schema, document: content, fingerprint };
  },
  compile(parsed, options) {
    const { kind, payload } = parsed.document as AsyncDocument;
    return kind === 'avro' ? compileAvro(parsed.schema, options) : compileJsonSchema(payload, options);
  },
  codec(parsed) {
    const { kind, payload } = parsed.document as AsyncDocument;
    return kind === 'avro' ? avroCodec(payload) : jsonCodec;
  },
};

function renameRefs(value: unknown, rename: (name: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => renameRefs(v, rename));
  if (!isPlainObject(value)) return value;
  const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renameRefs(v, rename)]));
  if (value.kind === 'ref' && typeof value.ref === 'string') out.ref = rename(value.ref);
  return out;
}
