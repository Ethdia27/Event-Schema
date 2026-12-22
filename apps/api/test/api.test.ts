import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Api, createApi } from '../../../tests/support/api.js';
import { objectSchema } from '../../../tests/support/registry.js';

const V1 = objectSchema({ order_id: 'string', total: 'number' });
const V2 = objectSchema({ order_id: 'string', total: 'number', 'note?': 'string' });
const BREAKING = objectSchema({ order_id: 'string', total: 'number', customer: 'string' });

let api: Api;
beforeEach(async () => {
  api = await createApi();
});
afterEach(() => api.app.close());

const register = (event: string, source: unknown, extra: object = {}) =>
  api.admin('POST', '/v1/schemas', { event, source, ...extra });

describe('schemas', () => {
  it('registers, versions, reads and searches', async () => {
    const first = await register('commerce/order.created', JSON.parse(V1), {
      owner: 'checkout',
      description: 'An order',
      tags: ['core'],
    });
    expect(first.status).toBe(201);
    const { id } = first.body.schema;
    expect((await register('commerce/order.created', V1)).status).toBe(200);
    expect(
      (await api.admin('POST', `/v1/schemas/${id}/versions`, { source: V2, changelog: 'note' })).status,
    ).toBe(201);

    expect((await api.admin('GET', `/v1/schemas/${id}`)).body).toMatchObject({
      latestVersion: 2,
      owner: 'checkout',
    });
    expect((await api.admin('GET', '/v1/schemas/commerce%2Forder.created')).body.id).toBe(id);
    expect((await api.admin('GET', '/v1/schemas/order.created')).body.id).toBe(id);
    expect((await api.admin('GET', '/v1/schemas?q=checkout%20order&tag=core')).body.data).toHaveLength(1);
    expect((await api.admin('GET', '/v1/schemas?format=avro')).body.data).toEqual([]);
    expect((await api.admin('GET', `/v1/schemas/${id}/versions?limit=1`)).body).toMatchObject({
      data: [{ version: 2 }],
      nextCursor: expect.any(String),
    });
    const latest = await api.admin('GET', `/v1/schemas/${id}/versions/latest`);
    expect(latest.body.fields.map((f: { path: string; required: boolean }) => [f.path, f.required])).toEqual([
      ['order_id', true],
      ['total', true],
      ['note', false],
    ]);
    expect((await api.admin('PATCH', `/v1/schemas/${id}`, { description: 'New' })).body.description).toBe(
      'New',
    );
    expect((await api.admin('PATCH', `/v1/schemas/${id}`, { latestVersion: 9 })).status).toBe(400);
  });

  it('refuses incompatible versions with the reasons', async () => {
    await register('order.created', V1);
    const refused = await register('order.created', BREAKING);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({
      code: 'COMPATIBILITY_VIOLATION',
      hint: expect.any(String),
      requestId: expect.any(String),
    });
    expect(refused.body.error.details.compatibility.violations[0]).toMatchObject({
      direction: 'backward',
      path: 'customer',
    });
    expect(
      (await api.admin('GET', '/v1/schemas/order.created/checks?compatible=false')).body.data,
    ).toHaveLength(1);
    expect((await api.admin('GET', '/v1/compatibility-checks')).body.data).toHaveLength(2);
  });

  it('proposes, inspects, compares and checks', async () => {
    await register('order.created', V1);
    await register('order.created', V2);
    expect(
      (await api.admin('POST', '/v1/schemas/propose', { event: 'order.created', source: BREAKING })).body,
    ).toMatchObject({ outcome: 'would_be_rejected', version: 3 });
    expect((await api.admin('GET', '/v1/schemas/order.created/diff?from=1&to=2')).body.changes).toMatchObject(
      [{ category: 'field_added', path: 'note' }],
    );
    expect(
      (
        await api.admin('POST', '/v1/schemas/order.created/compatibility', {
          source: BREAKING,
          policy: 'FORWARD',
        })
      ).body.compatible,
    ).toBe(true);
    const proto = 'syntax = "proto3"; message A { string id = 1; } message B { int32 n = 1; }';
    const inspected = await api.admin('POST', '/v1/schemas/inspect', { source: proto });
    expect(inspected.body).toMatchObject({ format: 'protobuf', entries: [{ name: 'A' }, { name: 'B' }] });
    expect((await api.admin('POST', '/v1/schemas/inspect', { source: '{"type":' })).status).toBe(400);
  });

  it('runs the approval workflow', async () => {
    await api.admin('PUT', '/v1/policies/review', {
      type: 'breaking_changes',
      enforcement: 'require_approval',
    });
    await register('order.created', V1);
    const pending = await api.call(api.acme.keys.developer, 'POST', '/v1/schemas/order.created/versions', {
      source: BREAKING,
    });
    expect(pending.body.version.state).toBe('pending_approval');
    const { data } = (await api.admin('GET', '/v1/approvals?state=pending')).body;
    expect(data).toMatchObject([{ version: 2, schema: { name: 'order.created' } }]);
    expect(
      (await api.call(api.acme.keys.developer, 'POST', `/v1/approvals/${data[0].id}/approve`)).status,
    ).toBe(403);
    expect(
      (
        await api.call(api.acme.keys.maintainer, 'POST', `/v1/approvals/${data[0].id}/approve`, {
          comment: 'fine',
        })
      ).body.state,
    ).toBe('published');
  });

  it('deprecates, deletes, restores and purges', async () => {
    const { id } = (await register('order.created', V1)).body.schema;
    await register('order.created', V2);
    expect(
      (
        await api.admin('POST', `/v1/schemas/${id}/versions/1/deprecate`, {
          message: 'old',
          replacementVersion: 2,
        })
      ).body.state,
    ).toBe('deprecated');
    expect((await api.admin('POST', `/v1/schemas/${id}/versions/1/restore`)).body.state).toBe('published');
    expect((await api.admin('DELETE', `/v1/schemas/${id}`)).status).toBe(409);
    expect((await api.admin('POST', `/v1/schemas/${id}/deprecate`, {})).body.status).toBe('deprecated');
    expect((await api.admin('DELETE', `/v1/schemas/${id}`)).status).toBe(204);
    expect((await api.admin('GET', `/v1/schemas/${id}`)).status).toBe(404);
    expect((await api.admin('POST', `/v1/schemas/${id}/restore`)).status).toBe(200);
    await api.admin('DELETE', `/v1/schemas/${id}`);
    expect((await api.admin('POST', `/v1/schemas/${id}/purge`)).status).toBe(409);
    api.advance(24 * 31);
    expect((await api.admin('POST', `/v1/schemas/${id}/purge`)).status).toBe(204);
  });

  it('generates code', async () => {
    await register('order.created', V1);
    const { body } = await api.admin('GET', '/v1/schemas/order.created/code/go?package=orders');
    expect(body.files[0].content).toContain('package orders');
    expect((await api.admin('GET', '/v1/schemas/order.created/code/cobol')).status).toBe(400);
    expect((await api.admin('GET', '/v1/code-targets')).body.data.map((t: { id: string }) => t.id)).toEqual([
      'typescript',
      'zod',
      'python',
      'go',
      'java',
    ]);
    expect((await api.admin('GET', '/v1/formats')).body.data).toHaveLength(5);
  });

  it('manages namespaces and projects', async () => {
    expect((await api.admin('POST', '/v1/projects', { slug: 'shop', name: 'Shop' })).status).toBe(201);
    expect(
      (
        await api.admin('PUT', '/v1/namespaces/billing', {
          owner: 'fin',
          compatibilityPolicy: 'FULL',
          project: 'shop',
        })
      ).body,
    ).toMatchObject({ owner: 'fin' });
    expect((await api.admin('GET', '/v1/namespaces')).body.data).toHaveLength(2);
    expect((await api.admin('GET', '/v1/projects')).body.data).toHaveLength(2);
  });
});

