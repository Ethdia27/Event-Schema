import { resolveNode } from '@eventschema/core';
import { createFormatRegistry, type FormatAdapter, findUnknownFields } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';

const formats = createFormatRegistry();
const issues = (format: string, source: string, payload: unknown, options = {}) =>
  formats
    .compile(formats.parse(format, source, options))
    .validate(payload)
    .map((i) => `${i.path}:${i.code}`);

const AVRO = JSON.stringify({
  type: 'record',
  name: 'OrderCreated',
  namespace: 'com.acme',
  doc: 'An order',
  fields: [
    { name: 'id', type: 'string' },
    { name: 'total', type: { type: 'bytes', logicalType: 'decimal', precision: 10, scale: 2 } },
    { name: 'placedAt', type: { type: 'long', logicalType: 'timestamp-millis' } },
    { name: 'note', type: ['null', 'string'], default: null },
    { name: 'status', type: { type: 'enum', name: 'Status', symbols: ['OPEN', 'CLOSED'], default: 'OPEN' } },
    {
      name: 'lines',
      type: {
        type: 'array',
        items: {
          type: 'record',
          name: 'Line',
          fields: [
            { name: 'qty', type: 'int' },
            { name: 'next', type: ['null', 'Line'], default: null },
          ],
        },
      },
    },
    { name: 'ref', type: ['string', 'long'] },
  ],
});

describe('Avro', () => {
  const valid = { id: '1', total: '\u0001', placedAt: 1, status: 'OPEN', lines: [{ qty: 1 }], ref: 'a' };

  it('converts named, logical and recursive types', () => {
    const { schema } = formats.parse('avro', AVRO);
    expect(schema).toMatchObject({ name: 'OrderCreated', namespace: 'com.acme', dialect: 'avro' });
    expect(Object.keys(schema.definitions).sort()).toEqual([
      'com.acme.Line',
      'com.acme.OrderCreated',
      'com.acme.Status',
    ]);
    const root = resolveNode(schema, schema.root);
    expect(root.kind === 'object' && root.fields.find((f) => f.name === 'total')?.schema).toMatchObject({
      kind: 'bytes',
      logicalType: 'decimal',
      constraints: { precision: 10, scale: 2 },
    });
  });

  it('validates bare values and the Avro JSON encoding', () => {
    expect(issues('avro', AVRO, valid)).toEqual([]);
    expect(issues('avro', AVRO, { ...valid, note: { string: 'x' }, ref: { long: 5 } })).toEqual([]);
  });

  it('reports field-level problems', () => {
    const payload = {
      ...valid,
      id: undefined,
      status: 'X',
      lines: [{ qty: 2 ** 40 }, { qty: 1, next: { qty: 'a' } }],
      ref: true,
    };
    expect(issues('avro', AVRO, payload)).toEqual([
      'id:required',
      'status:enum',
      'lines[0].qty:range',
      'lines[1].next.qty:type',
      'ref:union',
    ]);
  });

  it('round-trips binary data', () => {
    const codec = formats.codec(formats.parse('avro', AVRO));
    const value = { ...valid, total: Buffer.from([1, 2]), note: 'n', lines: [{ qty: 3, next: null }] };
    expect(JSON.parse(JSON.stringify(codec.decode(codec.encode(value))))).toEqual(
      JSON.parse(JSON.stringify(value)),
    );
  });

  it.each([
    ['{"type":"record","name":"A","fields":[{"name":"x","type":"Missing"}]}', /unknown type "Missing"/],
    ['{"type":"record","name":"A"}', /missing "fields"/],
    ['{"type":"record","name":"1A","fields":[]}', /not a valid Avro name/],
    [
      '{"type":"record","name":"A","fields":[{"name":"x","type":"int"},{"name":"x","type":"int"}]}',
      /defined twice/,
    ],
    [
      '{"type":"record","name":"A","fields":[{"name":"x","type":["int","int"]}]}',
      /cannot contain "int" twice/,
    ],
    [
      '{"type":"record","name":"A","fields":[{"name":"x","type":"int","default":"no"}]}',
      /Not a valid Avro schema/,
    ],
    ['{"type":"enum","name":"E","symbols":["A"],"default":"B"}', /not one of its symbols/],
    ['{"type":"fixed","name":"F","size":-1}', /non-negative/],
  ])('rejects %s', (source, message) => {
    expect(() => formats.parse('avro', source)).toThrow(message);
  });
});

