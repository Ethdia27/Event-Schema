import { Validator } from '@seriousme/openapi-schema-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, createApi } from '../../../tests/support/api.js';
import { objectSchema } from '../../../tests/support/registry.js';

const MARK = 'acmesecret';
interface Route {
  method: string;
  path: string;
}

describe('security', () => {
  let api: Api;
  let routes: Route[];
  let ids: Record<string, string>;

  beforeAll(async () => {
    api = await createApi({ failuresPerMinute: 100_000 });
    const document = api.app.swagger() as { paths: Record<string, Record<string, unknown>> };
    routes = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => ({ method: method.toUpperCase(), path })),
    );
    // One record of every kind in the first organisation, all carrying a recognisable word.
    const { admin } = api;
    const source = objectSchema({ [`${MARK}_id`]: 'string' });
    const schema = (
      await admin('POST', '/v1/schemas', {
        event: `${MARK}/${MARK}.created`,
        source,
        owner: MARK,
        description: MARK,
      })
    ).body.schema;
    await admin('PUT', '/v1/policies/review', {
      type: 'breaking_changes',
      enforcement: 'require_approval',
      description: MARK,
    });
    const pending = (
      await admin('POST', `/v1/schemas/${schema.id}/versions`, {
        source: objectSchema({ [`${MARK}_id`]: 'string', extra: 'string' }),
      })
    ).body;
    const service = (await admin('POST', '/v1/services', { name: `${MARK}-service` })).body;
    await admin('POST', `/v1/services/${service.name}/dependencies`, {
      environment: 'production',
      dependencies: [{ event: `${MARK}/${MARK}.created`, role: 'consumer' }],
    });
    await admin('POST', '/v1/usage', {
      service: service.name,
      environment: 'production',
      items: [{ event: `${MARK}/${MARK}.created`, role: 'producer', version: 1, messageCount: 5 }],
    });
    await admin('POST', `/v1/schemas/${schema.id}/validate`, { payload: {} });
    const member = (
      await admin('PUT', '/v1/members', { email: `${MARK}@example.com`, name: MARK, role: 'viewer' })
    ).body;
    const key = (await admin('POST', '/v1/api-keys', { name: MARK, role: 'viewer' })).body.key;
    ids = {
      schema: schema.id,
      approval: pending.approval.id,
      service: service.id,
      member: member.id,
      key: key.id,
    };
  });
  afterAll(() => api.app.close());

  const fill = (path: string, id: string): string =>
    path
      .replace('{version}', '1')
      .replace('{language}', 'typescript')
      .replace('{id}', encodeURIComponent(id))
      .replace('{name}', encodeURIComponent(`${MARK}/${MARK}.created`));
  const targets = (path: string): string[] =>
    path.includes('{id}') ? [...Object.values(ids), `${MARK}/${MARK}.created`, `${MARK}-service`] : [''];
  const BODIES: Record<string, unknown> = {
    'POST /v1/schemas/{id}/versions': { source: objectSchema({ a: 'string' }) },
    'POST /v1/schemas/{id}/validate': { payload: {} },
    'POST /v1/schemas/{id}/compatibility': {},
    'PATCH /v1/schemas/{id}': { description: 'x' },
    'POST /v1/services/{id}/dependencies': { environment: 'production', dependencies: [] },
  };

  it('documents a route for every part of the API', () => {
    expect(routes.length).toBeGreaterThan(55);
  });

  it('answers nothing under /v1 without a valid key', async () => {
    for (const { method, path } of routes.filter((r) => r.path.startsWith('/v1'))) {
      for (const key of [null, 'es_live_wrong']) {
        const { status, body } = await api.call(key, method, fill(path, 'x'), undefined, {
          'x-forwarded-for': '10.0.0.1',
        });
        expect([401, 429], `${method} ${path}`).toContain(status);
        expect(['UNAUTHENTICATED', 'RATE_LIMITED']).toContain(body.error.code);
      }
    }
  });

  it('never shows one organisation anything of another, on any route', async () => {
    const before = await api.registry
      .for({
        organisationId: api.acme.organisationId,
        role: 'admin',
        actor: { type: 'system', id: 't', name: 't' },
      })
      .schemas.version(ids.schema!, 1);
    let requests = 0;
    // Reads come first, while the second organisation is still empty.
    const ordered = routes
      .filter((r) => r.path.startsWith('/v1'))
      .sort((a, b) => Number(a.method !== 'GET') - Number(b.method !== 'GET'));
    for (const { method, path } of ordered) {
      for (const id of targets(path)) {
        const url = fill(path, id);
        const query = path.endsWith('/diff')
          ? '?from=1&to=2'
          : method === 'DELETE' && path.endsWith('/dependencies')
            ? `?environment=production&event=${MARK}.created&role=consumer`
            : '';
        const body =
          method === 'GET' || method === 'DELETE' ? undefined : (BODIES[`${method} ${path}`] ?? {});
        const response = await api.call(api.rival.keys.admin, method, url + query, body);
        requests++;
        const label = `${method} ${url} -> ${response.status}`;
        expect(response.status, label).toBeLessThan(500);
        // The name that was asked for may be repeated, but nothing that belongs to the other side.
        const answer = response.text
          .replaceAll(id, '')
          .replaceAll(`${MARK}/${MARK}.created`, '')
          .replaceAll(`${MARK}.created`, '');
        expect(answer, label).not.toContain(MARK);
        for (const other of Object.values(ids))
          if (other !== id) expect(response.text, label).not.toContain(other);
        // Declaring dependencies creates services by name, and other ids are ordinary names there.
        const createsByName = method === 'POST' && path.endsWith('/dependencies') && !id.startsWith('svc_');
        if (/\{id\}/.test(path) && id.includes('_01') && !path.endsWith('/validate') && !createsByName)
          expect(response.status, label).toBeGreaterThanOrEqual(400);
      }
    }
    expect(requests).toBeGreaterThan(200);
    const after = await api.registry
      .for({
        organisationId: api.acme.organisationId,
        role: 'admin',
        actor: { type: 'system', id: 't', name: 't' },
      })
      .schemas.version(ids.schema!, 1);
    expect(after).toEqual(before);
    expect((await api.admin('GET', '/v1/members')).body.data).toHaveLength(1);
    expect((await api.admin('GET', `/v1/approvals?state=pending`)).body.data).toHaveLength(1);
  });

  it('does not tell an organisation what others know about a person', async () => {
    const email = `${MARK}@example.com`;
    const start = new Date().toISOString();
    const { status, body } = await api.call(api.rival.keys.admin, 'PUT', '/v1/members', {
      email,
      role: 'viewer',
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ email, name: email, role: 'viewer' });
    expect(body.id).not.toBe(ids.member);
    expect(body.createdAt >= start).toBe(true);
    expect((await api.admin('GET', '/v1/members')).body.data).toMatchObject([{ id: ids.member, name: MARK }]);
  });

  it('gives each role only its rights', async () => {
    const source = objectSchema({ a: 'string' });
    const matrix: Array<[string, string, unknown, string]> = [
      ['GET', '/v1/schemas', undefined, 'viewer'],
      ['POST', '/v1/schemas/propose', { event: 'r.a', source }, 'viewer'],
      ['POST', '/v1/usage', { service: 'r', environment: 'production', items: [] }, 'reporter'],
      ['POST', '/v1/services', { name: 'r' }, 'reporter'],
      ['POST', '/v1/schemas', { event: 'r.b', source }, 'developer'],
      ['PUT', '/v1/namespaces/r', {}, 'maintainer'],
      ['PUT', '/v1/environments/r', { kind: 'test' }, 'maintainer'],
      ['GET', '/v1/audit-log', undefined, 'maintainer'],
      ['POST', '/v1/schemas/r.b/deprecate', {}, 'maintainer'],
      ['DELETE', '/v1/schemas/r.b', undefined, 'maintainer'],
      ['PUT', '/v1/policies/r', { type: 'require_owner', enforcement: 'off' }, 'admin'],
      ['PATCH', '/v1/organisation', { staleAfterHours: 100 }, 'admin'],
      ['GET', '/v1/api-keys', undefined, 'admin'],
      ['POST', '/v1/api-keys', { name: 'r', role: 'viewer' }, 'admin'],
      ['PUT', '/v1/members', { email: 'r@example.com', role: 'viewer' }, 'admin'],
    ];
    const roles = ['viewer', 'reporter', 'developer', 'maintainer', 'admin'] as const;
    for (const [method, url, body, minimum] of matrix) {
      for (const role of roles) {
        const { status } = await api.call(api.rival.keys[role], method, url, body);
        const allowed = roles.indexOf(role) >= roles.indexOf(minimum as (typeof roles)[number]);
        if (allowed) expect([200, 201, 204, 404, 409], `${role} ${method} ${url}`).toContain(status);
        else expect(status, `${role} ${method} ${url}`).toBe(403);
      }
    }
  });
});

