import { matchesName } from '@eventschema/core';
import type { SchemaRef } from '@eventschema/validation';
import {
  CachingResolver,
  EventValidator,
  type ResolvedSchema,
  readNdjson,
  type SchemaResolver,
  validateMetadata,
} from '@eventschema/validation';
import { describe, expect, it, vi } from 'vitest';

const version = (n: number, source: unknown, extra: Partial<ResolvedSchema> = {}): ResolvedSchema => ({
  id: 'sch_1',
  namespace: 'default',
  event: 'order.created',
  version: n,
  format: 'json-schema',
  source: typeof source === 'string' ? source : JSON.stringify(source),
  formatOptions: {},
  fingerprint: `f${n}`,
  state: 'published',
  deprecation: null,
  ...extra,
});
const V1 = {
  type: 'object',
  properties: { id: { type: 'string' }, when: { type: 'string', format: 'date-time' } },
  required: ['id'],
};
const V2 = {
  type: 'object',
  properties: { id: { type: 'string' }, total: { type: 'number' } },
  required: ['id', 'total'],
};
const V3 = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] };

function memory(schemas: ResolvedSchema[]): SchemaResolver {
  return {
    async resolve(ref: SchemaRef) {
      const matching = schemas.filter((s) => (ref.id ? s.id === ref.id : s.event === ref.event));
      if (ref.version === undefined || ref.version === 'latest') return matching.at(-1) ?? null;
      return matching.find((s) => s.version === ref.version) ?? null;
    },
  };
}
const deprecation = {
  message: 'Amounts moved to total.',
  migrationPlan: null,
  replacementVersion: 2,
  sunsetAt: null,
  deprecatedAt: '2026-01-01T00:00:00Z',
  deprecatedBy: 'x',
};
const resolver = memory([
  version(1, V1, { state: 'deprecated', deprecation }),
  version(2, V2),
  version(3, V3),
  version(1, 'x', { id: 'sch_2', event: 'legacy.event', format: 'thrift' }),
]);
const event = 'order.created';

describe('outcomes', () => {
  const validator = new EventValidator({ resolver });

  it('separates payload problems from schema problems', async () => {
    const outcome = async (...args: Parameters<typeof validator.validate>) =>
      (await validator.validate(...args)).outcome;
    expect(await outcome({ event, version: 2 }, { id: 'a', total: 1 })).toBe('valid');
    expect(await outcome({ event, version: 2 }, { id: 'a' })).toBe('invalid_payload');
    expect(await outcome({ event, version: 9 }, {})).toBe('unknown_schema');
    expect(await outcome({ event: 'nope' }, {})).toBe('unknown_schema');
    expect(await outcome({ event: 'legacy.event' }, {})).toBe('unsupported_format');
    expect(await outcome({ event, version: 1 }, { id: 'a' }, { onDeprecated: 'reject' })).toBe(
      'deprecated_schema',
    );
    expect(await outcome({ event, version: 3 }, { id: 1 }, { readerVersion: 2 })).toBe(
      'compatibility_violation',
    );
  });

  it('warns about deprecated versions and points to the replacement', async () => {
    const result = await validator.validate({ event, version: 1 }, { id: 'a' });
    expect(result).toMatchObject({
      valid: true,
      schema: { deprecated: true },
      warnings: [{ code: 'deprecated_schema' }],
    });
    expect(result.warnings[0]!.message).toContain('Use version 2');
    expect(
      (await validator.validate({ event, version: 1 }, { id: 'a' }, { onDeprecated: 'allow' })).warnings,
    ).toEqual([]);
  });

  it('lets a consumer read a newer version when that is possible', async () => {
    const readable = await validator.validate(
      { event, version: 2 },
      { id: 'a', total: 1 },
      { readerVersion: 1 },
    );
    expect(readable.outcome).toBe('valid');
    const unreadable = await validator.validate({ event, version: 1 }, { id: 'a' }, { readerVersion: 2 });
    expect(unreadable).toMatchObject({ outcome: 'compatibility_violation', errors: [{ path: 'total' }] });
    await expect(validator.validate({ event, version: 1 }, {}, { readerVersion: 42 })).rejects.toThrow(
      /does not exist/,
    );
  });
});

