import {
  assertExpression,
  canonicalize,
  cloudEventsConvention,
  contentHash,
  createConvention,
  createId,
  deepEqual,
  EventSchemaError,
  type Expression,
  evaluate,
  parseEventRef,
} from '@eventschema/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

const shuffleKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(shuffleKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([k, v]) => [k, shuffleKeys(v)]),
  );
};

describe('canonical JSON', () => {
  it('does not depend on key order', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(canonicalize(shuffleKeys(value))).toBe(canonicalize(value));
        expect(contentHash(shuffleKeys(value))).toBe(contentHash(value));
      }),
    );
  });

  it('round-trips through JSON.parse', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const normalised = JSON.parse(JSON.stringify(value));
        expect(deepEqual(JSON.parse(canonicalize(value)), normalised)).toBe(true);
      }),
    );
  });

  it('keeps arrays ordered', () => {
    expect(contentHash([1, 2])).not.toBe(contentHash([2, 1]));
  });
});

describe('identifiers', () => {
  it('are unique and sort in creation order, even within a millisecond', () => {
    const ids = Array.from({ length: 5000 }, () => createId('sch', 1_700_000_000_000));
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('event references', () => {
  it('splits the namespace from the name', () => {
    expect(parseEventRef('order.created')).toEqual({ name: 'order.created' });
    expect(parseEventRef('commerce/order.created')).toEqual({ namespace: 'commerce', name: 'order.created' });
  });

  it.each(['', '1abc', 'order..created', 'order created', 'Commerce/order.created', '../etc/passwd'])(
    'rejects %j',
    (input) => {
      expect(() => parseEventRef(input)).toThrow(EventSchemaError);
    },
  );
});

describe('expressions', () => {
  const subject = { owner: 'team-a', tags: ['pii'], total: 10, lines: [{ qty: 1 }, { qty: 0 }], blank: ' ' };
  const cases: Array<[Expression, boolean]> = [
    [{ path: 'owner', op: 'exists' }, true],
    [{ path: 'missing', op: 'exists' }, false],
    [{ path: 'blank', op: 'notEmpty' }, false],
    [{ path: 'tags', op: 'contains', value: 'pii' }, true],
    [{ path: 'total', op: 'gte', value: 10 }, true],
    [{ path: 'total', op: 'gt', value: '10' }, false],
    [{ path: 'missing', op: 'neq', value: 1 }, true],
    [{ path: 'missing', op: 'lt', value: 1 }, false],
    [{ path: 'owner', op: 'matches', value: '^team-' }, true],
    [{ path: 'lines.0.qty', op: 'eq', value: 1 }, true],
    [{ path: 'lines.length', op: 'eq', value: 2 }, true],
    [{ path: 'total', op: 'type', value: 'number' }, true],
    [{ each: 'lines', satisfies: { path: 'qty', op: 'gt', value: 0 } }, false],
    [{ if: { path: 'tags', op: 'contains', value: 'pii' }, then: { path: 'owner', op: 'exists' } }, true],
    [{ not: { any: [{ path: 'total', op: 'eq', value: 1 }] } }, true],
    [{ path: '__proto__.polluted', op: 'exists' }, false],
  ];
  it.each(cases)('%j is %s', (expression, expected) => {
    expect(() => assertExpression(expression)).not.toThrow();
    expect(evaluate(expression, subject)).toBe(expected);
  });

  it.each([
    null,
    {},
    { path: 1, op: 'eq' },
    { path: 'a', op: 'exec' },
    { all: [] },
    { path: 'a', op: 'matches', value: '(' },
  ])('rejects malformed expression %j', (expression) => {
    expect(() => assertExpression(expression)).toThrow(EventSchemaError);
  });

  it('rejects expressions nested too deeply', () => {
    let expression: unknown = { path: 'a', op: 'exists' };
    for (let i = 0; i < 40; i++) expression = { not: expression };
    expect(() => assertExpression(expression)).toThrow(/nested deeper/);
  });
});

describe('metadata conventions', () => {
  it('reads CloudEvents and separates extension attributes', () => {
    const { metadata, payload } = cloudEventsConvention.extract({
      specversion: '1.0',
      id: '1',
      type: 'order.created',
      source: '/orders',
      traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      tenantid: 'acme',
      data: { a: 1 },
    });
    expect(metadata).toMatchObject({
      id: '1',
      type: 'order.created',
      traceId: '0af7651916cd43dd8448eb211c80319c',
    });
    expect(metadata.attributes).toEqual({ tenantid: 'acme' });
    expect(payload).toEqual({ a: 1 });
  });

  it('supports custom envelopes', () => {
    const convention = createConvention({
      name: 'acme',
      fields: { id: 'header.eventId', type: 'header.name' },
      payload: 'body',
      attributes: 'header.extra',
    });
    const event = { header: { eventId: 7, name: 'x', extra: { region: 'eu' } }, body: { ok: true } };
    expect(convention.extract(event)).toEqual({
      metadata: { id: '7', type: 'x', attributes: { region: 'eu' } },
      payload: { ok: true },
    });
  });
});
