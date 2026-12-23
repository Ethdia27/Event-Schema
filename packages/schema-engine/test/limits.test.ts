import { createFormatRegistry } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';

const formats = createFormatRegistry();
const list = <T>(length: number, item: (index: number) => T): T[] =>
  Array.from({ length }, (_, i) => item(i));
const named = <T>(length: number, prefix: string, item: (index: number) => T): Record<string, T> =>
  Object.fromEntries(list(length, (i) => [`${prefix}${i}`, item(i)]));
const string = { type: 'string' };
const json = (schema: object) => () => formats.compile(formats.parse('json-schema', JSON.stringify(schema)));
const avro = (schema: object) => () => formats.compile(formats.parse('avro', JSON.stringify(schema)));
const proto = (body: string) => () =>
  formats.parse('protobuf', `syntax = "proto3";\n${body}`, { messageType: 'M' });
const fields = (count: number) => list(count, (i) => `int32 f${i} = ${i + 1};`).join('\n');
const big = { type: 'object', properties: named(600, 'f', () => string) };

/** One schema must not be able to occupy a server that many people share. */
const withinSeconds = <T>(work: () => T): T => {
  const started = performance.now();
  try {
    return work();
  } finally {
    // These took minutes, or all the memory there is, before there were limits.
    expect(performance.now() - started).toBeLessThan(8000);
  }
};

describe('schemas that are small to send and expensive to process', () => {
  it.each([
    ['a long Protobuf message', proto(`message M {${fields(2600)}}`), '2600 fields; at most 2500'],
    ['a long message before an error', proto(`message M {${fields(2600)} "`), '2600 fields; at most 2500'],
    [
      'long messages that hide in oneofs',
      proto(`message M {${list(3, (n) => `oneof o${n} {${fields(1000)}}`).join('')}}`),
      '3000 fields; at most 2500',
    ],
    [
      'several long messages',
      proto(list(9, (i) => `message ${i ? `N${i}` : 'M'} {${fields(1000)}}`).join('\n')),
      'too many long lists of fields',
    ],
    ['many parts', json({ allOf: list(501, () => string) }), '501 options or parts; at most 500'],
    [
      'many options in many places',
      json({ properties: named(30, 'p', () => ({ anyOf: list(100, (i) => ({ const: i })) })) }),
      'too many long lists of options or parts',
    ],
    [
      'many patterns',
      json({ patternProperties: Object.fromEntries(list(2501, (i) => [`^${i}`, string])) }),
      '2501 different references and patterns; at most 2500',
    ],
    [
      'a large definition repeated by allOf',
      json({
        properties: named(1000, 'p', () => ({
          allOf: [{ $ref: '#/$defs/big' }, { properties: { z: string } }],
        })),
        $defs: { big },
      }),
      'repeats large definitions in too many places',
    ],
    [
      'a large definition repeated by a rule that is not interpreted',
      json({ properties: named(1000, 'p', () => ({ not: { $ref: '#/$defs/big' } })), $defs: { big } }),
      'repeats large definitions in too many places',
    ],
    [
      'a long chain of references',
      json({
        $ref: '#/$defs/d0',
        $defs: named(2400, 'd', (i) => (i === 2399 ? string : { $ref: `#/$defs/d${i + 1}` })),
      }),
      'refers in long chains',
    ],
    [
      'a long Avro union',
      avro(list(501, (i) => ({ type: 'record', name: `R${i}`, fields: [] }))),
      '501 options; at most 500',
    ],
  ] satisfies Array<[string, () => unknown, string]>)('refuses %s', (_, parse, message) => {
    expect(() => withinSeconds<unknown>(parse)).toThrow(message);
  });

  it('accepts large schemas of ordinary shape', () => {
    const references = withinSeconds(
      json({ type: 'object', properties: named(5000, 'p', () => ({ $ref: '#/$defs/big' })), $defs: { big } }),
    );
    expect(references.validate({ p7: { f1: 'a' } })).toEqual([]);
    expect(references.validate({ p7: { f1: 1 } })).toMatchObject([{ path: 'p7.f1' }]);
    const parts = withinSeconds(
      json({ allOf: list(200, (i) => ({ type: 'object', properties: named(20, `x${i}_`, () => string) })) }),
    );
    expect(parts.validate({ x7_3: 1 })).toHaveLength(1);
    withinSeconds(json({ type: 'object', properties: named(10_000, 'f', () => string) }));
    const file = `message M { N0 a = 1; }\n${list(300, (i) => `message N${i} {${fields(100)}}`).join('\n')}`;
    expect(withinSeconds(proto(file)).schema.name).toBe('M');
  });

  it('uses other limits when told to', () => {
    const strict = createFormatRegistry({ maxMessageFields: 2 });
    const source = `syntax = "proto3"; message M { ${fields(3)} enum E { A = 0; B = 1; C = 2; D = 3; } }`;
    expect(() => strict.parse('protobuf', source)).toThrow('3 fields; at most 2');
    expect(createFormatRegistry({ maxMessageFields: 3 }).parse('protobuf', source).schema.name).toBe('M');
  });
});
