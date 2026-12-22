import { EventSchemaError, listFields, resolveNode, type SchemaNode } from '@eventschema/core';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';

const formats = createFormatRegistry();
const parse = (schema: unknown) => formats.parse('json-schema', JSON.stringify(schema));
const root = (schema: unknown): SchemaNode => {
  const parsed = parse(schema).schema;
  return resolveNode(parsed, parsed.root);
};
const errorsOf = (schema: unknown, payload: unknown) =>
  formats
    .compile(parse(schema))
    .validate(payload)
    .map((i) => `${i.path}:${i.code}`);

describe('JSON Schema conversion', () => {
  it('normalises every spelling of nullability', () => {
    for (const schema of [
      { type: ['string', 'null'] },
      { anyOf: [{ type: 'string' }, { type: 'null' }] },
      { oneOf: [{ type: 'null' }, { type: 'string' }] },
    ]) {
      expect(root(schema)).toMatchObject({ kind: 'string', nullable: true });
    }
    expect(root({ enum: ['a', null] })).toMatchObject({
      kind: 'enum',
      nullable: true,
      values: [{ value: 'a' }],
    });
  });

  it('resolves pointers, anchors, embedded ids and recursion', () => {
    const { schema } = parse({
      $id: 'https://acme.test/order',
      type: 'object',
      properties: {
        a: { $ref: '#/$defs/Address' },
        b: { $ref: '#addr' },
        c: { $ref: 'money' },
        parent: { $ref: '#' },
      },
      $defs: {
        Address: { $anchor: 'addr', type: 'object', properties: { city: { type: 'string' } } },
        Money: {
          $id: 'https://acme.test/money',
          type: 'object',
          properties: { m: { $ref: '#/$defs/Amount' } },
          $defs: { Amount: { type: 'number' } },
        },
      },
    });
    expect(listFields(schema).map((f) => f.path)).toEqual([
      'a',
      'a.city',
      'b',
      'b.city',
      'c',
      'c.m',
      'parent',
      'parent.a',
      'parent.a.city',
      'parent.b',
      'parent.b.city',
      'parent.c',
      'parent.c.m',
      'parent.parent',
    ]);
  });

  it('flattens allOf when the intersection is exact', () => {
    const node = root({
      allOf: [
        { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'] },
        { properties: { id: { maxLength: 5 }, qty: { type: 'integer' } } },
      ],
    });
    expect(node).toMatchObject({
      kind: 'object',
      fields: [
        {
          name: 'id',
          required: true,
          schema: { kind: 'string', constraints: { minLength: 1, maxLength: 5 } },
        },
        { name: 'qty', required: false, schema: { kind: 'integer' } },
      ],
    });
    expect(node.opaque).toBeUndefined();
  });

  it('keeps what it cannot interpret as opaque, together with reachable definitions', () => {
    const node = root({
      type: 'object',
      properties: { kind: { type: 'string' } },
      if: { properties: { kind: { const: 'card' } } },
      then: { $ref: '#/$defs/Card' },
      not: { required: ['legacy'] },
      $defs: { Card: { required: ['number'] } },
    });
    expect(Object.keys(node.opaque ?? {}).sort()).toEqual(['if', 'not']);
    expect(node.opaque?.if).toMatchObject({ $reachable: { Card: { required: ['number'] } } });
  });

  it('finds the discriminator of a tagged union', () => {
    const variant = (type: string) => ({
      type: 'object',
      properties: { type: { const: type } },
      required: ['type'],
    });
    expect(root({ oneOf: [variant('card'), variant('cash')] })).toMatchObject({
      kind: 'union',
      discriminator: 'type',
    });
  });

  it('reads documented constants as an enum', () => {
    const node = root({ oneOf: [{ const: 'a', description: 'first' }, { const: 'b' }] });
    expect(node).toMatchObject({
      kind: 'enum',
      values: [{ value: 'a', description: 'first' }, { value: 'b' }],
    });
  });

  it('treats unevaluatedProperties: false on a flattened object as a closed content model', () => {
    const node = root({
      type: 'object',
      allOf: [{ $ref: '#/$defs/Base' }],
      properties: { b: { type: 'string' } },
      unevaluatedProperties: false,
      $defs: { Base: { type: 'object', properties: { a: { type: 'string' } } } },
    });
    expect(node).toMatchObject({ kind: 'object', additional: false });
    expect(node.opaque).toBeUndefined();
  });

  it('gives equal fingerprints to equal documents regardless of formatting', () => {
    const a = formats.parse('json-schema', '{"type":"object","properties":{"a":{"type":"string"}}}');
    const b = formats.parse('json-schema', 'properties:\n  a: { type: string }\ntype: object\n');
    expect(a.fingerprint).toBe(b.fingerprint);
  });
});

describe('malformed JSON Schema', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['empty source', '', /empty/],
    ['broken JSON', '{"type":', /not valid JSON/],
    ['unknown type', '{"type":"text"}', /Not a valid draft/],
    ['array root', '[1]', /object or a boolean/],
    ['unresolvable reference', '{"$ref":"#/$defs/Nope"}', /does not resolve/],
    ['remote reference', '{"$ref":"https://evil.test/x.json"}', /outside the document/],
    ['unsupported draft', '{"$schema":"http://json-schema.org/draft-04/schema#"}', /not supported/],
    ['invalid pattern', '{"type":"string","pattern":"("}', /Invalid regular expression/],
    ['self-reference', '{"$ref":"#"}', /without consuming any data/],
    [
      'mutual recursion',
      '{"$ref":"#/$defs/a","$defs":{"a":{"anyOf":[{"$ref":"#/$defs/b"}]},"b":{"$ref":"#/$defs/a"}}}',
      /without consuming/,
    ],
    ['excessive nesting', `${'{"not":'.repeat(200)}{}${'}'.repeat(200)}`, /nested deeper/],
  ];
  it.each(cases)('reports %s', (_label, source, message) => {
    try {
      formats.parse('json-schema', source);
      expect.unreachable();
    } catch (error) {
      expect(EventSchemaError.is(error, 'SCHEMA_PARSE_ERROR')).toBe(true);
      expect((error as Error).message).toMatch(message);
    }
  });

  it('limits the source size', () => {
    const small = createFormatRegistry({ maxSourceBytes: 10 });
    expect(() => small.parse('json-schema', '{"type":"object"}')).toThrow(/limit is 10/);
  });
});