const PROTO = `
syntax = "proto3";
package acme.orders;
import "google/protobuf/timestamp.proto";

// Emitted when an order is placed.
message OrderCreated {
  reserved 4, 8 to 10;
  reserved "legacy_id";
  string order_id = 1; // Public identifier
  optional int64 total_cents = 2;
  repeated Line lines = 3;
  Status status = 5;
  map<string, int32> counters = 6;
  google.protobuf.Timestamp placed_at = 7;
  oneof payment { string card = 11; string voucher = 12; }
}
message Line { string sku = 1; uint32 qty = 2; Line parent = 3; }
enum Status { STATUS_UNSPECIFIED = 0; STATUS_OPEN = 1; }
`;

describe('Protobuf', () => {
  it('picks the message nothing else refers to and keeps wire details', () => {
    const { schema } = formats.parse('protobuf', PROTO);
    expect(schema).toMatchObject({ name: 'OrderCreated', namespace: 'acme.orders' });
    const root = resolveNode(schema, schema.root);
    if (root.kind !== 'object') return expect.unreachable();
    expect(root.description).toBe('Emitted when an order is placed.');
    expect(root.reserved).toEqual({
      ids: [
        [4, 4],
        [8, 10],
      ],
      names: ['legacy_id'],
    });
    expect(root.fields.find((f) => f.id === 1)).toMatchObject({
      name: 'order_id',
      description: 'Public identifier',
    });
    expect(root.fields.find((f) => f.id === 11)).toMatchObject({ group: 'payment' });
    expect(root.fields.find((f) => f.id === 7)?.schema).toMatchObject({ logicalType: 'timestamp' });
  });

  it('validates ProtoJSON payloads', () => {
    const ok = {
      orderId: 'o1',
      total_cents: '9007199254740993',
      lines: [{ sku: 'a', qty: 1 }],
      status: 'STATUS_OPEN',
      counters: { a: 1 },
      placedAt: '2026-01-01T00:00:00Z',
      card: 'x',
    };
    expect(issues('protobuf', PROTO, ok)).toEqual([]);
    const bad = {
      order_id: 5,
      lines: [{ qty: -1 }],
      status: 'NOPE',
      counters: { a: 'x' },
      placedAt: 'today',
      card: 'x',
      voucher: 'y',
    };
    expect(issues('protobuf', PROTO, bad).sort()).toEqual(
      [
        'counters.a:type',
        'lines[0].qty:range',
        'order_id:type',
        'payment:oneof',
        'placedAt:format',
        'status:enum',
      ].sort(),
    );
  });

  it('round-trips binary data', () => {
    const codec = formats.codec(formats.parse('protobuf', PROTO));
    const value = {
      orderId: 'o1',
      totalCents: '5',
      lines: [{ sku: 'a', qty: 1 }],
      placedAt: '2026-01-01T00:00:00Z',
    };
    expect(codec.decode(codec.encode(value))).toEqual(value);
  });

  it('ignores formatting and declaration order in the fingerprint', () => {
    const a = formats.parse('protobuf', 'syntax="proto3"; message A { string x = 1; int32 y = 2; }');
    const b = formats.parse(
      'protobuf',
      'syntax = "proto3";\nmessage A {\n  int32 y = 2;\n  string x = 1;\n}\n',
    );
    expect(a.fingerprint).toBe(b.fingerprint);
  });

  it('asks which message is meant when the file is ambiguous', () => {
    const source = 'syntax="proto3"; message A { string x = 1; } message B { string y = 1; }';
    expect(() => formats.parse('protobuf', source)).toThrow(/several messages/);
    expect(formats.parse('protobuf', source, { messageType: 'B' }).schema.name).toBe('B');
    expect(formats.listEntries('protobuf', source).map((e) => e.name)).toEqual(['A', 'B']);
  });

  it.each([
    ['syntax="proto3"; message A { string x = 1; string y = 1; }', /duplicate id/],
    ['syntax="proto3"; import "other.proto"; message A {}', /Cannot resolve import "other.proto"/],
    ['syntax="proto3"; message A { Missing x = 1; }', /Not a valid Protobuf file/],
    ['syntax="proto3"; enum E { A = 1; } message M { E e = 1; }', /must be 0/],
    ['not a proto', /Not a valid Protobuf file/],
  ])('rejects %j', (source, message) => {
    expect(() => formats.parse('protobuf', source)).toThrow(message);
  });
});

