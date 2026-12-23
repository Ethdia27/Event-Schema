import { BEHAVIOUR_CAVEAT, CompatibilityEngine, similarity } from '@eventschema/compatibility';
import type { UniversalSchema } from '@eventschema/core';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';

const formats = createFormatRegistry();
const engine = new CompatibilityEngine();
const object = (properties: Record<string, unknown>, required: string[] = [], extra = {}): UniversalSchema =>
  formats.parse('json-schema', JSON.stringify({ type: 'object', properties, required, ...extra })).schema;
const str = { type: 'string' };
const int = { type: 'integer' };

describe('policies', () => {
  const v1 = object({ a: str });
  const v2 = object({ a: str, b: int });
  const v3 = object({ a: str });
  const history = [
    { version: 1, schema: v1 },
    { version: 2, schema: object({ a: str, b: str }) },
    { version: 3, schema: v3 },
  ];

  it('checks only the latest version unless the policy is transitive', () => {
    const latest = engine.check({ policy: 'BACKWARD', candidate: v2, history });
    expect(latest).toMatchObject({ status: 'compatible', compatible: true });
    expect(latest.checks.map((c) => c.against)).toEqual([3]);

    const transitive = engine.check({ policy: 'BACKWARD_TRANSITIVE', candidate: v2, history });
    expect(transitive).toMatchObject({ status: 'incompatible', compatible: false });
    expect(transitive.checks.map((c) => [c.against, c.satisfiesPolicy])).toEqual([
      [3, true],
      [2, false],
      [1, true],
    ]);
    expect(transitive.violations).toMatchObject([
      { against: 2, direction: 'backward', path: 'b', category: 'type_changed' },
    ]);
    expect(transitive.summary).toContain('version 2');
  });

  it.each([
    ['BACKWARD', false],
    ['FORWARD', true],
    ['FULL', false],
    ['NONE', true],
  ] as const)('%s decides on the right direction for a new required field', (policy, compatible) => {
    const report = engine.check({
      policy,
      candidate: object({ a: str, b: int }, ['b']),
      history: [{ version: 1, schema: v1 }],
    });
    expect(report.compatible).toBe(compatible);
    expect(report.changes).toHaveLength(1);
  });

  it('never treats an undecidable change as compatible', () => {
    const before = object({ a: { type: 'string', pattern: '^a' } });
    const after = object({ a: { type: 'string', pattern: '^b' } });
    const report = engine.check({
      policy: 'BACKWARD',
      candidate: after,
      history: [{ version: 1, schema: before }],
    });
    expect(report).toMatchObject({ status: 'review_required', compatible: false });
  });

  it('accepts the first version and always states what the verdict does not cover', () => {
    const report = engine.check({ policy: 'FULL_TRANSITIVE', candidate: v1, history: [] });
    expect(report).toMatchObject({ status: 'compatible', checks: [], caveat: BEHAVIOUR_CAVEAT });
    expect(JSON.stringify(report)).not.toMatch(/\bsafe\b/);
  });

  it('rejects a change of format', () => {
    const avro = formats.parse('avro', '{"type":"record","name":"A","fields":[]}').schema;
    expect(engine.compare(v1, avro)).toMatchObject({ backward: 'incompatible', forward: 'incompatible' });
  });
});

describe('open content models', () => {
  it('reports the risk of new optional fields in strict mode only', () => {
    const [before, after] = [object({}), object({ a: str })];
    expect(engine.compare(before, after).backward).toBe('compatible');
    expect(engine.compare(before, after).changes[0]?.backward.reason).toContain('undeclared');
    expect(new CompatibilityEngine({ openContentModel: 'strict' }).compare(before, after).backward).toBe(
      'incompatible',
    );
  });
});

describe('determinism', () => {
  it('gives identical reports for identical input, whatever the property order', () => {
    const before = object({ a: str, b: int, c: { type: 'object', properties: { x: str, y: int } } });
    const one = object({ c: { type: 'object', properties: { y: str, x: int } }, d: str, a: int });
    const two = object({ a: int, d: str, c: { type: 'object', properties: { x: int, y: str } } });
    const first = engine.compare(before, one);
    expect(JSON.stringify(engine.compare(before, one))).toBe(JSON.stringify(first));
    expect(JSON.stringify(new CompatibilityEngine().compare(before, two))).toBe(JSON.stringify(first));
  });
});

describe('severity', () => {
  it('ranks by the directions that break', () => {
    const before = object({ both: str, one: str, info: str });
    const after = object({ both: int, one: str, info: str, extra: str }, ['one']);
    expect(engine.compare(before, after).changes.map((c) => [c.path, c.severity])).toEqual([
      ['both', 'critical'],
      ['one', 'high'],
      ['extra', 'info'],
    ]);
  });
});