describe('protection of the server', () => {
  it('limits requests per key, and failed sign-ins per address', async () => {
    const api = await createApi({ requestsPerMinute: 5, failuresPerMinute: 3 });
    const get = (key: string) => api.call(key, 'GET', '/v1/schemas');
    for (let i = 0; i < 5; i++) expect((await get(api.acme.keys.viewer)).status).toBe(200);
    const limited = await get(api.acme.keys.viewer);
    expect(limited).toMatchObject({ status: 429, body: { error: { code: 'RATE_LIMITED' } } });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Others are not affected.
    expect((await get(api.rival.keys.viewer)).status).toBe(200);
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await get('es_live_guess')).status);
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses.at(-1)).toBe(429);
    // A key that worked before still works from the same address.
    expect((await get(api.rival.keys.viewer)).status).toBe(200);
    expect((await get(api.rival.keys.admin)).status).toBe(429);
    await api.app.close();
  });

  it('answers malformed requests with one error format', async () => {
    const api = await createApi({ bodyLimit: 2000 });
    const { admin } = api;
    const cases: Array<[number, Promise<{ status: number; body: any }>]> = [
      [400, admin('POST', '/v1/schemas', '{"event":')],
      [400, admin('POST', '/v1/schemas', {})],
      [400, admin('GET', '/v1/schemas?limit=0')],
      [400, admin('GET', '/v1/schemas?cursor=!!')],
      [413, admin('POST', '/v1/schemas', { event: 'a.b', source: 'x'.repeat(3000) })],
      [422, admin('POST', '/v1/schemas', { event: 'a.b', format: 'avro', source: '{"type":"record"}' })],
      [422, admin('POST', '/v1/schemas', { event: 'a.b', format: 'thrift', source: 'x' })],
      [404, admin('GET', '/v1/nothing')],
      [400, api.call(api.acme.keys.admin, 'POST', '/v1/schemas', 'a=b', { 'content-type': 'text/csv' })],
    ];
    for (const [status, promise] of cases) {
      const response = await promise;
      expect(response.body.error, JSON.stringify(response.body)).toMatchObject({
        code: expect.any(String),
        message: expect.any(String),
        requestId: expect.any(String),
      });
      expect(response.status).toBe(status);
    }
    await api.app.close();
  });

  it('hides internal errors but logs them', async () => {
    const lines: string[] = [];
    const api = await createApi({
      logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } },
    });
    api.registry.engines.store.transaction = async () => {
      throw new Error('password=hunter2 in connection string');
    };
    const { status, text } = await api.admin('GET', '/v1/schemas');
    expect(status).toBe(500);
    expect(text).not.toContain('hunter2');
    expect(lines.join('')).toContain('hunter2');
    expect(lines.join('')).not.toContain(api.acme.keys.admin);
    await api.app.close();
  });

  it('reports health, readiness, headers and documentation', async () => {
    const api = await createApi();
    expect((await api.call(null, 'GET', '/healthz')).body.status).toBe('ok');
    expect((await api.call(null, 'GET', '/readyz')).status).toBe(200);
    api.registry.engines.store.ping = async () => {
      throw new Error('down');
    };
    expect((await api.call(null, 'GET', '/readyz')).status).toBe(503);
    const response = await api.call(null, 'GET', '/healthz', undefined, { 'x-request-id': 'abc-1' });
    expect(response.headers).toMatchObject({ 'x-request-id': 'abc-1', 'x-content-type-options': 'nosniff' });
    expect(
      (await api.call(null, 'GET', '/healthz', undefined, { 'x-request-id': 'bad id\t' })).headers[
        'x-request-id'
      ],
    ).not.toContain('bad');
    const document = (await api.call(null, 'GET', '/openapi.json')).body;
    expect(document.components.schemas.CompatibilityReport).toBeDefined();
    expect(await new Validator().validate(document)).toMatchObject({ valid: true });
    const operations = Object.values(
      document.paths as Record<string, Record<string, { summary?: string; tags?: string[] }>>,
    ).flatMap((path) => Object.values(path));
    for (const operation of operations)
      expect(operation).toMatchObject({ summary: expect.any(String), tags: [expect.any(String)] });
    expect((await api.call(null, 'GET', '/docs/')).status).toBe(200);
    await api.app.close();
  });
});