describe('strictness', () => {
  const validator = new EventValidator({ resolver, onDeprecated: 'allow' });
  const ref = { event, version: 1 };
  it.each([
    ['lenient', { id: 'a', when: 'today' }, []],
    ['standard', { id: 'a', when: 'today', x: 1 }, ['when']],
    ['strict', { id: 'a', when: 'today', x: 1 }, ['when', 'x']],
  ] as const)('%s', async (strictness, payload, paths) => {
    const { errors } = await validator.validate(ref, payload, { strictness });
    expect(errors.map((e) => e.path)).toEqual(paths);
  });

  it('limits and counts issues', async () => {
    const limited = await validator.validate(ref, { id: 1, when: 'x' }, { maxIssues: 1 });
    expect([limited.errors.length, limited.omittedIssues]).toEqual([1, 1]);
    expect((await validator.validate(ref, { id: 1, when: 'x' }, { failFast: true })).errors).toHaveLength(1);
  });
});

describe('custom rules', () => {
  const validator = new EventValidator({
    resolver,
    rules: [
      {
        id: 'positive-total',
        events: ['order.*'],
        message: 'must be positive',
        path: 'total',
        expression: { path: 'total', op: 'gt', value: 0 },
      },
      {
        id: 'id-prefix',
        severity: 'warning',
        validate: (p) =>
          (p as { id: string }).id.startsWith('o') ? [] : [{ path: 'id', message: 'should start with o' }],
      },
      {
        id: 'other',
        events: ['payment.*'],
        message: 'never applies here',
        expression: { path: 'x', op: 'exists' },
      },
    ],
  });
  it('run after the schema and keep their own codes', async () => {
    const result = await validator.validate({ event, version: 2 }, { id: 'a', total: -1 });
    expect(result.errors).toMatchObject([{ code: 'rule:positive-total', path: 'total' }]);
    expect(result.warnings).toMatchObject([{ code: 'rule:id-prefix' }]);
  });
});

describe('bytes, batches and streams', () => {
  const validator = new EventValidator({ resolver, onDeprecated: 'allow' });
  const encode = (text: string) => new TextEncoder().encode(text);

  it('decodes bytes and reports undecodable ones', async () => {
    expect(
      (await validator.validateBytes({ event, version: 2 }, encode('{"id":"a","total":1}'))).result.valid,
    ).toBe(true);
    const broken = await validator.validateBytes({ event, version: 2 }, encode('{"id":'));
    expect(broken.result).toMatchObject({ outcome: 'invalid_payload', errors: [{ code: 'decode' }] });
    expect((await validator.validateBytes({ event: 'nope' }, encode('{}'))).result.outcome).toBe(
      'unknown_schema',
    );
  });

  it('summarises a batch', async () => {
    const schema = { event, version: 2 };
    const { results, summary } = await validator.validateBatch([
      { schema, payload: { id: 'a', total: 1 } },
      { schema, payload: {} },
      { schema: { event: 'nope' }, payload: {} },
    ]);
    expect(results.map((r) => r.outcome)).toEqual(['valid', 'invalid_payload', 'unknown_schema']);
    expect(summary).toEqual({
      total: 3,
      valid: 1,
      invalid: 2,
      outcomes: { valid: 1, invalid_payload: 1, unknown_schema: 1 },
    });
  });

  it('pulls from a stream only as fast as results are consumed', async () => {
    let produced = 0;
    async function* source() {
      for (;;) {
        produced++;
        yield { schema: { event, version: 2 }, payload: { id: 'a', total: produced } };
      }
    }
    let consumed = 0;
    for await (const { result } of validator.validateStream(source())) {
      expect(result.valid).toBe(true);
      if (++consumed === 10) break;
    }
    expect(produced).toBe(10);
  });

  it('survives payloads nested deeply enough to exhaust the stack', async () => {
    const recursive = memory([version(1, { type: 'object', properties: { n: { $ref: '#' } } })]);
    let payload: unknown = {};
    for (let i = 0; i < 100_000; i++) payload = { n: payload };
    const result = await new EventValidator({ resolver: recursive }).validate({ event }, payload);
    expect(result).toMatchObject({ outcome: 'invalid_payload', errors: [{ code: 'max_depth' }] });
  });
});

