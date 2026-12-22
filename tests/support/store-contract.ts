import { createId, DEFAULT_SETTINGS, type SchemaRecord, type SchemaVersionRecord } from '@eventschema/core';
import type { RegistryStore } from '@eventschema/registry';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const NOW = '2026-03-01T10:15:00.000Z';

export function schemaRecord(name: string, extra: Partial<SchemaRecord> = {}): SchemaRecord {
  return {
    id: createId('sch'),
    namespace: 'default',
    name,
    format: 'json-schema',
    description: '',
    owner: null,
    compatibilityPolicy: 'BACKWARD',
    tags: [],
    metadata: {},
    status: 'active',
    latestVersion: null,
    createdBy: 'test',
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...extra,
  };
}

export function versionRecord(
  schemaId: string,
  version: number,
  extra: Partial<SchemaVersionRecord> = {},
): SchemaVersionRecord {
  return {
    id: createId('ver'),
    schemaId,
    version,
    state: 'published',
    source: '{}',
    formatOptions: {},
    fingerprint: `f${version}`,
    changelog: '',
    createdBy: 'test',
    createdAt: NOW,
    publishedAt: NOW,
    deprecation: null,
    ...extra,
  };
}

/** Behaviour that every storage backend must share. */
export function describeStore(name: string, open: () => Promise<RegistryStore>): void {
  describe(`${name}: storage contract`, () => {
    let store: RegistryStore;
    let org: string;

    const seed = async (slug: string): Promise<string> => {
      const id = createId('org');
      await store.system.createOrganisation({
        id,
        slug: `${slug}-${id.slice(-8)}`,
        name: slug,
        settings: DEFAULT_SETTINGS,
        createdAt: NOW,
      });
      await store.transaction(id, async (s) => {
        const project = await s.projects.insert({
          id: createId('prj'),
          slug: 'default',
          name: 'Default',
          description: '',
          createdAt: NOW,
        });
        await s.namespaces.insert({
          id: createId('ns'),
          projectId: project.id,
          name: 'default',
          description: '',
          owner: null,
          compatibilityPolicy: null,
          createdAt: NOW,
        });
        for (const event of ['a.b', 'c.d', 'e.f']) {
          await s.events.insert({ id: createId('evt'), namespace: 'default', name: event, createdAt: NOW });
        }
        await s.environments.insert({
          id: createId('env'),
          name: 'production',
          kind: 'production',
          createdAt: NOW,
        });
      });
      return id;
    };

    beforeAll(async () => {
      store = await open();
    });
    afterAll(() => store.close());
    beforeEach(async () => {
      org = await seed('acme');
    });

    it('returns records exactly as they were stored', async () => {
      const schema = schemaRecord('a.b', {
        description: 'Ünïcode "quotes" \\ and 🚚',
        owner: 'team',
        tags: ['x', 'y'],
        metadata: { nested: { list: [1, null, 'a'] } },
        latestVersion: 1,
      });
      const version = versionRecord(schema.id, 1, {
        source: '{ "a" :  1 }\n',
        formatOptions: { messageType: 'x.Y' },
        state: 'deprecated',
        deprecation: {
          message: 'm',
          migrationPlan: null,
          replacementVersion: 2,
          sunsetAt: NOW,
          deprecatedAt: NOW,
          deprecatedBy: 'me',
        },
      });
      await store.transaction(org, async (s) => {
        expect(await s.schemas.insert(schema)).toEqual(schema);
        expect(await s.versions.insert(version)).toEqual(version);
      });
      await store.transaction(org, async (s) => {
        expect(await s.schemas.get(schema.id)).toEqual(schema);
        expect(await s.versions.find({ schemaId: schema.id, version: 1 })).toEqual(version);
      });
    });

    it('undoes everything when a transaction fails', async () => {
      const schema = schemaRecord('a.b');
      await store.transaction(org, (s) => s.schemas.insert(schema));
      await expect(
        store.transaction(org, async (s) => {
          await s.schemas.update(schema.id, { description: 'changed' });
          await s.schemas.insert(schemaRecord('c.d'));
          await s.updateOrganisation({ name: 'changed' });
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      await store.transaction(org, async (s) => {
        expect(await s.schemas.list()).toEqual([schema]);
        expect((await s.organisation()).name).toBe('acme');
      });
    });

    it('refuses duplicates with CONFLICT', async () => {
      await store.transaction(org, (s) => s.schemas.insert(schemaRecord('a.b')));
      await expect(
        store.transaction(org, (s) => s.schemas.insert(schemaRecord('a.b'))),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await store.transaction(org, async (s) => {
        const first = await s.services.insertIfAbsent(service('billing'));
        const second = await s.services.insertIfAbsent(service('billing'));
        expect(second).toEqual(first);
        expect(await s.services.count()).toBe(1);
      });
    });

    it('never changes the content of a stored version', async () => {
      const schema = schemaRecord('a.b');
      const version = versionRecord(schema.id, 1);
      await store.transaction(org, async (s) => {
        await s.schemas.insert(schema);
        await s.versions.insert(version);
      });
      for (const patch of [
        { source: 'other' },
        { fingerprint: 'other' },
        { formatOptions: { a: 'b' } },
        { version: 9 },
      ]) {
        await expect(
          store.transaction(org, (s) => s.versions.update(version.id, patch)),
        ).rejects.toMatchObject({ code: 'IMMUTABLE_VERSION' });
      }
      await store.transaction(org, async (s) => {
        expect(await s.versions.update(version.id, { state: 'deprecated' })).toMatchObject({
          state: 'deprecated',
          source: '{}',
        });
      });
    });

    it('lists by id in both directions, with filters, cursor and limit', async () => {
      await store.transaction(org, async (s) => {
        const ids: string[] = [];
        for (const n of ['one', 'two', 'three', 'four'])
          ids.push(
            (await s.services.insert(service(n, { application: n.length === 3 ? 'short' : null }))).id,
          );
        expect((await s.services.list()).map((x) => x.id)).toEqual(ids);
        expect((await s.services.list({ order: 'desc', limit: 2 })).map((x) => x.name)).toEqual([
          'four',
          'three',
        ]);
        expect((await s.services.list({ after: ids[1]!, limit: 1 })).map((x) => x.name)).toEqual(['three']);
        expect((await s.services.list({ order: 'desc', after: ids[1]! })).map((x) => x.name)).toEqual([
          'one',
        ]);
        expect((await s.services.list({ where: { application: 'short' } })).map((x) => x.name)).toEqual([
          'one',
          'two',
        ]);
        expect(await s.services.count({ application: null })).toBe(2);
        expect((await s.services.list({ where: { name: ['one', 'four'] } })).map((x) => x.name)).toEqual([
          'one',
          'four',
        ]);
        expect(await s.services.list({ where: { name: [] } })).toEqual([]);
        expect(await s.services.count({}, ids[1]!)).toBe(2);
        expect(await s.services.delete(ids[0]!)).toBe(true);
        expect(await s.services.delete(ids[0]!)).toBe(false);
        expect(await s.services.update(ids[0]!, { owner: 'x' })).toBeNull();
      });
    });

    it('searches schemas by words, filters and cursor', async () => {
      await store.transaction(org, async (s) => {
        await s.schemas.insert(
          schemaRecord('c.d', { description: 'Payment captured', tags: ['money', '100%_sure'] }),
        );
        await s.schemas.insert(schemaRecord('a.b', { owner: 'payments-team' }));
        await s.schemas.insert(schemaRecord('e.f', { status: 'deleted', description: 'payment' }));
        const search = async (query: object) =>
          (await s.searchSchemas({ limit: 10, ...query })).map((x) => x.name);
        expect(await search({})).toEqual(['a.b', 'c.d']);
        expect(await search({ text: 'PAYMENT' })).toEqual(['a.b', 'c.d']);
        expect(await search({ text: 'payment captured' })).toEqual(['c.d']);
        // Wildcards of the database must be taken literally.
        expect(await search({ text: '100%_sure' })).toEqual(['c.d']);
        expect(await search({ text: '%' })).toEqual(['c.d']);
        expect(await search({ text: 'a_b' })).toEqual([]);
        expect(await search({ tag: 'money' })).toEqual(['c.d']);
        expect(await search({ owner: 'payments-team' })).toEqual(['a.b']);
        expect(await search({ status: 'deleted' })).toEqual(['e.f']);
        const [first] = await s.searchSchemas({ limit: 1 });
        expect(await search({ after: { name: first!.name, id: first!.id } })).toEqual(['c.d']);
      });
    });

    it('adds up usage per dependency and per hour', async () => {
      await store.transaction(org, async (s) => {
        const { id: serviceId } = await s.services.insert(service('billing'));
        const base = {
          serviceId,
          namespace: 'default',
          event: 'a.b',
          role: 'consumer' as const,
          environment: 'production',
        };
        await s.recordUsage([
          { ...base, version: 1, messageCount: 5, errorCount: 1, at: '2026-03-01T10:15:00.000Z' },
          { ...base, version: 1, messageCount: 2, errorCount: 0, at: '2026-03-01T09:59:59.999Z' },
          { ...base, version: null, messageCount: 1, errorCount: 0, at: '2026-03-01T10:16:00.000Z' },
        ]);
        await s.recordUsage([
          { ...base, version: null, messageCount: 3, errorCount: 3, at: '2026-03-01T10:59:00.000Z' },
        ]);
        const seen = (await s.observations.list()).sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
        expect(seen).toMatchObject([
          {
            version: null,
            messageCount: 4,
            errorCount: 3,
            firstSeenAt: '2026-03-01T10:16:00.000Z',
            lastSeenAt: '2026-03-01T10:59:00.000Z',
          },
          {
            version: 1,
            messageCount: 7,
            errorCount: 1,
            firstSeenAt: '2026-03-01T09:59:59.999Z',
            lastSeenAt: '2026-03-01T10:15:00.000Z',
          },
        ]);
        const history = await s.usageHistory({ since: '2026-03-01T10:30:00.000Z' });
        expect(history.every((h) => h.bucket === '2026-03-01T10:00:00.000Z')).toBe(true);
        expect(history.map((h) => h.messageCount).sort()).toEqual([4, 5]);
        expect(
          await s.usageHistory({
            since: '2026-03-01T00:00:00.000Z',
            namespace: 'default',
            event: 'a.b',
            serviceId,
          }),
        ).toHaveLength(3);
        expect(
          await s.usageHistory({ since: '2026-03-01T00:00:00.000Z', namespace: 'default', event: 'c.d' }),
        ).toEqual([]);
        expect(await s.usageHistory({ since: '2026-03-01T00:00:00.000Z', limit: 1 })).toHaveLength(1);
      });
    });

    it('sums usage per day and per dependency', async () => {
      await store.transaction(org, async (s) => {
        const serviceId = (await s.services.insert(service('billing'))).id;
        const count = (
          at: string,
          role: 'producer' | 'consumer',
          version: number | null,
          messageCount: number,
        ) => ({
          serviceId,
          namespace: 'default',
          event: 'a.b',
          role,
          environment: 'production',
          version,
          messageCount,
          errorCount: 1,
          at,
        });
        await s.recordUsage([
          count('2026-03-01T23:59:00.000Z', 'consumer', 1, 10),
          count('2026-03-02T00:00:00.000Z', 'consumer', 1, 20),
          count('2026-03-02T05:00:00.000Z', 'consumer', null, 5),
          count('2026-03-02T05:00:00.000Z', 'producer', 1, 3_000_000_000),
        ]);
        const since = '2026-03-01T12:00:00.000Z';
        expect(await s.usageByDay({ since })).toEqual([
          { day: '2026-03-01', role: 'consumer', messageCount: 10, errorCount: 1 },
          { day: '2026-03-02', role: 'consumer', messageCount: 25, errorCount: 2 },
          { day: '2026-03-02', role: 'producer', messageCount: 3_000_000_000, errorCount: 1 },
        ]);
        const totals = await s.usageTotals({ since, serviceId });
        expect(totals).toHaveLength(3);
        expect(totals.find((t) => t.role === 'consumer' && t.version === 1)).toEqual({
          serviceId,
          namespace: 'default',
          event: 'a.b',
          role: 'consumer',
          environment: 'production',
          version: 1,
          messageCount: 30,
          errorCount: 2,
          lastBucket: '2026-03-02T00:00:00.000Z',
        });
        expect(await s.usageByDay({ since: '2026-03-02T06:00:00.000Z' })).toEqual([]);
        expect(await s.usageTotals({ since, namespace: 'default', event: 'c.d' })).toEqual([]);
      });
    });

    it('counts validation outcomes and removes them with a purged schema', async () => {
      const schema = schemaRecord('a.b');
      await store.transaction(org, async (s) => {
        await s.schemas.insert(schema);
        await s.versions.insert(versionRecord(schema.id, 1));
        const row = {
          bucket: '2026-03-01T10:15:00.000Z',
          schemaId: schema.id,
          version: 1,
          outcome: 'valid' as const,
          count: 2,
        };
        await s.recordValidation([row, { ...row, bucket: '2026-03-01T10:45:00.000Z', count: 3 }]);
        expect(await s.validationHistory({ since: '2026-03-01T10:59:00.000Z', schemaId: schema.id })).toEqual(
          [{ ...row, bucket: '2026-03-01T10:00:00.000Z', count: 5 }],
        );
        await s.recordValidation([
          { ...row, bucket: '2026-03-01T23:59:59.999Z', count: 10 },
          { ...row, bucket: '2026-03-02T00:00:00.000Z', count: 20 },
          { ...row, bucket: '2026-03-02T00:00:00.000Z', outcome: 'invalid_payload', count: 1 },
        ]);
        const since = '2026-03-01T00:00:00.000Z';
        expect(await s.validationByDay({ since, schemaId: schema.id })).toEqual([
          { day: '2026-03-01', outcome: 'valid', count: 15 },
          { day: '2026-03-02', outcome: 'invalid_payload', count: 1 },
          { day: '2026-03-02', outcome: 'valid', count: 20 },
        ]);
        expect(await s.validationByDay({ since, schemaId: 'sch_other' })).toEqual([]);
        expect(await s.validationHistory({ since, limit: 2 })).toHaveLength(2);
      });
      await expect(store.transaction(org, (s) => s.purgeSchema(schema.id))).rejects.toMatchObject({
        code: 'INVALID_STATE',
      });
      await store.transaction(org, async (s) => {
        await s.schemas.update(schema.id, { status: 'deleted', deletedAt: NOW });
        await s.purgeSchema(schema.id);
        expect(await s.versions.count()).toBe(0);
        expect(await s.validationHistory({ since: '2026-01-01T00:00:00.000Z' })).toEqual([]);
      });
    });

    it('gives simultaneous writers of one schema different version numbers', async () => {
      const schema = schemaRecord('a.b');
      await store.transaction(org, (s) => s.schemas.insert(schema));
      await Promise.all(
        Array.from({ length: 8 }, () =>
          store.transaction(org, async (s) => {
            await s.lockSchema(schema.id);
            const next = (await s.versions.count({ schemaId: schema.id })) + 1;
            await s.versions.insert(versionRecord(schema.id, next));
          }),
        ),
      );
      const versions = await store.transaction(org, (s) => s.versions.list());
      expect(versions.map((v) => v.version).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('keeps organisations apart in every operation', async () => {
      const other = await seed('rival');
      const schema = schemaRecord('a.b', { description: 'secret' });
      const version = versionRecord(schema.id, 1);
      const worker = service('billing');
      await store.transaction(org, async (s) => {
        await s.schemas.insert(schema);
        await s.versions.insert(version);
        await s.services.insert(worker);
        await s.recordUsage([
          {
            serviceId: worker.id,
            namespace: 'default',
            event: 'a.b',
            role: 'producer',
            environment: 'production',
            version: 1,
            messageCount: 1,
            errorCount: 0,
            at: NOW,
          },
        ]);
        await s.recordValidation([
          { bucket: NOW, schemaId: schema.id, version: 1, outcome: 'valid', count: 1 },
        ]);
      });
      await store.transaction(other, async (s) => {
        expect(await s.schemas.get(schema.id)).toBeNull();
        expect(await s.schemas.find({ name: 'a.b' })).toBeNull();
        expect(await s.schemas.update(schema.id, { description: 'taken' })).toBeNull();
        expect(await s.schemas.delete(schema.id)).toBe(false);
        expect(await s.lockSchema(schema.id)).toBeNull();
        expect(await s.searchSchemas({ limit: 10, text: 'secret' })).toEqual([]);
        expect(await s.versions.list()).toEqual([]);
        expect(await s.versions.count({ schemaId: schema.id })).toBe(0);
        expect(await s.observations.list()).toEqual([]);
        expect(await s.usageHistory({ since: '2026-01-01T00:00:00.000Z' })).toEqual([]);
        expect(await s.usageByDay({ since: '2026-01-01T00:00:00.000Z' })).toEqual([]);
        expect(await s.usageTotals({ since: '2026-01-01T00:00:00.000Z' })).toEqual([]);
        expect(await s.validationByDay({ since: '2026-01-01T00:00:00.000Z' })).toEqual([]);
        expect(await s.validationHistory({ since: '2026-01-01T00:00:00.000Z' })).toEqual([]);
        // The same name is free in another organisation.
        await s.schemas.insert(schemaRecord('a.b'));
      });
      await expect(store.transaction(other, (s) => s.purgeSchema(schema.id))).rejects.toThrow();
      await store.transaction(org, async (s) => {
        expect(await s.schemas.get(schema.id)).toEqual(schema);
        expect(await s.schemas.count()).toBe(1);
      });
    });

    it('finds API keys by hash across organisations, and users by email', async () => {
      const key = {
        id: createId('key'),
        name: 'ci',
        prefix: 'es_live_abc',
        role: 'developer' as const,
        userId: null,
        createdBy: 'test',
        createdAt: NOW,
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      };
      const hash = `hash-${key.id}`;
      await store.transaction(org, (s) => s.insertApiKey(key, hash));
      expect(await store.system.findApiKey(hash)).toEqual({ organisationId: org, key });
      expect(await store.system.findApiKey('nope')).toBeNull();
      await store.system.touchApiKey(org, key.id, NOW);
      expect((await store.system.findApiKey(hash))?.key.lastUsedAt).toBe(NOW);
      expect(JSON.stringify(await store.transaction(org, (s) => s.apiKeys.list()))).not.toContain(hash);

      const email = `Ada-${key.id}@Example.com`;
      const user = await store.system.findOrCreateUser({
        id: createId('usr'),
        email,
        name: 'Ada',
        createdAt: NOW,
      });
      const again = await store.system.findOrCreateUser({
        id: createId('usr'),
        email: email.toLowerCase(),
        name: 'Other',
        createdAt: NOW,
      });
      expect(again).toEqual(user);
      expect(await store.transaction(org, (s) => s.users([user.id, 'usr_missing']))).toEqual([user]);
      await expect(store.transaction('org_missing', async () => 1)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });
}

function service(name: string, extra: { application?: string | null } = {}) {
  return {
    id: createId('svc'),
    name,
    application: null,
    description: '',
    owner: null,
    tags: ['t'],
    metadata: { a: 1 },
    origin: 'registered' as const,
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  };
}