describe('events, services and impact', () => {
  beforeEach(async () => {
    await register('order.created', V1);
    await register('order.created', V2);
    await api.admin('POST', '/v1/services', { name: 'billing', application: 'finance', owner: 'fin' });
    await api.admin('POST', '/v1/services/billing/dependencies', {
      environment: 'production',
      dependencies: [{ event: 'order.created', role: 'consumer', version: 2 }],
    });
    await api.admin('POST', '/v1/usage', {
      service: 'checkout',
      environment: 'production',
      items: [
        { event: 'order.created', role: 'producer', version: 1, messageCount: 10 },
        { event: 'cart.closed', role: 'consumer', messageCount: 1 },
      ],
    });
  });

  it('shows who produces and consumes an event, and how that is known', async () => {
    const event = (await api.admin('GET', '/v1/events/order.created')).body;
    expect(event.consumers).toMatchObject([
      { service: { name: 'billing' }, evidence: 'declared', health: { status: 'unknown' } },
    ]);
    expect(event.producers).toMatchObject([
      { service: { name: 'checkout' }, evidence: 'observed', activeVersions: [1] },
    ]);
    expect(
      (await api.admin('GET', '/v1/events/order.created/consumers?evidence=observed')).body.data,
    ).toEqual([]);
    expect((await api.admin('GET', '/v1/events/order.created/producers')).body.data).toHaveLength(1);
    expect((await api.admin('GET', '/v1/events/cart.closed')).body).toMatchObject({
      schema: null,
      versions: [],
      consumers: [{}],
    });
    expect((await api.admin('GET', '/v1/events/never.seen')).status).toBe(404);
    expect(
      (await api.admin('GET', '/v1/events')).body.data.map((e: { name: string; schema: unknown }) => [
        e.name,
        e.schema !== null,
      ]),
    ).toEqual([
      ['order.created', true],
      ['cart.closed', false],
    ]);
  });

  it('analyses impact', async () => {
    const report = (
      await api.admin('POST', '/v1/events/order.created/impact-analysis', {
        source: objectSchema({ order_id: 'integer', total: 'number' }),
      })
    ).body;
    expect(report).toMatchObject({ status: 'breaking', affected: { consumers: 1 }, proposedVersion: null });
    expect(
      (await api.admin('POST', '/v1/events/order.created/impact-analysis', { version: 2 })).body.status,
    ).toBe('no_structural_impact_found');
  });

  it('manages services, declarations, environments and history', async () => {
    expect((await api.admin('POST', '/v1/services', { name: 'billing', description: 'Bills' })).status).toBe(
      200,
    );
    expect((await api.admin('GET', '/v1/services?application=finance')).body.data).toHaveLength(1);
    expect((await api.admin('GET', '/v1/services/checkout')).body.origin).toBe('observed');
    expect((await api.admin('GET', '/v1/services/billing/dependencies')).body.data).toHaveLength(1);
    expect((await api.admin('PUT', '/v1/environments/perf', { kind: 'test' })).status).toBe(200);
    expect((await api.admin('GET', '/v1/environments')).body.data).toHaveLength(4);
    expect((await api.admin('GET', '/v1/usage?service=checkout')).body.data).toHaveLength(2);
    expect(
      (
        await api.admin(
          'DELETE',
          '/v1/services/billing/dependencies?environment=production&event=order.created&role=consumer',
        )
      ).status,
    ).toBe(204);
    expect((await api.admin('DELETE', '/v1/services/billing')).status).toBe(204);
    expect((await api.admin('GET', '/v1/services/billing')).status).toBe(404);
  });

  it('serves the graph and its insights', async () => {
    const graph = (await api.admin('GET', '/v1/graph?include=version,environment&namespace=default')).body;
    expect(graph.nodes.map((n: { type: string }) => n.type)).toEqual(
      expect.arrayContaining(['service', 'event', 'version', 'environment']),
    );
    expect((await api.admin('GET', '/v1/graph/insights')).body).toMatchObject({
      outdatedServices: { total: 1, data: [{ service: 'checkout', versionsBehind: 1 }] },
      unregisteredEvents: { data: [{ name: 'cart.closed' }] },
      eventsWithoutProducers: { data: [{ name: 'cart.closed' }] },
      cycles: { total: 0 },
    });
  });
});