const ASYNC3 = `
asyncapi: 3.0.0
info: { title: Orders, version: 1.0.0 }
defaultContentType: application/json
channels:
  orders:
    address: orders.v1
    messages:
      created: { $ref: '#/components/messages/OrderCreated' }
      cancelled: { $ref: '#/components/messages/OrderCancelled' }
operations: {}
components:
  messages:
    OrderCreated:
      headers: { type: object, properties: { tenant: { type: string } }, required: [tenant] }
      payload: { $ref: '#/components/schemas/Order' }
    OrderCancelled:
      payload:
        schemaFormat: application/vnd.apache.avro;version=1.9.0
        schema: { type: record, name: Cancelled, fields: [{ name: id, type: string }] }
  schemas:
    Order: { type: object, required: [id], properties: { id: { type: string }, customer: { $ref: '#/components/schemas/Customer' } } }
    Customer: { type: object, properties: { name: { type: string }, referrer: { $ref: '#/components/schemas/Customer' } } }
`;
const ASYNC2 = `
asyncapi: 2.6.0
info: { title: Orders, version: 1.0.0 }
channels:
  order/created:
    publish:
      message: { payload: { type: object, properties: { id: { type: string } }, required: [id] } }
`;

describe('AsyncAPI', () => {
  it('lists and extracts messages from version 3 documents', () => {
    expect(formats.listEntries('asyncapi', ASYNC3).map((e) => e.name)).toEqual([
      'OrderCreated',
      'OrderCancelled',
    ]);
    expect(() => formats.parse('asyncapi', ASYNC3)).toThrow(/defines 2 messages/);
    const created = formats.parse('asyncapi', ASYNC3, { message: 'OrderCreated' }).schema;
    expect(created).toMatchObject({ dialect: 'json-schema', contentType: 'application/json' });
    expect(created.extensions.asyncapi).toMatchObject({ channels: [{ address: 'orders.v1' }] });
    expect(created.parts?.headers?.root).toMatchObject({ kind: 'object' });
  });

  it('applies the rules of the payload language', () => {
    const cancelled = formats.parse('asyncapi', ASYNC3, { message: 'OrderCancelled' });
    expect(cancelled.schema.dialect).toBe('avro');
    expect(
      formats
        .compile(cancelled)
        .validate({})
        .map((i) => i.path),
    ).toEqual(['id']);
    expect(
      issues('asyncapi', ASYNC3, { customer: { referrer: { name: 1 } } }, { message: 'OrderCreated' }).sort(),
    ).toEqual(['customer.referrer.name:type', 'id:required']);
  });

  it('reads version 2 documents and names inline messages after their channel', () => {
    expect(formats.listEntries('asyncapi', ASYNC2).map((e) => e.name)).toEqual(['order/created']);
    expect(issues('asyncapi', ASYNC2, {})).toEqual(['id:required']);
  });

  it.each([
    ['asyncapi: 1.2.0\n', /not supported/],
    ['asyncapi: 3.0.0\nchannels: {}\n', /does not define any messages/],
    ['asyncapi: 3.0.0\ncomponents: { messages: { A: {} } }\n', /no payload schema/],
    [
      'asyncapi: 3.0.0\ncomponents: { messages: { A: { payload: { schemaFormat: application/raml+yaml, schema: {} } } } }\n',
      /not supported inside AsyncAPI/,
    ],
    [
      'asyncapi: 3.0.0\ncomponents: { messages: { A: { $ref: "#/components/messages/A" } } }\n',
      /never resolve/,
    ],
  ])('rejects %j', (source, message) => {
    expect(() => formats.parse('asyncapi', source)).toThrow(message);
  });
});

