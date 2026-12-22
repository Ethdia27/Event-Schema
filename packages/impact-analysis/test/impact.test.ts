import type { Dependency, UniversalSchema } from '@eventschema/core';
import { ImpactAnalyzer, type ImpactInput } from '@eventschema/impact-analysis';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';
import { dependency } from '../../../tests/support/dependencies.js';

const formats = createFormatRegistry();
const schema = (properties: Record<string, unknown>, required: string[] = [], extra = {}): UniversalSchema =>
  formats.parse('json-schema', JSON.stringify({ type: 'object', properties, required, ...extra })).schema;
const str = { type: 'string' };
const V1 = schema({ id: str, state: { enum: ['open'] } }, ['id']);
const V2 = schema({ id: str, state: { enum: ['open', 'closed'] } }, ['id']);
const V3 = schema({ id: str, state: { enum: ['open', 'closed'] }, note: str }, ['id']);
const EVENT = 'order.created';

const analyze = (proposed: UniversalSchema, dependencies: Dependency[], extra: Partial<ImpactInput> = {}) =>
  new ImpactAnalyzer().analyze({
    event: { namespace: 'default', name: EVENT },
    proposed: { version: 4, schema: proposed },
    versions: [
      { version: 1, schema: V1, state: 'deprecated' },
      { version: 2, schema: V2, state: 'published' },
      { version: 3, schema: V3, state: 'published' },
    ],
    policy: 'BACKWARD',
    dependencies,
    ...extra,
  });
const consumer = (name: string, versions: number[], extra = {}) =>
  dependency(name, 'consumer', EVENT, versions, extra);
const producer = (name: string, versions: number[], extra = {}) =>
  dependency(name, 'producer', EVENT, versions, extra);
const statuses = (list: Array<{ service: { name: string }; status: string }>) =>
  Object.fromEntries(list.map((s) => [s.service.name, s.status]));

describe('impact on known services', () => {
  it('judges each consumer by the version it uses, not by the latest one', () => {
    const report = analyze(V3, [consumer('old', [1]), consumer('new', [3]), consumer('mixed', [1, 3])]);
    expect(statuses(report.consumers)).toEqual({
      old: 'breaks',
      mixed: 'breaks',
      new: 'structurally_compatible',
    });
    expect(report).toMatchObject({
      status: 'breaking',
      severity: 'critical',
      affected: { consumers: 2, services: ['mixed', 'old'] },
    });
    expect(report.compatibility.compatible).toBe(true);
    expect(report.incompatibleFields).toMatchObject([
      { path: 'state', category: 'enum_value_added', services: ['mixed', 'old'] },
    ]);
    expect(report.summary).toBe('Version 4 breaks 2 of 3 known consumers.');
  });

  it('compares a stored version with the versions before it, not with itself', () => {
    const stored = (version: number, schema: UniversalSchema) =>
      analyze(schema, [consumer('old', [1]), consumer('new', [3])], { proposed: { version, schema } });
    expect(stored(3, V3)).toMatchObject({
      baseVersion: 2,
      compatibility: { changes: [{ category: 'field_added', path: 'note' }] },
    });
    expect(stored(2, V2)).toMatchObject({ baseVersion: 1, affected: { services: ['old'] } });
    expect(stored(1, V1)).toMatchObject({ baseVersion: null, compatibility: { checks: [] } });
  });

  it('rates production higher than other environments', () => {
    const staging = { environment: 'staging', environmentKind: 'staging' as const };
    const report = analyze(V3, [consumer('a', [1], staging), consumer('b', [1])]);
    expect(report.consumers.map((c) => [c.environment, c.severity])).toEqual([
      ['production', 'critical'],
      ['staging', 'high'],
    ]);
    expect(report.environments).toEqual([
      { environment: 'production', kind: 'production', breaks: 1, atRisk: 0, unknown: 0 },
      { environment: 'staging', kind: 'staging', breaks: 1, atRisk: 0, unknown: 0 },
    ]);
  });

  it('does not guess when the version of a consumer is not known', () => {
    const breaking = analyze(V3, [consumer('mystery', [], { evidence: 'declared' })]);
    expect(breaking.consumers[0]).toMatchObject({
      status: 'unknown',
      versions: [{ version: 1, verdict: 'incompatible' }],
    });
    expect(breaking.status).toBe('review_required');
    const harmless = analyze(schema({ id: str, state: { enum: ['open'] } }, ['id']), [
      consumer('mystery', []),
    ]);
    expect(harmless.consumers[0]).toMatchObject({ status: 'structurally_compatible' });
    expect(harmless.consumers[0]!.explanation).toContain('not known');
  });

  it('reports producers whose data new consumers cannot read', () => {
    const report = analyze(schema({ id: str, total: { type: 'number' } }, ['id', 'total']), [
      producer('shop', [3]),
      consumer('billing', [3]),
    ]);
    expect(statuses(report.producers)).toEqual({ shop: 'breaks' });
    expect(statuses(report.consumers)).toEqual({ billing: 'structurally_compatible' });
    expect(report.migration.order).toBe('producers_first');
    expect(report.migration.steps.map((s) => s.title)).toContain('Drain or replay retained events');
  });
});