describe('validation', () => {
  beforeEach(() => register('order.created', V1));

  it('distinguishes the outcomes', async () => {
    const validate = (payload: unknown, extra: object = {}, name = 'order.created') =>
      api.admin('POST', `/v1/schemas/${name}/validate`, { payload, ...extra });
    expect((await validate({ order_id: 'a', total: 1 })).body).toMatchObject({
      outcome: 'valid',
      valid: true,
    });
    expect((await validate({ order_id: 1 })).body).toMatchObject({
      outcome: 'invalid_payload',
      errors: [{ path: expect.any(String) }, {}],
    });
    expect((await validate({}, {}, 'no.such')).body).toMatchObject({
      outcome: 'unknown_schema',
      schema: null,
    });
    expect(
      (await validate({ order_id: 'a', total: 1, x: 1 }, { settings: { strictness: 'strict' } })).body.errors,
    ).toMatchObject([{ code: 'unknown_field', path: 'x' }]);
    expect(
      (
        await validate(
          { order_id: 'a', total: 1 },
          { metadata: { values: { id: '1' }, required: ['id', 'source'] } },
        )
      ).body.metadataErrors,
    ).toMatchObject([{ path: '@metadata.source' }]);
  });

  it('validates batches and records counts', async () => {
    const { body } = await api.admin('POST', '/v1/validate', {
      items: [
        { event: 'order.created', payload: { order_id: 'a', total: 1 } },
        { event: 'order.created', payload: {} },
        { event: 'x.y', payload: {} },
      ],
    });
    expect(body.summary).toMatchObject({ total: 3, valid: 1, outcomes: { unknown_schema: 1 } });
    expect((await api.admin('GET', '/v1/validation-history')).body.data).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'valid', count: 1 }),
        expect.objectContaining({ outcome: 'invalid_payload', count: 1 }),
      ]),
    );
    const { schemaId } = (await api.admin('GET', '/v1/validation-history')).body.data[0];
    expect(
      (
        await api.admin('POST', '/v1/validation-reports', {
          items: [{ schemaId, version: 1, outcome: 'valid', count: 41 }],
        })
      ).status,
    ).toBe(204);
    expect((await api.admin('GET', `/v1/validation-history?schemaId=${schemaId}`)).body.data).toMatchObject(
      expect.arrayContaining([expect.objectContaining({ outcome: 'valid', count: 42 })]),
    );
  });

  it('streams results line by line', async () => {
    const lines = [{ order_id: 'a', total: 1 }, { order_id: 2 }, 'broken']
      .map((l) => (l === 'broken' ? '{oops' : JSON.stringify(l)))
      .join('\n');
    const send = (query: string, body: string) =>
      api.call(api.acme.keys.viewer, 'POST', `/v1/validate/stream?${query}`, body, {
        'content-type': 'application/x-ndjson',
      });
    const rows = (await send('event=order.created', lines)).text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(rows).toMatchObject([
      { line: 1, valid: true },
      { line: 2, valid: false, errors: [{}, {}] },
      { line: 3, valid: false },
      { summary: { total: 3, valid: 1, invalid: 2 } },
    ]);
    const mixed = await send(
      'include=invalid',
      [{ event: 'order.created', payload: { order_id: 'a', total: 1 } }, { event: 'q.r', payload: 1 }, 5]
        .map((l) => JSON.stringify(l))
        .join('\n'),
    );
    expect(
      mixed.text
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)),
    ).toMatchObject([{ outcome: 'unknown_schema', event: 'q.r' }, { line: 3 }, { summary: { valid: 1 } }]);
    expect((await api.admin('POST', '/v1/validate/stream', {})).status).toBe(400);
  });

  it('notices new versions and deprecations shortly after', async () => {
    const validate = async () =>
      (
        await api.admin('POST', '/v1/schemas/order.created/validate', {
          payload: { order_id: 'a', total: 1 },
        })
      ).body.schema.version;
    expect(await validate()).toBe(1);
    await register('order.created', V2);
    await expect.poll(validate, { timeout: 8000, interval: 500 }).toBe(2);
  }, 12_000);

  it('refuses patterns that could stall the server, and runs others in linear time', async () => {
    const withPattern = (pattern: string) =>
      JSON.stringify({ type: 'object', properties: { a: { type: 'string', pattern } } });
    expect((await register('p.one', withPattern('(?=a)b'))).status).toBe(422);
    expect((await register('p.two', withPattern('^(a+)+$'))).status).toBe(201);
    const started = performance.now();
    const { body } = await api.admin('POST', '/v1/schemas/p.two/validate', {
      payload: { a: `${'a'.repeat(50_000)}!` },
    });
    expect(body.outcome).toBe('invalid_payload');
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('organisation', () => {
  it('manages settings, members, keys and policies', async () => {
    expect((await api.admin('GET', '/v1/me')).body).toMatchObject({
      organisation: { slug: 'acme' },
      role: 'admin',
    });
    expect(
      (await api.admin('PATCH', '/v1/organisation', { staleAfterHours: 24 })).body.settings,
    ).toMatchObject({ staleAfterHours: 24, allowSelfApproval: false });
    expect((await api.admin('PATCH', '/v1/organisation', { failingErrorRate: 5 })).status).toBe(400);
    const member = (
      await api.admin('PUT', '/v1/members', { email: 'ada@example.com', name: 'Ada', role: 'developer' })
    ).body;
    const created = (
      await api.admin('POST', '/v1/api-keys', { name: 'ada laptop', role: 'admin', userId: member.id })
    ).body;
    expect((await api.call(created.secret, 'GET', '/v1/me')).body.role).toBe('developer');
    expect((await api.admin('GET', '/v1/api-keys')).text).not.toContain(created.secret);
    expect((await api.admin('DELETE', `/v1/members/${member.id}`)).status).toBe(204);
    expect((await api.call(created.secret, 'GET', '/v1/me')).status).toBe(401);
    const other = (await api.admin('POST', '/v1/api-keys', { name: 'temp', role: 'viewer' })).body;
    expect((await api.admin('DELETE', `/v1/api-keys/${other.key.id}`)).status).toBe(204);
    expect((await api.call(other.secret, 'GET', '/v1/schemas')).status).toBe(401);

    expect((await api.admin('GET', '/v1/policy-types')).body.data.length).toBeGreaterThan(8);
    expect(
      (
        await api.admin('PUT', '/v1/policies/names', {
          type: 'naming_convention',
          config: { pattern: '^[a-z.]+$' },
        })
      ).status,
    ).toBe(200);
    expect((await register('Order.Created', V1)).body.error.code).toBe('GOVERNANCE_VIOLATION');
    expect((await api.admin('GET', '/v1/policies')).body.data).toHaveLength(1);
    expect((await api.admin('DELETE', '/v1/policies/names')).status).toBe(204);
    expect((await api.admin('GET', '/v1/overview?days=7')).body).toMatchObject({ periodDays: 7 });
    const audit = (await api.admin('GET', '/v1/audit-log?limit=3')).body;
    expect(audit.data[0].action).toBe('policy.deleted');
    expect(
      (await api.admin('GET', `/v1/audit-log?limit=3&cursor=${audit.nextCursor}`)).body.data,
    ).toHaveLength(3);
  });
});

describe('dashboard files', () => {
  it('serves pages, and lets browsers keep only files whose name changes with their content', async () => {
    // A folder of that name above the dashboard must not make a difference.
    const folder = join(mkdtempSync(join(tmpdir(), 'dashboard-')), 'assets', 'dashboard');
    mkdirSync(join(folder, 'assets'), { recursive: true });
    writeFileSync(join(folder, 'index.html'), '<title>Dashboard</title>');
    writeFileSync(join(folder, 'assets', 'main-abc.js'), 'export {}');
    writeFileSync(join(folder, 'assets', 'main-abc.js.gz'), gzipSync('export {}'));
    const { app } = await createApi({ dashboardDir: folder });
    const get = (url: string, headers: Record<string, string> = { accept: 'text/html' }) =>
      app.inject({ method: 'GET', url, headers });

    for (const url of ['/', '/index.html', '/events/commerce/order.created?tab=usage']) {
      const page = await get(url);
      expect(page.body, url).toBe('<title>Dashboard</title>');
      expect(page.headers['cache-control'], url).toBe('no-cache');
    }
    const script = await get('/assets/main-abc.js');
    expect(script.body).toBe('export {}');
    expect(script.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const compressed = await get('/assets/main-abc.js', { 'accept-encoding': 'gzip' });
    expect(compressed.headers['content-encoding']).toBe('gzip');
    for (const url of ['/assets/main-old.js', '/v1/nothing', '/../package.json', '/%2e%2e/package.json'])
      expect((await get(url, { accept: 'application/json' })).statusCode, url).toBe(404);
    expect((await get('/assets/main-old.js')).statusCode).toBe(404);
    expect((await get('/v1/nothing')).statusCode).toBe(404);
    await app.close();
  });

  it('does not start without the dashboard it was told to serve', async () => {
    await expect(createApi({ dashboardDir: '/nowhere' })).rejects.toThrow('no dashboard in /nowhere');
  });
});
