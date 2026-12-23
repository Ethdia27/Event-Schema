import { CodeGenerator, type GenerationResult } from '@eventschema/codegen';
import { createFormatRegistry, findUnknownFields } from '@eventschema/schema-engine';
import { type Json, Random, type Schema } from '../../compatibility/test/random.js';

export const formats = createFormatRegistry();
export const generator = new CodeGenerator();

export interface Sample {
  event: string;
  format: string;
  source: string;
  /** `described` payloads hold nothing that the schema does not mention. */
  payloads: Array<{ payload: Json; valid: boolean; described: boolean }>;
}

export function generate(language: string, sample: Sample, options = {}): GenerationResult {
  const { schema } = formats.parse(sample.format, sample.source);
  return generator.generate(language, { schema, event: sample.event, version: 1 }, options);
}

/** Optional fields that are null and absent ones look the same to Go and Java. */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v)]),
  );
}

const isValid = (format: string, source: string, payload: Json): boolean =>
  formats.compile(formats.parse(format, source), { assertFormats: false }).validate(payload).length === 0;

const sample = (event: string, format: string, source: string, payloads: Json[]): Sample => ({
  event,
  format,
  source,
  payloads: payloads.map((payload) => ({
    payload,
    valid: isValid(format, source, payload),
    described: findUnknownFields(formats.parse(format, source).schema, payload, 'error').length === 0,
  })),
});