describe('rename inference', () => {
  it('compares names by words and by characters', () => {
    expect(similarity('customer_id', 'customerId')).toBe(1);
    expect(similarity('orderTotal', 'total_order')).toBe(1);
    expect(similarity('email', 'quantity')).toBeLessThan(0.5);
  });

  it('marks inferred renames and does not pair unrelated or differently typed fields', () => {
    const renamed = engine.compare(object({ user_email: str }), object({ userEmail: str })).changes;
    expect(renamed).toMatchObject([{ category: 'field_renamed', confidence: 'inferred' }]);
    const unrelated = engine.compare(object({ email: str }), object({ quantity: str })).changes;
    expect(unrelated.map((c) => c.category).sort()).toEqual(['field_added', 'field_removed']);
    const retyped = engine.compare(object({ user_email: str }), object({ userEmail: int })).changes;
    expect(retyped.map((c) => c.category).sort()).toEqual(['field_added', 'field_removed']);
  });
});

describe('message parts', () => {
  const doc = (headers: string, contentType = 'application/json') =>
    formats.parse(
      'asyncapi',
      `asyncapi: 3.0.0\ncomponents: { messages: { M: { contentType: ${contentType}, ${headers} payload: { type: object } } } }\n`,
    ).schema;

  it('compares headers and content types', () => {
    const required = 'headers: { type: object, properties: { t: { type: string } }, required: [t] },';
    const optional = 'headers: { type: object, properties: { t: { type: string } } },';
    expect(engine.compare(doc(optional), doc(required))).toMatchObject({
      backward: 'incompatible',
      forward: 'compatible',
      changes: [{ path: '@headers.t', category: 'requirement_changed' }],
    });
    expect(engine.compare(doc(''), doc(required)).backward).toBe('unknown');
    expect(engine.compare(doc(''), doc('', 'application/xml')).backward).toBe('unknown');
  });
});

describe('scale', () => {
  it('handles definitions that would expand to millions of paths', () => {
    const chain = (leaf: string) => {
      const $defs: Record<string, unknown> = { L0: { type: 'object', properties: { v: { type: leaf } } } };
      for (let i = 1; i <= 40; i++) {
        $defs[`L${i}`] = {
          type: 'object',
          properties: { l: { $ref: `#/$defs/L${i - 1}` }, r: { $ref: `#/$defs/L${i - 1}` } },
        };
      }
      return formats.parse('json-schema', JSON.stringify({ $ref: '#/$defs/L40', $defs })).schema;
    };
    const started = performance.now();
    const { changes } = engine.compare(chain('string'), chain('integer'));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.affectedFields.length).toBeLessThanOrEqual(50);
    expect(changes[0]!.affectedFieldsOmitted).toBeGreaterThan(0);
  });

  it('counts the uses of a definition instead of repeating its changes', () => {
    const uses = 2000;
    const schema = (type: string) => {
      const big = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`f${i}`, { type }]));
      const properties = Array.from({ length: uses }, (_, i) => [`p${i}`, { $ref: '#/$defs/big' }]);
      return object(Object.fromEntries(properties), [], {
        $defs: { big: { type: 'object', properties: big } },
      });
    };
    const [before, after] = [schema('string'), schema('integer')];
    const started = performance.now();
    const { changes } = engine.compare(before, after);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(changes).toHaveLength(500);
    for (const change of changes) {
      expect(change.affectedFields).toHaveLength(50);
      expect(change.affectedFieldsOmitted).toBe(uses - 50);
    }
  });

  it('refuses a comparison that takes too much work, rather than guessing', () => {
    const variants = (prefix: string) =>
      object({
        body: {
          oneOf: Array.from({ length: 40 }, (_, i) => ({
            type: 'object',
            properties: { [`${prefix}${i}`]: str },
          })),
        },
      });
    const small = new CompatibilityEngine({ maxSteps: 5000 });
    expect(() => small.compare(variants('a'), variants('b'))).toThrow('too large to be compared');
    expect(engine.compare(variants('a'), variants('b')).changes.length).toBeGreaterThan(0);
    // The limit covers all versions of a check together.
    const wide = () => object(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`f${i}`, str])));
    const history = [1, 2, 3, 4, 5, 6, 7].map((version) => ({ version, schema: wide() }));
    const check = (policy: 'BACKWARD' | 'BACKWARD_TRANSITIVE') =>
      small.check({ policy, candidate: wide(), history });
    expect(check('BACKWARD').compatible).toBe(true);
    expect(() => check('BACKWARD_TRANSITIVE')).toThrow('too large to be compared');
  });
});
