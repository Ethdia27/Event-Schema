import type { EventSchemaError } from '@eventschema/core';
import {
  MAX_HISTORY_ROWS,
  MemoryStore,
  PERMISSIONS,
  Registry,
  ROLE_PERMISSIONS,
} from '@eventschema/registry';
import { EventValidator } from '@eventschema/validation';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestRegistry, objectSchema, type TestRegistry } from '../../../tests/support/registry.js';

const V1 = objectSchema({ order_id: 'string', total: 'number' });
const V2 = objectSchema({ order_id: 'string', total: 'number', 'note?': 'string' });
const BREAKING = objectSchema({ order_id: 'string', total: 'number', customer: 'string' });

let r: TestRegistry;
beforeEach(async () => {
  r = await createTestRegistry();
});
const register = (source: string, event = 'order.created') => r.schemas.register({ event, source });

describe('registration', () => {
  it('creates a schema with its first version, then adds versions', async () => {
    const first = await r.schemas.register({
      event: 'commerce/order.created',
      source: V1,
      description: 'An order',
      owner: 'checkout',
      tags: ['b', 'a', 'b'],
      metadata: { tier: 1 },
    });
    expect(first).toMatchObject({
      created: true,
      schema: {
        namespace: 'commerce',
        name: 'order.created',
        format: 'json-schema',
        latestVersion: 1,
        owner: 'checkout',
        tags: ['a', 'b'],
        compatibilityPolicy: 'BACKWARD',
      },
      version: { version: 1, state: 'published' },
      approval: null,
    });
    const second = await r.schemas.register({
      event: 'commerce/order.created',
      source: V2,
      changelog: 'Adds a note',
    });
    expect(second).toMatchObject({
      created: true,
      version: { version: 2, changelog: 'Adds a note' },
      compatibility: { status: 'compatible' },
    });
    expect((await r.schemas.versions('commerce/order.created')).data.map((v) => v.version)).toEqual([2, 1]);
  });

  it('returns the existing version when the content is the same', async () => {
    await register(V1);
    const again = await register(JSON.stringify(JSON.parse(V1), null, 4));
    expect(again).toMatchObject({ created: false, version: { version: 1 } });
    expect((await r.schemas.versions('order.created')).data).toHaveLength(1);
  });

  it('refuses incompatible versions, stores nothing, and remembers the refusal', async () => {
    await register(V1);
    const error = await register(BREAKING).catch((e: unknown) => e as EventSchemaError);
    expect(error).toMatchObject({ code: 'COMPATIBILITY_VIOLATION' });
    expect(JSON.stringify((error as EventSchemaError).details)).toContain('customer');
    expect((await r.schemas.versions('order.created')).data).toHaveLength(1);
    const checks = await r.schemas.checks('order.created', { compatible: false });
    expect(checks.data).toMatchObject([
      { version: null, status: 'incompatible', against: [1], schema: { name: 'order.created' } },
    ]);
    expect((await r.organisation.auditLog({ action: 'version.refused' })).data).toHaveLength(1);
    expect((await r.organisation.overview()).compatibilityViolations).toBe(1);
  });

  it('leaves no trace of a new event whose first version is invalid', async () => {
    await expect(register('{"type":"nonsense"}')).rejects.toMatchObject({ code: 'SCHEMA_PARSE_ERROR' });
    await expect(r.schemas.get('order.created')).rejects.toMatchObject({ code: 'UNKNOWN_SCHEMA' });
    expect((await r.schemas.events()).data).toEqual([]);
  });

  it('keeps the format of a schema', async () => {
    await register(V1);
    await expect(
      r.schemas.register({ event: 'order.created', source: '{"type":"record","name":"A","fields":[]}' }),
    ).rejects.toThrow('avro');
    await expect(r.schemas.register({ event: 'x.y', source: 'gibberish' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(r.schemas.register({ event: 'x.y', format: 'thrift', source: '' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
  });

  it('predicts the outcome without storing anything', async () => {
    expect(await r.schemas.propose({ event: 'order.created', source: V1 })).toMatchObject({
      outcome: 'would_publish',
      version: 1,
    });
    await register(V1);
    expect(await r.schemas.propose({ event: 'order.created', source: V1 })).toMatchObject({
      outcome: 'unchanged',
      version: 1,
    });
    expect(await r.schemas.propose({ event: 'order.created', source: BREAKING })).toMatchObject({
      outcome: 'would_be_rejected',
      version: 2,
    });
    expect((await r.schemas.versions('order.created')).data).toHaveLength(1);
    expect((await r.schemas.checks(null)).data).toHaveLength(1);
  });

  it('handles simultaneous registrations of the same event', async () => {
    const results = await Promise.all([register(V1), register(V1), register(V2)]);
    expect(results.map((x) => x.version.version).sort()).toEqual([1, 1, 2]);
  });

  it('explains ambiguous names', async () => {
    await register(V1, 'a/order.created');
    expect((await r.schemas.get('order.created')).namespace).toBe('a');
    await register(V1, 'b/order.created');
    await expect(r.schemas.get('order.created')).rejects.toMatchObject({
      code: 'AMBIGUOUS_EVENT',
      details: { candidates: ['a/order.created', 'b/order.created'] },
    });
    await register(V1, 'order.created');
    expect((await r.schemas.get('order.created')).namespace).toBe('default');
  });

  it('takes defaults from the namespace', async () => {
    await r.schemas.saveNamespace('payments', { owner: 'team-pay', compatibilityPolicy: 'FULL_TRANSITIVE' });
    const { schema } = await register(V1, 'payments/payment.completed');
    expect(schema).toMatchObject({ owner: 'team-pay', compatibilityPolicy: 'FULL_TRANSITIVE' });
    expect(await r.schemas.namespaces()).toMatchObject([
      { name: 'default', schemas: 0 },
      { name: 'payments', schemas: 1 },
    ]);
  });

  it('pages through search results without gaps', async () => {
    for (let i = 0; i < 7; i++) await register(V1, `event.n${i}`);
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await r.schemas.list({ limit: 3, ...(cursor ? { cursor } : {}) });
      names.push(...page.data.map((s) => s.name));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(names).toEqual([
      'event.n0',
      'event.n1',
      'event.n2',
      'event.n3',
      'event.n4',
      'event.n5',
      'event.n6',
    ]);
    await expect(r.schemas.list({ cursor: '%%%' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('approval', () => {
  beforeEach(async () => {
    await r.organisation.savePolicy({
      name: 'breaking-review',
      type: 'breaking_changes',
      enforcement: 'require_approval',
      description: 'Consumers must agree first.',
    });
    await register(V1);
  });

  it('holds back a breaking change until someone else approves it', async () => {
    const dev = r.as('developer', 'dev');
    const submitted = await dev.schemas.submitVersion('order.created', { source: BREAKING });
    expect(submitted).toMatchObject({
      version: { version: 2, state: 'pending_approval' },
      schema: { latestVersion: 1 },
      approval: { state: 'pending', requestedBy: 'dev', requesterId: 'usr_dev' },
    });
    expect(submitted.approval!.reasons[0]).toContain('breaking-review');
    // A pending version must not be usable for validation.
    expect(await r.schemas.resolver().resolve({ event: 'order.created', version: 2 })).toBeNull();

    const { id } = submitted.approval!;
    await expect(dev.schemas.decide(id, 'approve')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(r.as('maintainer', 'dev').schemas.decide(id, 'approve')).rejects.toThrow('your own');
    const approved = await r.as('maintainer', 'lead').schemas.decide(id, 'approve', 'ok');
    expect(approved).toMatchObject({ state: 'published', version: 2 });
    expect((await r.schemas.approvals()).data).toMatchObject([
      { state: 'approved', requestedBy: 'dev', decidedBy: 'lead', schema: { name: 'order.created' } },
    ]);
    expect((await r.schemas.get('order.created')).latestVersion).toBe(2);
    await expect(r.as('maintainer', 'lead').schemas.decide(id, 'reject')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  it('lets rejected content be submitted again under a new number', async () => {
    const first = await r.as('developer', 'dev').schemas.submitVersion('order.created', { source: BREAKING });
    await r.schemas.decide(first.approval!.id, 'reject', 'not yet');
    const second = await r
      .as('developer', 'dev')
      .schemas.submitVersion('order.created', { source: BREAKING });
    expect(second).toMatchObject({ created: true, version: { version: 3, state: 'pending_approval' } });
    expect((await r.schemas.approvals({ state: 'pending' })).data).toMatchObject([
      { version: 3, schema: { name: 'order.created' } },
    ]);
  });

  it('does not approve a version that was overtaken', async () => {
    const pending = await r
      .as('developer', 'dev')
      .schemas.submitVersion('order.created', { source: BREAKING });
    await register(V2);
    await expect(r.schemas.decide(pending.approval!.id, 'approve')).rejects.toThrow('was published after');
  });
});

describe('lifecycle', () => {
  it('deprecates versions and picks the latest one that is not deprecated', async () => {
    await register(V1);
    await register(V2);
    await expect(
      r.schemas.deprecateVersion('order.created', 1, { replacementVersion: 7 }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const { version } = await r.schemas.deprecateVersion('order.created', 2, {
      message: 'Withdrawn',
      replacementVersion: 1,
    });
    expect(version.deprecation).toMatchObject({
      message: 'Withdrawn',
      replacementVersion: 1,
      deprecatedBy: 'admin',
    });
    expect(await r.schemas.get('order.created')).toMatchObject({ latestVersion: 1, status: 'active' });
    await r.schemas.deprecateVersion('order.created', 1);
    expect(await r.schemas.get('order.created')).toMatchObject({ latestVersion: 2, status: 'deprecated' });
    await r.schemas.restoreVersion('order.created', 2);
    expect(await r.schemas.get('order.created')).toMatchObject({ latestVersion: 2, status: 'active' });
  });

  it('deletes only what is deprecated and unused, and can restore it', async () => {
    const { schema } = await register(V1);
    await expect(r.schemas.delete('order.created')).rejects.toThrow('must be deprecated');
    await r.schemas.deprecate('order.created', { message: 'Gone' });
    await r.services.reportUsage({
      service: 'billing',
      environment: 'production',
      items: [{ event: 'order.created', role: 'consumer', version: 1, messageCount: 1 }],
    });
    await expect(r.schemas.delete('order.created')).rejects.toThrow('still used by billing');
    r.advance(24 * 8);
    await r.schemas.delete('order.created');
    await expect(r.schemas.get('order.created')).rejects.toMatchObject({ code: 'UNKNOWN_SCHEMA' });
    await expect(r.schemas.get(schema.id)).rejects.toMatchObject({ code: 'UNKNOWN_SCHEMA' });
    await expect(register(V1)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await r.schemas.restore(schema.id)).toMatchObject({ status: 'deprecated' });
    expect((await r.schemas.version('order.created', 1)).version.source).toBe(V1);

    await r.schemas.delete('order.created');
    await expect(r.schemas.purge(schema.id)).rejects.toThrow('can be purged from');
    r.advance(24 * 31);
    await r.schemas.purge(schema.id);
    expect((await register(V1)).version.version).toBe(1);
  });

  it('needs more than write access to loosen a compatibility policy', async () => {
    await register(V1);
    const dev = r.as('developer');
    expect(await dev.schemas.update('order.created', { description: 'New' })).toMatchObject({
      description: 'New',
    });
    await expect(dev.schemas.update('order.created', { compatibilityPolicy: 'NONE' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await r.schemas.update('order.created', { compatibilityPolicy: 'NONE' });
    expect((await register(BREAKING)).version.state).toBe('published');
  });
});

describe('compatibility and governance', () => {
  it('compares versions and checks proposals', async () => {
    await register(V1);
    await register(V2);
    expect((await r.schemas.diff('order.created', 1, 2)).changes).toMatchObject([
      { category: 'field_added', path: 'note' },
    ]);
    expect(await r.schemas.checkCompatibility('order.created')).toMatchObject({
      compatible: true,
      checks: [{ against: 1 }],
    });
    expect(await r.schemas.checkCompatibility('order.created', { source: BREAKING })).toMatchObject({
      compatible: false,
    });
    expect(
      await r.schemas.checkCompatibility('order.created', { source: BREAKING, policy: 'FORWARD' }),
    ).toMatchObject({ compatible: true });
    await expect(r.schemas.diff('order.created', 1, 9)).rejects.toMatchObject({
      code: 'VERSION_NOT_FOUND',
      details: { latestVersion: 2 },
    });
  });

  it('applies organisation policies at each stage', async () => {
    await r.organisation.savePolicy({
      name: 'owners',
      type: 'require_owner',
      description: 'Every event has an owner.',
    });
    await expect(register(V1)).rejects.toMatchObject({ code: 'GOVERNANCE_VIOLATION' });
    await r.schemas.register({ event: 'order.created', source: V1, owner: 'checkout' });
    await expect(r.schemas.update('order.created', { owner: null })).rejects.toMatchObject({
      code: 'GOVERNANCE_VIOLATION',
    });
    await r.organisation.savePolicy({ name: 'owners', type: 'require_owner', enforcement: 'warn' });
    const warned = await register(V1, 'order.paid');
    expect(warned).toMatchObject({
      created: true,
      governance: { allowed: true, violations: [{ enforcement: 'warn' }] },
    });
    await r.organisation.deletePolicy('owners');
    expect(await r.organisation.policies()).toEqual([]);
    await expect(r.organisation.savePolicy({ name: 'x', type: 'nonsense' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('offers an example of a custom rule that does what it says', async () => {
    const { example } = r.organisation.policyTypes().find(({ id }) => id === 'custom')!;
    await r.organisation.savePolicy({ name: 'core', type: 'custom', config: example });
    const core = (event: string, compatibilityPolicy: 'BACKWARD' | 'FULL_TRANSITIVE') =>
      r.schemas.register({ event, source: V1, tags: ['core'], compatibilityPolicy });
    await expect(core('order.created', 'BACKWARD')).rejects.toMatchObject({ code: 'GOVERNANCE_VIOLATION' });
    expect(await core('order.created', 'FULL_TRANSITIVE')).toMatchObject({ created: true });
    expect(await register(V1, 'order.viewed')).toMatchObject({ created: true });
  });

  it('keeps deprecated versions out of production', async () => {
    await register(V1);
    await register(V2);
    await r.schemas.deprecateVersion('order.created', 1);
    await r.organisation.savePolicy({ name: 'no-old', type: 'prohibited_versions' });
    const declare = (environment: string, version: number) =>
      r.services.declare('billing', environment, [{ event: 'order.created', role: 'consumer', version }]);
    await expect(declare('production', 1)).rejects.toMatchObject({ code: 'GOVERNANCE_VIOLATION' });
    expect(await r.services.dependencies()).toEqual([]);
    expect(await declare('staging', 1)).toHaveLength(1);
    expect(await declare('production', 2)).toHaveLength(1);
  });
});

describe('services and evidence', () => {
  beforeEach(async () => {
    await register(V1);
    await register(V2);
  });

  it('keeps declarations and telemetry apart', async () => {
    await r.services.save({ name: 'billing', application: 'finance', owner: 'team-fin' });
    await r.services.declare('billing', 'production', [
      { event: 'order.created', role: 'consumer', version: 2 },
    ]);
    let [dep] = await r.services.dependencies({ event: 'order.created' });
    expect(dep).toMatchObject({
      evidence: 'declared',
      activeVersions: [2],
      observed: [],
      health: { status: 'unknown' },
    });

    await r.services.reportUsage({
      service: 'billing',
      environment: 'production',
      items: [{ event: 'order.created', role: 'consumer', version: 1, messageCount: 100, errorCount: 1 }],
    });
    [dep] = await r.services.dependencies({ event: 'order.created' });
    // Telemetry shows that the declaration is wrong. Both remain visible.
    expect(dep).toMatchObject({
      evidence: 'both',
      declared: { version: 2 },
      activeVersions: [1],
      health: { status: 'healthy' },
    });

    await r.services.reportUsage({
      service: 'billing',
      environment: 'production',
      items: [{ event: 'order.created', role: 'consumer', version: 1, messageCount: 10, errorCount: 9 }],
    });
    expect((await r.services.dependencies({ service: 'billing' }))[0]!.health).toMatchObject({
      status: 'failing',
      reason: expect.stringContaining('10 of 110'),
    });
    r.advance(24 * 8);
    [dep] = await r.services.dependencies({ event: 'order.created' });
    expect(dep).toMatchObject({ activeVersions: [2], health: { status: 'stale' } });
  });

  it('records unknown services as observed, not as registered', async () => {
    await r.services.reportUsage({
      service: 'mystery',
      environment: 'staging',
      items: [{ event: 'cart.closed', role: 'producer', messageCount: 3 }],
    });
    expect(await r.services.get('mystery')).toMatchObject({ origin: 'observed' });
    expect(await r.organisation.overview()).toMatchObject({
      services: { registered: 0, observedOnly: 1 },
      events: { total: 2, withoutSchema: 1 },
    });
    expect((await r.services.graph()).unregisteredEvents()).toHaveLength(1);
    expect((await r.services.save({ name: 'mystery' })).service.origin).toBe('registered');
  });

  it('rejects impossible telemetry item by item', async () => {
    const receipt = await r.services.reportUsage({
      service: 'billing',
      environment: 'production',
      items: [
        { event: 'order.created', role: 'consumer', version: 1, messageCount: 1 },
        { event: 'order.created', role: 'consumer', version: 9, messageCount: 1 },
        { event: 'order.created', role: 'consumer', messageCount: 1, errorCount: 2 },
        { event: 'order.created', role: 'consumer', messageCount: 1, at: '2031-01-01T00:00:00Z' },
        { event: 'not a name', role: 'consumer', messageCount: 1 },
      ],
    });
    expect(receipt.accepted).toBe(1);
    expect(receipt.rejected.map((x) => x.index)).toEqual([1, 2, 3, 4]);
    await expect(
      r.services.reportUsage({ service: 'x', environment: 'mars', items: [] }),
    ).rejects.toMatchObject({ hint: expect.stringContaining('production') });
  });

  it('replaces the declarations of a manifest', async () => {
    await register(V1, 'order.paid');
    await r.services.declare('billing', 'production', [
      { event: 'order.created', role: 'consumer', version: 1 },
      { event: 'order.paid', role: 'consumer' },
    ]);
    await r.services.declare('billing', 'staging', [{ event: 'order.paid', role: 'consumer' }]);
    await r.services.declare(
      'billing',
      'production',
      [{ event: 'order.created', role: 'consumer', version: 2 }],
      { replace: true },
    );
    expect(
      (await r.services.dependencies({ service: 'billing' })).map((d) => [
        d.environment,
        d.event,
        d.declared?.version,
      ]),
    ).toEqual([
      ['production', 'order.created', 2],
      ['staging', 'order.paid', null],
    ]);
    await expect(
      r.services.declare('billing', 'production', [{ event: 'order.created', role: 'consumer', version: 5 }]),
    ).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
    await r.services.withdraw('billing', 'staging', { event: 'order.paid', role: 'consumer' });
    expect(await r.services.dependencies({ service: 'billing', environment: 'staging' })).toEqual([]);
  });

  it('answers architecture questions from evidence', async () => {
    await r.services.declare('checkout', 'production', [
      { event: 'order.created', role: 'producer', version: 2 },
    ]);
    await r.services.declare('billing', 'production', [
      { event: 'order.created', role: 'consumer', version: 1 },
      { event: 'invoice.sent', role: 'producer' },
    ]);
    await r.services.declare('mailer', 'production', [{ event: 'invoice.sent', role: 'consumer' }]);
    const graph = await r.services.graph();
    expect(graph.consumersOf('default/order.created').map((d) => d.service.name)).toEqual(['billing']);
    expect(graph.lagging().map((l) => [l.dependency.service.name, l.versionsBehind])).toEqual([
      ['billing', 1],
    ]);
    expect(graph.downstream('default/order.created').map((d) => [d.service.name, d.depth])).toEqual([
      ['billing', 1],
      ['mailer', 2],
    ]);
  });

  it('reports the impact of a proposal on real consumers', async () => {
    await r.services.declare('billing', 'production', [
      { event: 'order.created', role: 'consumer', version: 2 },
    ]);
    const report = await r.services.impact('order.created', {
      source: objectSchema({ order_id: 'integer', total: 'number' }),
    });
    expect(report).toMatchObject({
      status: 'breaking',
      proposedVersion: null,
      affected: { consumers: 1, services: ['billing'] },
    });
    expect(report.incompatibleFields.map((f) => f.path)).toContain('order_id');
    expect(report.caveats.length).toBeGreaterThan(0);
    const harmless = await r.services.impact('order.created', { version: 2 });
    expect(harmless.status).toBe('no_structural_impact_found');
    await expect(r.services.impact('order.created', { version: 12 })).rejects.toMatchObject({
      code: 'VERSION_NOT_FOUND',
    });
  });

  it('keeps an hourly history', async () => {
    const item = { event: 'order.created', role: 'consumer' as const, version: 1, messageCount: 4 };
    await r.services.reportUsage({ service: 'billing', environment: 'production', items: [item] });
    r.advance(1);
    await r.services.reportUsage({ service: 'billing', environment: 'production', items: [item, item] });
    expect(
      (await r.services.usageHistory({ event: 'order.created' })).map((h) => [
        h.service,
        h.bucket.slice(11, 13),
        h.messageCount,
      ]),
    ).toEqual([
      ['billing', '10', 4],
      ['billing', '11', 8],
    ]);
  });

  it('refuses to list a history that is too long, and still sums it up', async () => {
    const store = new MemoryStore();
    const r = await createTestRegistry({ store });
    await r.services.save({ name: 'billing' });
    const { id: serviceId } = await r.services.get('billing');
    const start = Date.parse('2026-02-01T00:00:00.000Z');
    await store.transaction(r.organisationId, (session) =>
      session.recordUsage(
        Array.from({ length: MAX_HISTORY_ROWS + 1 }, (_, index) => ({
          serviceId,
          namespace: 'default',
          event: `event.${index % 100}`,
          role: 'consumer' as const,
          environment: 'production',
          version: null,
          messageCount: 2,
          errorCount: 0,
          at: new Date(start + Math.floor(index / 100) * 3_600_000).toISOString(),
        })),
      ),
    );
    const since = '2026-02-01T00:00:00.000Z';
    await expect(r.services.usageHistory({ since })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await r.services.usageHistory({ since, event: 'event.7' })).toHaveLength(100);
    expect(await r.services.usageTotals({ since })).toHaveLength(100);
    const days = await r.services.usageByDay({ since });
    expect(days[0]).toEqual({ day: '2026-02-01', role: 'consumer', messageCount: 4800, errorCount: 0 });
    expect(days.reduce((sum, d) => sum + d.messageCount, 0)).toBe(2 * (MAX_HISTORY_ROWS + 1));
  });
});

describe('access', () => {
  it('gives each role what the previous one has, and more', () => {
    const sizes = Object.values(ROLE_PERMISSIONS).map((p) => p.length);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(new Set(ROLE_PERMISSIONS.admin)).toEqual(new Set(PERMISSIONS));
  });

  it('refuses what a role does not include', async () => {
    const viewer = r.as('viewer');
    const reporter = r.as('reporter');
    await expect(viewer.schemas.register({ event: 'a.b', source: V1 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      viewer.services.reportUsage({ service: 'x', environment: 'production', items: [] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(reporter.schemas.register({ event: 'a.b', source: V1 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      r.as('maintainer').organisation.createApiKey({ name: 'x', role: 'admin' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(r.as('developer').organisation.auditLog()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await viewer.schemas.list()).data).toEqual([]);
  });

  it('authenticates keys and stops accepting them once revoked or expired', async () => {
    const { registry } = r;
    const { key, secret } = await r.organisation.createApiKey({
      name: 'ci',
      role: 'developer',
      expiresAt: '2026-03-02T00:00:00Z',
    });
    expect(secret.startsWith(key.prefix)).toBe(true);
    expect(await registry.authenticate(secret)).toMatchObject({
      organisationId: r.organisationId,
      role: 'developer',
      actor: { name: 'ci' },
    });
    expect((await r.organisation.apiKeys())[0]!.lastUsedAt).toBe('2026-03-01T10:15:00.000Z');
    await expect(registry.authenticate(`${secret}x`)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    r.advance(24);
    await expect(registry.authenticate(secret)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const second = await r.organisation.createApiKey({ name: 'ops', role: 'admin' });
    const self = registry.for(await registry.authenticate(second.secret));
    await expect(self.organisation.revokeApiKey(second.key.id)).rejects.toThrow('cannot revoke itself');
    await r.organisation.revokeApiKey(second.key.id);
    await expect(registry.authenticate(second.secret)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('limits personal keys to the role of their owner', async () => {
    const { registry } = r;
    const member = await r.organisation.saveMember({ email: 'ada@example.com', name: 'Ada', role: 'viewer' });
    const { secret } = await r.organisation.createApiKey({ name: 'ada', role: 'admin', userId: member.id });
    expect((await registry.authenticate(secret)).role).toBe('viewer');
    await r.organisation.saveMember({ email: 'ADA@example.com', role: 'maintainer' });
    expect((await registry.authenticate(secret)).role).toBe('maintainer');
    expect(await r.organisation.members()).toMatchObject([{ name: 'Ada', role: 'maintainer' }]);
    await r.organisation.saveMember({ email: 'ada@example.com', name: 'Ada L.', role: 'maintainer' });
    expect(await r.organisation.members()).toMatchObject([{ id: member.id, name: 'Ada L.' }]);
    await r.organisation.removeMember(member.id);
    await expect(registry.authenticate(secret)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('does not let one organisation see or touch another', async () => {
    const { schema } = await register(V1);
    const other = await r.registry.createOrganisation({ slug: 'rival' });
    const rival = r.registry.for({
      organisationId: other.id,
      role: 'admin',
      actor: { type: 'user', id: 'u', name: 'u' },
    });
    for (const attempt of [
      () => rival.schemas.get(schema.id),
      () => rival.schemas.get('order.created'),
      () => rival.schemas.version(schema.id, 1),
      () => rival.schemas.submitVersion(schema.id, { source: V2 }),
      () => rival.schemas.deprecateVersion(schema.id, 1),
      () => rival.services.impact(schema.id),
      () => rival.schemas.checkCompatibility(schema.id),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'UNKNOWN_SCHEMA' });
    }
    expect((await rival.schemas.list()).data).toEqual([]);
    expect((await rival.organisation.auditLog()).data).toEqual([]);
    expect((await rival.services.graph()).events.size).toBe(0);
    await expect(r.registry.createOrganisation({ slug: 'rival' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('writes who did what to the audit log', async () => {
    const context = {
      organisationId: r.organisationId,
      role: 'admin' as const,
      actor: { type: 'user' as const, id: 'u1', name: 'Ada' },
      requestId: 'req-1',
    };
    await r.registry.for(context).schemas.register({ event: 'a.b', source: V1 });
    const { data } = await r.organisation.auditLog({ limit: 2 });
    expect(data).toMatchObject([
      { action: 'version.published', actor: { name: 'Ada' }, targetName: 'a.b', requestId: 'req-1' },
      { action: 'schema.registered' },
    ]);
  });

  it('merges settings and keeps the rest', async () => {
    const updated = await r.organisation.updateSettings({ allowSelfApproval: true });
    expect(updated.settings).toMatchObject({ allowSelfApproval: true, staleAfterHours: 168 });
  });
});

it('works as a source for the validator', async () => {
  await register(V1);
  const validator = new EventValidator({
    formats: r.registry.engines.formats,
    resolver: r.schemas.resolver(),
  });
  expect(await validator.validate({ event: 'order.created' }, { order_id: 'a', total: 1 })).toMatchObject({
    outcome: 'valid',
  });
  expect(await validator.validate({ event: 'order.created' }, { order_id: 1, total: 1 })).toMatchObject({
    outcome: 'invalid_payload',
  });
  expect(await validator.validate({ event: 'nope' }, {})).toMatchObject({ outcome: 'unknown_schema' });
  const { schema } = await r.schemas.version('order.created');
  await r.organisation.recordValidations([
    { schemaId: schema.id, version: 1, outcome: 'valid', count: 5 },
    { schemaId: 'sch_other', version: 1, outcome: 'valid', count: 5 },
  ]);
  expect(await r.organisation.validationHistory()).toMatchObject([{ outcome: 'valid', count: 5 }]);
});

it('starts with the memory store and no options', async () => {
  const registry = new Registry({ store: new MemoryStore() });
  const org = await registry.createOrganisation({ slug: 'x' });
  expect((await registry.authenticate(await registry.bootstrapKey(org.id))).role).toBe('admin');
});
