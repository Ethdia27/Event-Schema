import { EventSchemaClient, EventSchemaError, paginate, UsageReporter } from '@eventschema/sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startApi } from '../../../tests/support/api.js';
import { objectSchema } from '../../../tests/support/registry.js';

const V1 = objectSchema({ order_id: 'string', total: 'number' });
const V2 = objectSchema({ order_id: 'string', total: 'number', 'note?': 'string' });
const BREAKING = objectSchema({ order_id: 'integer', total: 'number' });

let api: Awaited<ReturnType<typeof startApi>>;
let client: EventSchemaClient;
beforeAll(async () => {
  api = await startApi();
  client = new EventSchemaClient({ baseUrl: `${api.url}/`, apiKey: api.acme.keys.admin });
});
afterAll(() => api.app.close());

describe('EventSchemaClient', () => {
  it('works with schemas', async () => {
    const first = await client.schemas.register({
      event: 'commerce/order.created',
      source: V1,
      owner: 'checkout',
      description: 'An order',
    });
    expect(first).toMatchObject({ created: true, version: { version: 1 } });
    expect((await client.schemas.register({ event: 'commerce/order.created', source: V1 })).created).toBe(
      false,
    );
    expect(
      (await client.schemas.submitVersion('commerce/order.created', { source: V2 })).version.version,
    ).toBe(2);
    expect(
      (await client.schemas.propose({ event: 'commerce/order.created', source: BREAKING })).outcome,
    ).toBe('would_be_rejected');
    expect((await client.schemas.get(first.schema.id)).latestVersion).toBe(2);
    expect((await client.schemas.list({ text: 'checkout' })).data).toHaveLength(1);
    expect((await client.schemas.version('order.created')).fields).toHaveLength(3);
    expect((await client.schemas.versions('order.created')).data).toHaveLength(2);
    expect((await client.schemas.diff('order.created', 1, 2)).changes).toHaveLength(1);
    expect((await client.schemas.checkCompatibility('order.created', { source: BREAKING })).compatible).toBe(
      false,
    );
    expect((await client.schemas.checks('order.created')).data.length).toBeGreaterThan(0);
    expect((await client.schemas.inspect({ source: V1 })).format).toBe('json-schema');
    expect((await client.schemas.generate('order.created', 'typescript')).files[0]!.content).toContain(
      'interface',
    );
    expect((await client.schemas.update('order.created', { tags: ['core'] })).tags).toEqual(['core']);
    expect((await client.schemas.deprecateVersion('order.created', 1, { message: 'old' })).state).toBe(
      'deprecated',
    );
    expect((await client.schemas.restoreVersion('order.created', 1)).state).toBe('published');
    expect((await client.schemas.saveNamespace('commerce', { owner: 'shop' })).owner).toBe('shop');
    expect(await client.schemas.namespaces()).toHaveLength(2);
  });

  it('follows pages', async () => {
    for (const name of ['p.a', 'p.b', 'p.c']) await client.schemas.register({ event: name, source: V1 });
    const names: string[] = [];
    for await (const schema of paginate((page) => client.schemas.list({ ...page, limit: 1 })))
      names.push(schema.name);
    expect(names).toEqual(expect.arrayContaining(['order.created', 'p.a', 'p.b', 'p.c']));
  });

  it('works with services, usage and impact', async () => {
    expect((await client.services.save({ name: 'billing' })).created).toBe(true);
    expect(await client.services.save({ name: 'billing', owner: 'fin' })).toMatchObject({
      created: false,
      service: { owner: 'fin' },
    });
    await client.services.declare('billing', 'production', [
      { event: 'order.created', role: 'consumer', version: 2 },
    ]);
    const usage = client.usage({ service: 'checkout', environment: 'production', application: 'shop' });
    for (let i = 0; i < 5; i++) usage.produced('order.created', 2);
    usage.record({ event: 'order.created', role: 'consumer', count: 3, errors: 1 });
    await usage.close();
    const event = await client.events.get('order.created');
    expect(event.producers).toMatchObject([
      { service: { name: 'checkout', application: 'shop' }, evidence: 'observed', activeVersions: [2] },
    ]);
    expect(await client.events.consumers('order.created', { evidence: 'declared' })).toHaveLength(1);
    expect(await client.services.dependencies({ service: 'checkout' })).toHaveLength(2);
    expect(await client.services.dependencies({ event: 'order.created', role: 'consumer' })).toHaveLength(2);
    expect((await client.events.impact('order.created', { source: BREAKING })).status).toBe('breaking');
    expect((await client.services.graph({ include: ['environment'] })).nodes.length).toBeGreaterThan(3);
    expect((await client.services.insights()).unregisteredEvents.total).toBe(0);
    expect(await client.services.usageHistory({ service: 'checkout' })).toHaveLength(2);
    expect(await client.services.usageByDay({ service: 'checkout' })).toMatchObject([
      { role: 'consumer', messageCount: 3, errorCount: 1 },
      { role: 'producer', messageCount: 5 },
    ]);
    expect(await client.services.usageTotals({ service: 'checkout' })).toMatchObject([
      { service: 'checkout', role: 'consumer' },
      { service: 'checkout', role: 'producer', event: 'order.created' },
    ]);
    await client.services.withdraw('billing', 'production', { event: 'order.created', role: 'consumer' });
    await client.services.delete('billing');
    expect((await client.services.list()).data).toHaveLength(1);
  });

  it('works with the organisation', async () => {
    expect((await client.organisation.me()).role).toBe('admin');
    await client.organisation.savePolicy({
      name: 'review',
      type: 'breaking_changes',
      enforcement: 'require_approval',
    });
    const { approval } = await client.schemas.submitVersion('order.created', { source: BREAKING });
    expect((await client.schemas.approvals({ state: 'pending' })).data).toHaveLength(1);
    expect((await client.schemas.decide(approval!.id, 'reject', 'no')).state).toBe('rejected');
    await client.organisation.deletePolicy('review');
    const { secret, key } = await client.organisation.createApiKey({ name: 'ci', role: 'viewer' });
    const viewer = new EventSchemaClient({ baseUrl: api.url, apiKey: secret });
    await expect(viewer.schemas.update('order.created', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await client.organisation.revokeApiKey(key.id);
    await expect(viewer.schemas.list()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await client.organisation.overview(7)).schemas.total).toBeGreaterThan(0);
    expect((await client.organisation.auditLog({ action: 'policy.deleted' })).data).toHaveLength(1);
  });

  it('passes on why something was refused', async () => {
    const error = await client.schemas
      .submitVersion('order.created', { source: BREAKING })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EventSchemaError);
    expect(error).toMatchObject({
      code: 'COMPATIBILITY_VIOLATION',
      hint: expect.any(String),
      details: { compatibility: { violations: [{ path: 'order_id' }] } },
    });
  });
});