describe('NDJSON', () => {
  const read = async (chunks: string[], max?: number) => {
    const out = [];
    for await (const line of readNdjson(
      (async function* () {
        yield* chunks.map((c) => new TextEncoder().encode(c));
      })(),
      max,
    ))
      out.push(line);
    return out;
  };
  it('handles chunk boundaries, blank lines and broken lines', async () => {
    expect(await read(['{"a"', ':1}\n\n{"b":', '2}\nnope\n', '3'])).toMatchObject([
      { line: 1, value: { a: 1 } },
      { line: 3, value: { b: 2 } },
      { line: 4, error: expect.any(String) },
      { line: 5, value: 3 },
    ]);
  });
  it('skips lines that are too long and continues after them', async () => {
    expect(await read(['"aaaaaaaaaaaaaaaaaaaa', 'aaaaaaaaaaaaaaa"\n1\n'], 10)).toMatchObject([
      { line: 1, error: expect.stringContaining('longer') },
      { line: 2, value: 1 },
    ]);
  });
});

describe('statistics', () => {
  it('counts outcomes and the fields that fail, without values', async () => {
    const validator = new EventValidator({ resolver, onDeprecated: 'allow' });
    await validator.validate({ event, version: 2 }, { id: 'secret', total: 'secret' });
    await validator.validate({ event, version: 2 }, { id: 'a', total: 'x' });
    await validator.validate({ event, version: 2 }, { id: 'a', total: 1 });
    const snapshot = validator.statistics.drain();
    expect(snapshot).toMatchObject({
      total: 3,
      outcomes: { valid: 1, invalid_payload: 2 },
      topFailures: [{ path: 'total', code: 'type', count: 2 }],
    });
    expect(JSON.stringify(snapshot)).not.toContain('secret');
    expect(snapshot.latencyMs.p99).toBeGreaterThan(0);
    expect(validator.statistics.snapshot().total).toBe(0);
  });
});

describe('caching resolver', () => {
  it('shares lookups, expires entries and tolerates an unreachable registry', async () => {
    let now = 0;
    const inner = { resolve: vi.fn(resolver.resolve) };
    const cached = new CachingResolver(inner, { ttlMs: 100, staleMs: 1000, now: () => now });
    await Promise.all([cached.resolve({ event }), cached.resolve({ event }), cached.resolve({ event })]);
    expect(inner.resolve).toHaveBeenCalledTimes(1);
    now = 101;
    await cached.resolve({ event });
    expect(inner.resolve).toHaveBeenCalledTimes(2);
    inner.resolve.mockRejectedValue(new Error('offline'));
    now = 500;
    expect((await cached.resolve({ event }))?.version).toBe(3);
    now = 5000;
    await expect(cached.resolve({ event })).rejects.toThrow('offline');
  });
});

describe('metadata', () => {
  it('is validated on its own terms', () => {
    const issues = validateMetadata(
      { id: '1', time: 'yesterday', traceId: 'xyz', attributes: {} },
      { required: ['id', 'source'], requiredAttributes: ['tenant'] },
    );
    expect(issues.map((i) => `${i.path}:${i.code}`)).toEqual([
      '@metadata.source:required',
      '@metadata.attributes.tenant:required',
      '@metadata.time:format',
      '@metadata.traceId:format',
    ]);
    expect(validateMetadata({ attributes: {} }, {})).toEqual([]);
  });
});

describe('name patterns', () => {
  it.each([
    [['order.*'], 'order.created', true],
    [['*.created'], 'order.created', true],
    [['order.*'], 'orders', false],
    [['a*b*c'], 'aXbYc', true],
    [['a*a'], 'a', false],
    [['order'], 'order.created', false],
    [[], 'x', true],
    [undefined, 'x', true],
  ])('%j on %s is %s', (patterns, name, expected) => {
    expect(matchesName(patterns, name)).toBe(expected);
  });
});