const CLOUD = `
cloudevents: "1.0"
type: com.acme.order.created
source: { pattern: "^/orders" }
subject: required
extensions:
  tenantid: { type: string, required: true }
data: { type: object, properties: { id: { type: string } }, required: [id] }
`;

describe('CloudEvents', () => {
  it('validates the envelope and the data together', () => {
    const event = {
      specversion: '1.0',
      id: '1',
      type: 'com.acme.order.created',
      source: '/orders',
      subject: 's',
      tenantid: 't',
      data: { id: 'x' },
    };
    expect(issues('cloudevents', CLOUD, event)).toEqual([]);
    expect(
      issues('cloudevents', CLOUD, {
        ...event,
        type: 'other',
        source: '/x',
        subject: undefined,
        tenantid: undefined,
        data: {},
      }).sort(),
    ).toEqual(
      ['data.id:required', 'source:pattern', 'subject:required', 'tenantid:required', 'type:const'].sort(),
    );
  });

  it.each([
    ['cloudevents: "0.3"\ntype: a\n', /not supported/],
    ['cloudevents: "1.0"\n', /needs a "type"/],
    [
      'cloudevents: "1.0"\ntype: a\nextensions: { Bad-Name: { type: string } }\n',
      /not a valid extension name/,
    ],
    ['cloudevents: "1.0"\ntype: a\nsorce: x\n', /Unknown keys.*sorce/],
  ])('rejects %j', (source, message) => {
    expect(() => formats.parse('cloudevents', source)).toThrow(message);
  });
});

describe('format registry', () => {
  it('detects each format from its content', () => {
    const detect = (source: string) => formats.detect(source)?.id;
    expect(detect(AVRO)).toBe('avro');
    expect(detect(PROTO)).toBe('protobuf');
    expect(detect(ASYNC3)).toBe('asyncapi');
    expect(detect(CLOUD)).toBe('cloudevents');
    expect(detect('{"type":"object"}')).toBe('json-schema');
    expect(detect('hello')).toBeUndefined();
  });

  it('accepts additional formats without changes to the engine', () => {
    const custom: FormatAdapter = {
      ...formats.get('json-schema'),
      id: 'custom',
      label: 'Custom',
      detect: () => 0,
    };
    const registry = createFormatRegistry().register(custom);
    expect(registry.parse('custom', '{"type":"object"}').schema.root.kind).toBe('object');
    expect(() => registry.register(custom)).toThrow(/already registered/);
    expect(() => registry.get('thrift')).toThrow(/not supported/);
  });

  it('finds undocumented fields in every format', () => {
    const unknown = (format: string, source: string, payload: unknown) =>
      findUnknownFields(formats.parse(format, source).schema, payload, 'error').map((i) => i.path);
    expect(unknown('protobuf', PROTO, { orderId: '1', order_id: '1', lines: [{ skew: 1 }] })).toEqual([
      'lines[0].skew',
    ]);
    expect(unknown('avro', AVRO, { id: '1', extra: 1 })).toEqual(['extra']);
    const union =
      '{"type":"object","properties":{"u":{"anyOf":[{"type":"object","properties":{"a":{}}},{"type":"object","properties":{"b":{}}}]}}}';
    expect(unknown('json-schema', union, { u: { a: 1, b: 1, c: 1 }, d: 1 })).toEqual(['u.c', 'd']);
  });
});