describe('RemoteValidator', () => {
  it('validates locally, with one lookup, and reports counts', async () => {
    const fetchSpy = vi.fn(globalThis.fetch);
    const local = new EventSchemaClient({
      baseUrl: api.url,
      apiKey: api.acme.keys.reporter,
      fetch: fetchSpy,
    });
    const validator = local.validator();
    expect(await validator.preload([{ event: 'order.created' }, { event: 'missing.event' }])).toEqual([
      { event: 'missing.event' },
    ]);
    const before = fetchSpy.mock.calls.length;
    for (let i = 0; i < 100; i++)
      await validator.validate({ event: 'order.created' }, { order_id: 'a', total: i });
    expect(await validator.validate({ event: 'order.created' }, { order_id: 1 })).toMatchObject({
      outcome: 'invalid_payload',
      schema: { version: 2 },
    });
    expect(fetchSpy.mock.calls.length).toBe(before);
    await validator.close();
    const { id } = await client.schemas.get('order.created');
    expect(await client.organisation.validationByDay({ schemaId: id })).toMatchObject(
      expect.arrayContaining([expect.objectContaining({ outcome: 'invalid_payload', count: 1 })]),
    );
    expect(await client.organisation.validationHistory({ schemaId: id })).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'valid', count: 100 }),
        expect.objectContaining({ outcome: 'invalid_payload', count: 1 }),
      ]),
    );
    expect((await client.validate('order.created', { order_id: 1 })).valid).toBe(false);
    expect((await client.validateBatch([{ event: 'order.created', payload: {} }])).summary.invalid).toBe(1);
  });

  it('keeps working while the registry is away, but only with schemas it knows', async () => {
    let isDown = false;
    const flaky: typeof fetch = async (...args) => {
      if (isDown) throw new TypeError('fetch failed');
      return fetch(...args);
    };
    const local = new EventSchemaClient({
      baseUrl: api.url,
      apiKey: api.acme.keys.viewer,
      fetch: flaky,
      retries: 0,
    });
    const validator = local.validator({ ttlMs: 0, reportResults: false });
    expect((await validator.validate({ event: 'order.created' }, { order_id: 'a', total: 1 })).valid).toBe(
      true,
    );
    isDown = true;
    expect((await validator.validate({ event: 'order.created' }, { order_id: 'a', total: 1 })).valid).toBe(
      true,
    );
    await expect(validator.validate({ event: 'p.a' }, {})).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});

