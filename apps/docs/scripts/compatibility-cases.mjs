// Pairs of small schemas for the page "Compatibility rules": [change, before, after].

const json = (properties, required = [], rest = {}) =>
  JSON.stringify({ type: 'object', properties, required, ...rest });
const text = { type: 'string' };
const jsonCases = (rest) => [
  ['Add an optional field', json({ id: text }, [], rest), json({ id: text, note: text }, [], rest)],
  [
    'Add a required field',
    json({ id: text }, ['id'], rest),
    json({ id: text, note: text }, ['id', 'note'], rest),
  ],
  ['Remove an optional field', json({ id: text, note: text }, [], rest), json({ id: text }, [], rest)],
  [
    'Remove a required field',
    json({ id: text, note: text }, ['id', 'note'], rest),
    json({ id: text }, ['id'], rest),
  ],
];

const avro = (fields, name = 'Order') => JSON.stringify({ type: 'record', name, fields });
const id = { name: 'id', type: 'string' };
const field = (type, rest = {}) => ({ name: 'value', type, ...rest });
const symbols = (list, rest = {}) => ({ type: 'enum', name: 'Status', symbols: list, ...rest });

const proto = (body) => `syntax = "proto3";\nmessage Order {\n  string id = 1;\n${body}\n}\n`;
const status = (values) =>
  `  enum Status { ${values.map((v, i) => `${v} = ${i};`).join(' ')} }\n  Status s = 2;`;

export const CASES = [
  {
    title: 'JSON Schema',
    format: 'json-schema',
    notes:
      'JSON Schema allows fields that it does not mention, unless `additionalProperties` is `false`. ' +
      'That decides many of these answers, so the next table repeats some of them for closed objects.',
    cases: [
      ...jsonCases({}),
      ['Make an optional field required', json({ id: text }), json({ id: text }, ['id'])],
      ['Make a required field optional', json({ id: text }, ['id']), json({ id: text })],
      [
        'Widen `integer` to `number`',
        json({ value: { type: 'integer' } }),
        json({ value: { type: 'number' } }),
      ],
      ['Change `string` to `integer`', json({ value: text }), json({ value: { type: 'integer' } })],
      ['Allow `null`', json({ value: text }), json({ value: { type: ['string', 'null'] } })],
      [
        'Add an enum value',
        json({ value: { enum: ['a', 'b'] } }),
        json({ value: { enum: ['a', 'b', 'c'] } }),
      ],
      [
        'Remove an enum value',
        json({ value: { enum: ['a', 'b', 'c'] } }),
        json({ value: { enum: ['a', 'b'] } }),
      ],
      [
        'Raise `maxLength`',
        json({ value: { type: 'string', maxLength: 10 } }),
        json({ value: { type: 'string', maxLength: 20 } }),
      ],
      ['Add a `pattern`', json({ value: text }), json({ value: { type: 'string', pattern: '^[a-z]+$' } })],
      ['Rename a field', json({ order_id: text }, ['order_id']), json({ orderId: text }, ['orderId'])],
      ['Close the object', json({ id: text }), json({ id: text }, [], { additionalProperties: false })],
      [
        'Change a rule under `not`',
        json({ value: { type: 'string', not: { const: 'a' } } }),
        json({ value: { type: 'string', not: { const: 'b' } } }),
      ],
    ],
  },
  {
    title: 'JSON Schema with closed objects',
    format: 'json-schema',
    notes: 'The same changes, with `"additionalProperties": false` in both versions.',
    cases: jsonCases({ additionalProperties: false }),
  },
  {
    title: 'Avro',
    format: 'avro',
    notes:
      'Avro readers resolve their schema against the one of the writer. Defaults fill in what is missing.',
    cases: [
      ['Add a field with a default', avro([id]), avro([id, field('string', { default: '' })])],
      ['Add a field without a default', avro([id]), avro([id, field('string')])],
      ['Remove a field with a default', avro([id, field('string', { default: '' })]), avro([id])],
      ['Remove a field without a default', avro([id, field('string')]), avro([id])],
      ['Promote `int` to `long`', avro([field('int')]), avro([field('long')])],
      ['Promote `long` to `double`', avro([field('long')]), avro([field('double')])],
      ['Change `string` to `int`', avro([field('string')]), avro([field('int')])],
      ['Make a field nullable', avro([field('string')]), avro([field(['null', 'string'])])],
      [
        'Rename a field, with an alias',
        avro([{ name: 'order_id', type: 'string' }]),
        avro([{ name: 'orderId', aliases: ['order_id'], type: 'string' }]),
      ],
      [
        'Rename a field, without an alias',
        avro([{ name: 'order_id', type: 'string' }]),
        avro([{ name: 'orderId', type: 'string' }]),
      ],
      [
        'Add an enum symbol',
        avro([field(symbols(['OPEN', 'PAID']))]),
        avro([field(symbols(['OPEN', 'PAID', 'SENT']))]),
      ],
      [
        'Add an enum symbol, with an enum default in both versions',
        avro([field(symbols(['OPEN', 'PAID'], { default: 'OPEN' }))]),
        avro([field(symbols(['OPEN', 'PAID', 'SENT'], { default: 'OPEN' }))]),
      ],
    ],
  },
  {
    title: 'Protobuf',
    format: 'protobuf',
    notes:
      'Judged by the binary format, where the number identifies a field and its name does not matter. ' +
      'JSON made from Protobuf messages uses the names, so renaming a field breaks that.',
    cases: [
      ['Add a field', proto(''), proto('  string note = 2;')],
      ['Remove a field and reserve its number', proto('  string note = 2;'), proto('  reserved 2;')],
      ['Remove a field without reserving its number', proto('  string note = 2;'), proto('')],
      ['Rename a field', proto('  string note = 2;'), proto('  string remark = 2;')],
      ['Change the number of a field', proto('  string note = 2;'), proto('  string note = 3;')],
      ['Reuse a number for another type', proto('  string note = 2;'), proto('  int32 count = 2;')],
      ['Widen `int32` to `int64`', proto('  int32 count = 2;'), proto('  int64 count = 2;')],
      ['Change `int32` to `sint32`', proto('  int32 count = 2;'), proto('  sint32 count = 2;')],
      ['Change `string` to `bytes`', proto('  string note = 2;'), proto('  bytes note = 2;')],
      ['Make a field repeated', proto('  string note = 2;'), proto('  repeated string note = 2;')],
      ['Add an enum value', proto(status(['NEW', 'PAID'])), proto(status(['NEW', 'PAID', 'SENT']))],
    ],
  },
];