describe('honesty', () => {
  it('never calls a change safe and always lists caveats', () => {
    const report = analyze(V3, [consumer('a', [3])]);
    expect(report.status).toBe('no_structural_impact_found');
    expect(JSON.stringify(report)).not.toMatch(/\bsafe\b/i);
    expect(report.caveats[0]).toContain('structure of the data only');
    expect(report.caveats[1]).toContain('Others may exist');
  });

  it('does not present missing consumers as absence of impact', () => {
    const report = analyze(V3, []);
    expect(report.summary).toContain('No consumers of order.created are known');
    expect(report.caveats.join(' ')).toContain('does not show that nobody does');
  });

  it('separates declared from observed evidence', () => {
    const report = analyze(V3, [
      consumer('a', [3], { evidence: 'declared' }),
      consumer('b', [3], { evidence: 'observed' }),
      consumer('c', [3]),
    ]);
    expect(report.evidence).toEqual({ declaredOnly: 1, observedOnly: 1, both: 1 });
    expect(report.caveats.join(' ')).toContain('unconfirmed');
    expect(report.consumers.map((c) => c.explanation)).toEqual([
      expect.stringContaining('(declared)'),
      expect.stringContaining('(observed in telemetry)'),
      expect.stringContaining('(declared and observed)'),
    ]);
  });
});

describe('migration plans', () => {
  const plan = (
    proposed: UniversalSchema,
    dependencies: Dependency[] = [consumer('c', [3]), producer('p', [3])],
  ) => analyze(proposed, dependencies).migration;

  it.each([
    ['any_order', schema({ id: str, state: { enum: ['open', 'closed'] }, note: str, extra: str }, ['id'])],
    ['consumers_first', schema({ id: str, state: { enum: ['open', 'closed', 'held'] }, note: str }, ['id'])],
    ['producers_first', schema({ id: str, state: { enum: ['open'] }, note: str }, ['id'])],
    [
      'expand_and_contract',
      schema({ id: { type: 'integer' }, state: { enum: ['open', 'closed'] }, note: str }, ['id']),
    ],
  ] as const)('%s', (order, proposed) => {
    const migration = plan(proposed);
    expect(migration.order).toBe(order);
    expect(migration.steps.map((s) => s.order)).toEqual(migration.steps.map((_, i) => i + 1));
    expect(migration.steps.some((s) => s.title === 'Confirm behaviour')).toBe(true);
  });

  it('names the services that block each step', () => {
    const migration = plan(V3, [consumer('old', [1]), consumer('new', [3]), producer('p', [3])]);
    expect(migration.order).toBe('consumers_first');
    expect(migration.steps[0]).toMatchObject({ title: 'Upgrade affected consumers', services: ['old'] });
  });

  it('has nothing to migrate for a first version', () => {
    expect(analyze(V1, [], { versions: [] }).migration).toMatchObject({
      order: 'any_order',
      rationale: expect.stringContaining('first version'),
    });
  });
});