describe('requests', () => {
  const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers });
  const make = (responses: Array<Response | Error>, retries = 2) => {
    const send = vi.fn(async () => {
      const next = responses.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    return {
      send,
      client: new EventSchemaClient({
        baseUrl: 'https://registry.test',
        apiKey: 'k',
        fetch: send as unknown as typeof fetch,
        retries,
      }),
    };
  };

  it('repeats requests only where that is safe', async () => {
    const reading = make([new TypeError('reset'), answer(503), answer(200, { data: [], nextCursor: null })]);
    expect(await reading.client.schemas.list()).toEqual({ data: [], nextCursor: null });
    // The registry may have counted these messages already.
    const writing = make([new TypeError('reset')]);
    await expect(
      writing.client.services.reportUsage({ service: 'a', environment: 'b', items: [] }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(writing.send).toHaveBeenCalledTimes(1);
    const refused = make([answer(503), answer(200, { accepted: 0, rejected: [] })]);
    expect(
      (await refused.client.services.reportUsage({ service: 'a', environment: 'b', items: [] })).accepted,
    ).toBe(0);
    const limited = make([
      answer(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'retry-after': '60' }),
    ]);
    await expect(limited.client.schemas.list()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('explains answers that do not come from a registry', async () => {
    await expect(make([new Response('<html>', { status: 404 })]).client.schemas.list()).rejects.toThrow(
      /not in the way a registry does/,
    );
    expect(() => new EventSchemaClient({ baseUrl: 'nonsense', apiKey: 'k' })).toThrow(/not a valid address/);
    expect(() => EventSchemaClient.fromEnvironment({}, {})).toThrow(/EVENTSCHEMA_URL/);
  });

  it('gives up on a registry that does not answer', async () => {
    const hanging = new EventSchemaClient({
      baseUrl: 'https://registry.test',
      apiKey: 'k',
      timeoutMs: 50,
      retries: 0,
      fetch: ((_url: URL, init: RequestInit) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
        )) as unknown as typeof fetch,
    });
    await expect(hanging.schemas.list()).rejects.toThrow(/did not answer in time/);
  });
});

describe('UsageReporter', () => {
  it('keeps counts while the registry is away, and merges them', async () => {
    const reports: unknown[] = [];
    const errors: string[] = [];
    let isDown = true;
    const reporter = new UsageReporter(
      async (report) => {
        if (isDown) throw new Error('away');
        reports.push(report);
        return { accepted: report.items.length, rejected: [{ index: 0, reason: 'odd' }] };
      },
      { service: 's', environment: 'e', onError: (e) => errors.push(e.message), now: () => 0 },
    );
    reporter.consumed('a.b', 1);
    await reporter.flush();
    reporter.consumed('a.b', 1, 2);
    reporter.consumed('a.b');
    isDown = false;
    await reporter.close();
    expect(reports).toMatchObject([
      {
        service: 's',
        items: [
          { event: 'a.b', version: 1, messageCount: 3, at: '1970-01-01T00:00:00.000Z' },
          { version: null, messageCount: 1 },
        ],
      },
    ]);
    expect(errors).toEqual(['away', 'The registry did not accept 1 usage counts: odd']);
  });
});