describe('JSON Schema validation', () => {
  const order = {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      items: {
        type: 'array',
        items: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] },
      },
      state: { enum: ['open', 'closed'] },
    },
    required: ['id'],
    additionalProperties: false,
  };

  it('reports each problem at the field that causes it', () => {
    expect(errorsOf(order, { items: [{ sku: 1 }, {}], state: 'x', extra: 1 }).sort()).toEqual(
      [
        'extra:additionalProperties',
        'id:required',
        'items[0].sku:type',
        'items[1].sku:required',
        'state:enum',
      ].sort(),
    );
  });

  it('can treat formats as annotations and can stop early', () => {
    const parsed = parse(order);
    expect(formats.compile(parsed, { assertFormats: false }).validate({ id: 'nope' })).toEqual([]);
    expect(formats.compile(parsed, { failFast: true }).validate({ state: 'x', extra: 1 })).toHaveLength(1);
  });

  it('uses the supplied pattern engine and keeps patterns apart', () => {
    const used: string[] = [];
    const parsed = parse({
      type: 'object',
      properties: { a: { type: 'string', pattern: '^a+$' }, b: { type: 'string', pattern: '^b+$' } },
    });
    const validator = formats.compile(parsed, {
      regExp: (pattern) => {
        used.push(pattern);
        return new RegExp(pattern, 'u');
      },
    });
    expect(validator.validate({ a: 'aa', b: 'bb' })).toEqual([]);
    expect(validator.validate({ a: 'bb', b: 'aa' })).toHaveLength(2);
    expect(used).toEqual(expect.arrayContaining(['^a+$', '^b+$']));
  });

  it.each(['2019-09', '07', '06'])('supports draft %s', (draft) => {
    const uri = draft.startsWith('20')
      ? `https://json-schema.org/draft/${draft}/schema`
      : `http://json-schema.org/draft-${draft}/schema#`;
    const schema = { $schema: uri, type: 'array', items: [{ type: 'string' }], additionalItems: false };
    expect(errorsOf(schema, ['a'])).toEqual([]);
    expect(errorsOf(schema, [1])).toEqual(['[0]:type']);
  });

  it('keeps schemas with the same $id independent', () => {
    const a = formats.compile(parse({ $id: 'https://x.test/s', type: 'string' }));
    const b = formats.compile(parse({ $id: 'https://x.test/s', type: 'number' }));
    expect([a.validate('x').length, b.validate('x').length]).toEqual([0, 1]);
  });
});
