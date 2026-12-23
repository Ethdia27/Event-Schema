import { contentHash, isPlainObject, type JsonObject, type JsonValue } from '@eventschema/core';
import { DEFAULT_LIMITS, type FormatAdapter, jsonCodec, type ParsedSchema } from '../adapter.js';
import { parseDocument, parseError, tryParseDocument } from '../documents.js';
import { compileJsonSchema, parseJsonSchemaDocument } from './json-schema.js';

/**
 * CloudEvents standardises the envelope of an event but not a language for describing event types. This
 * adapter reads a small definition document: the fixed context attributes, the extension attributes, and
 * a JSON Schema for `data`. It expands the definition into a JSON Schema for the structured-mode event.
 *
 * ```yaml
 * cloudevents: "1.0"
 * type: com.example.order.created
 * source: { type: string, pattern: "^/orders/" }
 * subject: required
 * extensions:
 *   tenantid: { type: string, required: true }
 * data: { type: object, properties: { orderId: { type: string } } }
 * ```
 */
const KNOWN = new Set([
  'cloudevents',
  'type',
  'source',
  'subject',
  'time',
  'datacontenttype',
  'dataschema',
  'extensions',
  'data',
  'title',
  'description',
  '$defs',
]);
const CONTEXT = new Set([
  'specversion',
  'id',
  'type',
  'source',
  'subject',
  'time',
  'datacontenttype',
  'dataschema',
  'data',
  'data_base64',
]);

function expand(document: JsonValue): JsonObject {
  if (!isPlainObject(document) || document.cloudevents === undefined) {
    throw parseError('Not a CloudEvents definition: the "cloudevents" field is missing');
  }
  const d = document as JsonObject;
  if (String(d.cloudevents) !== '1.0' && d.cloudevents !== 1) {
    throw parseError(`CloudEvents ${String(d.cloudevents)} is not supported; use "1.0"`);
  }
  const unknown = Object.keys(d).filter((k) => !KNOWN.has(k) && !k.startsWith('x-'));
  if (unknown.length > 0)
    throw parseError(`Unknown keys in the CloudEvents definition: ${unknown.join(', ')}`);
  if (typeof d.type !== 'string' || d.type === '')
    throw parseError('A CloudEvents definition needs a "type"');

  const required = ['specversion', 'id', 'source', 'type'];
  const attribute = (key: string, base: JsonObject): JsonObject => {
    const value = d[key];
    if (value === undefined || value === 'optional') return base;
    if (value === 'required') {
      if (!required.includes(key)) required.push(key);
      return base;
    }
    if (typeof value === 'string') return { ...base, const: value };
    if (isPlainObject(value)) {
      const { required: isRequired, ...schema } = value as JsonObject;
      if (isRequired === true && !required.includes(key)) required.push(key);
      return { ...base, ...schema };
    }
    throw parseError(`"${key}" must be a string, "required", "optional" or a schema`);
  };

  const properties: JsonObject = {
    specversion: { type: 'string', const: '1.0' },
    id: { type: 'string', minLength: 1 },
    source: attribute('source', { type: 'string', format: 'uri-reference', minLength: 1 }),
    type: { type: 'string', const: d.type },
    subject: attribute('subject', { type: 'string', minLength: 1 }),
    time: attribute('time', { type: 'string', format: 'date-time' }),
    datacontenttype: attribute('datacontenttype', { type: 'string', minLength: 1 }),
    dataschema: attribute('dataschema', { type: 'string', format: 'uri' }),
  };
  if (d.extensions !== undefined && !isPlainObject(d.extensions))
    throw parseError('"extensions" must be an object');
  for (const [name, definition] of Object.entries((d.extensions ?? {}) as JsonObject)) {
    if (!/^[a-z0-9]+$/.test(name) || CONTEXT.has(name)) {
      throw parseError(
        `"${name}" is not a valid extension name`,
        undefined,
        'Use lowercase letters and digits only.',
      );
    }
    if (!isPlainObject(definition)) throw parseError(`Extension "${name}" must be a schema`);
    const { required: isRequired, ...schema } = definition as JsonObject;
    if (isRequired === true) required.push(name);
    properties[name] = schema;
  }
  if (d.data !== undefined) {
    properties.data = d.data;
    required.push('data');
  }
  return {
    ...(typeof d.title === 'string' ? { title: d.title } : {}),
    ...(typeof d.description === 'string' ? { description: d.description } : {}),
    type: 'object',
    properties,
    required,
    ...(d.$defs === undefined ? {} : { $defs: d.$defs }),
  };
}

export const cloudEventsAdapter: FormatAdapter = {
  id: 'cloudevents',
  label: 'CloudEvents',
  fileExtensions: ['.yaml', '.yml', '.json'],
  detect(source) {
    const document = tryParseDocument(source, DEFAULT_LIMITS);
    return isPlainObject(document) && document.cloudevents !== undefined && document.type !== undefined
      ? 1
      : 0;
  },
  parse(source, options, limits): ParsedSchema {
    const definition = parseDocument(source, limits) as JsonObject;
    const document = expand(definition);
    const { schema } = parseJsonSchemaDocument(document, limits);
    return {
      schema: {
        ...schema,
        format: 'cloudevents',
        name: String(definition.type),
        contentType: 'application/cloudevents+json',
        extensions: { ...schema.extensions, cloudevents: { specversion: '1.0', type: definition.type! } },
      },
      document,
      fingerprint: contentHash({ format: 'cloudevents', options, document }),
    };
  },
  compile: (parsed, options) => compileJsonSchema(parsed.document as JsonValue, options),
  codec: () => jsonCodec,
};