export const ORDER = sample(
  'order.created',
  'json-schema',
  JSON.stringify({
    description: 'A customer placed an order.\nSent once per order. */ not a comment end',
    type: 'object',
    required: ['order_id', 'status', 'lines', 'payment', 'note'],
    additionalProperties: false,
    properties: {
      order_id: { type: 'string', format: 'uuid', description: 'Identifies the order' },
      status: { enum: ['new', 'paid', 'on-hold'], description: 'Where the order stands' },
      note: { type: ['string', 'null'], maxLength: 20 },
      priority: { enum: [1, 2, 3] },
      placed_at: { type: 'string', format: 'date-time' },
      total: { type: 'number', minimum: 0, deprecated: true },
      lines: { type: 'array', minItems: 1, items: { $ref: '#/$defs/Line' } },
      payment: { anyOf: [{ $ref: '#/$defs/Card' }, { $ref: '#/$defs/Transfer' }] },
      labels: { type: 'object', additionalProperties: { type: 'string' } },
      address: {
        type: 'object',
        required: ['city'],
        properties: {
          city: { type: 'string' },
          geo: { type: 'array', items: { type: 'number' }, maxItems: 2 },
        },
      },
      parent: { $ref: '#/$defs/Category' },
      anything: {},
    },
    $defs: {
      Line: {
        type: 'object',
        required: ['sku', 'quantity'],
        properties: {
          sku: { type: 'string', pattern: '^[A-Z]+$' },
          quantity: { type: 'integer', minimum: 1 },
        },
      },
      Card: {
        type: 'object',
        required: ['type', 'last4'],
        properties: { type: { const: 'card' }, last4: { type: 'string' } },
      },
      Transfer: {
        type: 'object',
        required: ['type', 'iban'],
        properties: { type: { const: 'transfer' }, iban: { type: 'string' } },
      },
      Category: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          parent: { $ref: '#/$defs/Category' },
          children: { type: 'array', items: { $ref: '#/$defs/Category' } },
        },
      },
    },
  }),
  [
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      lines: [{ sku: 'A', quantity: 1 }],
      payment: { type: 'card', last4: '1234' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'on-hold',
      note: 'x',
      priority: 2,
      total: 1.5,
      placed_at: '2026-01-01T00:00:00Z',
      lines: [{ sku: 'B', quantity: 2 }],
      payment: { type: 'transfer', iban: 'X' },
      labels: { a: 'b' },
      address: { city: 'Kiel', geo: [1, 2.5] },
      parent: { name: 'x', parent: { name: 'y' }, children: [{ name: 'z', children: [] }] },
      anything: { free: [1, null] },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'lost',
      note: null,
      lines: [{ sku: 'A', quantity: 1 }],
      payment: { type: 'card', last4: '1' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      lines: [],
      payment: { type: 'card', last4: '1' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      lines: [{ sku: 'a', quantity: 1 }],
      payment: { type: 'card', last4: '1' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      lines: [{ sku: 'A', quantity: 0 }],
      payment: { type: 'card', last4: '1' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      lines: [{ sku: 'A', quantity: 1 }],
      payment: { type: 'cash' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      lines: [{ sku: 'A', quantity: 1 }],
      payment: { type: 'card', last4: '1' },
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      lines: [{ sku: 'A', quantity: 1 }],
      payment: { type: 'card', last4: '1' },
      extra: 1,
    },
    {
      order_id: '3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f',
      status: 'paid',
      note: null,
      priority: null,
      lines: [{ sku: 'A', quantity: 1 }],
      payment: { type: 'card', last4: '1' },
    },
  ],
);

/** Names and texts that are special in at least one language. */
export const AWKWARD = sample(
  'class.map-2',
  'json-schema',
  JSON.stringify({
    description: 'Ends early? */ """ \\u002a\\u002f \\ // `x` $y @tag',
    type: 'object',
    required: ['class', 'order-id', 'orderId'],
    properties: {
      class: { type: 'string', description: 'Quote " and \\ backslash\nsecond line """' },
      'order-id': { type: 'string' },
      orderId: { type: 'integer' },
      '1st': { type: 'boolean' },
      _private: { type: 'string' },
      schema: { type: 'string' },
      model_config: { type: 'string' },
      hashCode: { type: 'string' },
      type: {
        type: 'object',
        properties: {
          list: { type: 'array', items: { type: 'object', properties: { string: { type: 'string' } } } },
        },
      },
      naïve: { type: 'string' },
      '-': { type: 'string' },
      map: { enum: ['', ' ', 'a b', 'A-B', 'a_b', 'name', 'None', '"', '\\', 'ü', '1'] },
      mixed: { enum: ['a', 1, true] },
      minus: { enum: [-1, 0, 1] },
      empty: { type: 'object', properties: {}, additionalProperties: false },
      tuple: {
        type: 'array',
        prefixItems: [{ type: 'string' }, { type: 'number' }],
        items: false,
        minItems: 1,
      },
      nothing: { type: 'null' },
      Object: { title: 'Object', type: 'object', properties: { List: { type: 'string' } } },
    },
  }),
  [
    { class: 'a', 'order-id': 'b', orderId: 1 },
    {
      class: 'a',
      'order-id': 'b',
      orderId: 1,
      '1st': true,
      _private: 'x',
      schema: 's',
      model_config: 'm',
      hashCode: 'h',
      type: { list: [{ string: 'x' }] },
      naïve: 'n',
      '-': 'dash',
      map: '\\',
      mixed: 1,
      minus: -1,
      empty: {},
      tuple: ['a', 1],
      nothing: null,
      Object: { List: 'l' },
    },
    { class: 1, 'order-id': 'b', orderId: 1 },
    { class: 'a', orderId: 1 },
    { class: 'a', 'order-id': 'b', orderId: 'b' },
  ],
);

export const AVRO = sample(
  'payment.completed',
  'avro',
  JSON.stringify({
    type: 'record',
    name: 'Payment',
    namespace: 'com.acme',
    doc: 'Money moved',
    fields: [
      { name: 'id', type: 'string' },
      { name: 'amount', type: { type: 'bytes', logicalType: 'decimal', precision: 9, scale: 2 } },
      { name: 'method', type: { type: 'enum', name: 'Method', symbols: ['CARD', 'CASH'] } },
      { name: 'count', type: 'int', default: 0 },
      { name: 'at', type: { type: 'long', logicalType: 'timestamp-millis' } },
      { name: 'refund_of', type: ['null', 'string'], default: null },
      {
        name: 'value',
        type: ['string', 'long', { type: 'record', name: 'Ref', fields: [{ name: 'key', type: 'string' }] }],
      },
      { name: 'attributes', type: { type: 'map', values: 'double' } },
      { name: 'checksum', type: { type: 'fixed', name: 'Checksum', size: 2 } },
    ],
  }),
  [
    {
      id: 'a',
      amount: '\u0001\u00ff',
      method: 'CARD',
      at: 1700000000000,
      value: 'x',
      attributes: { a: 1.5 },
      checksum: 'ab',
    },
    {
      id: 'a',
      amount: '',
      method: 'CASH',
      count: 2,
      at: 1,
      refund_of: 'r',
      value: { key: 'k' },
      attributes: {},
      checksum: 'ab',
    },
    {
      id: 'a',
      amount: '',
      method: 'CASH',
      count: 2,
      at: 1,
      refund_of: null,
      value: 5,
      attributes: {},
      checksum: 'ab',
    },
  ],
);

export const PROTOBUF = sample(
  'cart.closed',
  'protobuf',
  `syntax = "proto3";
package shop.v1;
import "google/protobuf/timestamp.proto";
// A cart that was closed.
message CartClosed {
  string cart_id = 1;
  int64 total_cents = 2;
  repeated Item items = 3;
  map<string, int32> counts = 4;
  Reason reason = 5;
  oneof payer { string user_id = 6; string company_id = 7; }
  bytes signature = 8;
  google.protobuf.Timestamp closed_at = 9;
  optional float rate = 10;
  uint64 big = 11;
  message Item { string sku = 1; uint32 quantity = 2; Item bundle = 3; }
  enum Reason { REASON_UNSPECIFIED = 0; REASON_PAID = 1; }
}`,
  [
    {
      cartId: 'a',
      totalCents: '9007199254740993',
      items: [{ sku: 'x', quantity: 1, bundle: { sku: 'y' } }],
      counts: { a: 1 },
      reason: 'REASON_PAID',
      userId: 'u',
      signature: 'AQI=',
      closedAt: '2026-01-01T00:00:00Z',
      rate: 0.5,
      big: '18446744073709551615',
    },
    { cartId: 'b', totalCents: 5 },
    {},
  ],
);

export const LISTS = sample(
  'tags.replaced',
  'json-schema',
  JSON.stringify({
    type: 'array',
    items: {
      anyOf: [
        { type: 'string' },
        { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
      ],
    },
  }),
  [['a', { id: 1 }], [], [1], [{ id: 'x' }], {}],
);
export const NULLABLE_ROOT = sample(
  'state.changed',
  'json-schema',
  JSON.stringify({ type: ['object', 'null'], required: ['a'], properties: { a: { type: 'integer' } } }),
  [null, { a: 1 }, { a: 'x' }, 5],
);

export const FIXED = [ORDER, AWKWARD, AVRO, PROTOBUF, LISTS, NULLABLE_ROOT];

// --- random schemas ---------------------------------------------------------------------------------------

const NAMES = ['id', 'user_name', 'total', 'items', 'kind', 'x-ref', 'data', 'parent'];

function randomNode(r: Random, depth: number): Schema {
  const roll = depth <= 0 ? r.int(0, 5) : r.int(0, 10);
  switch (roll) {
    case 0:
      return {
        type: 'string',
        ...(r.chance(0.3) ? { minLength: r.int(0, 2) } : {}),
        ...(r.chance(0.3) ? { maxLength: r.int(2, 5) } : {}),
      };
    case 1:
      return {
        type: 'integer',
        ...(r.chance(0.3) ? { minimum: r.int(-3, 2) } : {}),
        ...(r.chance(0.3) ? { exclusiveMaximum: r.int(3, 9) } : {}),
      };
    case 2:
      return { type: 'number', ...(r.chance(0.3) ? { minimum: 0.5 } : {}) };
    case 3:
      return { type: 'boolean' };
    case 4:
      return {
        enum: r.pick<Json[]>([
          ['a', 'b'],
          ['a', 'c d', ''],
          [1, 2],
          ['a', 3, false],
        ]),
      };
    case 5:
      return { type: [r.pick(['string', 'integer', 'boolean']), 'null'] };
    case 6:
      return {
        type: 'array',
        items: randomNode(r, depth - 1),
        ...(r.chance(0.3) ? { minItems: 1 } : {}),
        ...(r.chance(0.3) ? { maxItems: 3 } : {}),
      };
    case 7:
      return { anyOf: [randomNode(r, 0), randomNode(r, depth - 1)] };
    case 8:
      return { $ref: '#/$defs/Shared' };
    default:
      return randomObject(r, depth);
  }
}

function randomObject(r: Random, depth: number): Schema {
  const names = r.sample(NAMES, 0.5);
  return {
    type: 'object',
    properties: Object.fromEntries(names.map((n) => [n, randomNode(r, depth - 1)])),
    required: r.sample(names),
    ...(r.chance(0.4) ? { additionalProperties: r.chance(0.5) ? false : randomNode(r, 0) } : {}),
  };
}

function randomValue(r: Random, root: Schema, node: Schema, depth: number): Json {
  if (node.$ref) return randomValue(r, root, (root.$defs as Schema).Shared as Schema, depth - 1);
  if (node.anyOf) return randomValue(r, root, r.pick(node.anyOf as Schema[]), depth);
  if (node.enum) return r.pick(node.enum as Json[]);
  const type = Array.isArray(node.type) ? r.pick(node.type) : node.type;
  switch (type) {
    case 'string':
      return 'abcde'.slice(0, r.int((node.minLength as number) ?? 0, (node.maxLength as number) ?? 5));
    case 'integer':
      return r.int(
        (node.minimum as number) ?? -5,
        node.exclusiveMaximum === undefined ? 12 : (node.exclusiveMaximum as number) - 1,
      );
    case 'number':
      return r.pick([0.5, 1, 2.25]);
    case 'boolean':
      return r.chance(0.5);
    case 'null':
      return null;
    case 'array':
      return Array.from({ length: r.int((node.minItems as number) ?? 0, 2) }, () =>
        randomValue(r, root, node.items as Schema, depth - 1),
      );
    default: {
      const required = new Set(node.required as string[]);
      const entries = Object.entries(node.properties as Record<string, Schema>).filter(
        ([n]) => required.has(n) || (depth > 0 && r.chance(0.6)),
      );
      const out: Record<string, Json> = Object.fromEntries(
        entries.map(([n, s]) => [n, randomValue(r, root, s, depth - 1)]),
      );
      if (typeof node.additionalProperties === 'object' && r.chance(0.4))
        out.more = randomValue(r, root, node.additionalProperties as Schema, 0);
      return out;
    }
  }
}

/** Replaces, removes or adds one value somewhere in the payload. */
function mutate(r: Random, value: Json): Json {
  if (value !== null && typeof value === 'object' && r.chance(0.8)) {
    const copy = structuredClone(value) as Record<string, Json>;
    const keys = Object.keys(copy);
    if (keys.length > 0) {
      const key = r.pick(keys);
      if (Array.isArray(copy) || r.chance(0.6)) copy[key] = mutate(r, copy[key]!);
      else if (r.chance(0.5)) delete copy[key];
      else copy.added = 1;
      return copy;
    }
  }
  return r.pick<Json>([null, true, 7, -4, 1.5, 'zz', 'toolong!', [], {}, [1], { id: 1 }]);
}

export function randomSamples(count: number): Sample[] {
  return Array.from({ length: count }, (_, seed) => {
    const r = new Random(seed + 1);
    const root = {
      ...randomObject(r, 3),
      $defs: { Shared: { ...randomObject(r, 1), title: 'Shared' } },
    } as Schema;
    // A recursive reference through an optional field.
    if (r.chance(0.5)) {
      const shared = (root.$defs as Schema).Shared as Schema;
      (shared.properties as Schema).next = { $ref: '#/$defs/Shared' };
    }
    const payloads: Json[] = [];
    for (let i = 0; i < 12; i++) {
      const value = randomValue(r, root, root, 4);
      payloads.push(value, mutate(r, value));
    }
    return sample(`random.n${seed}`, 'json-schema', JSON.stringify(root), payloads);
  });
}
