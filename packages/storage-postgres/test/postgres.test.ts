import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createId } from '@eventschema/core';
import { connectPostgres, MIGRATIONS, migratePostgres } from '@eventschema/storage-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestRegistry, objectSchema, type TestRegistry } from '../../../tests/support/registry.js';
import { describeStore } from '../../../tests/support/store-contract.js';
import { createServerDatabase, openTestDatabase, SERVER, type TestDatabase } from './setup.js';

describeStore(SERVER ? 'PostgreSQL' : 'PGlite', async () => (await openTestDatabase()).store);

const SOURCE = objectSchema({ id: 'string' });

describe('database rules', () => {
  let db: TestDatabase;
  let r: TestRegistry;
  let rival: TestRegistry;

  beforeAll(async () => {
    db = await openTestDatabase();
    r = await createTestRegistry({ store: db.store, slug: 'acme' });
    rival = await createTestRegistry({ store: db.store, slug: 'rival' });
    await r.schemas.register({ event: 'order.created', source: SOURCE, description: 'private' });
    await r.services.reportUsage({
      service: 'billing',
      environment: 'production',
      items: [{ event: 'order.created', role: 'consumer', version: 1, messageCount: 1 }],
    });
    await r.organisation.createApiKey({ name: 'k', role: 'viewer' });
  });
  afterAll(() => db.store.close());

  const inTransaction = async (organisationId: string | null, text: string) => {
    await db.query('BEGIN');
    try {
      if (organisationId) await db.query(`SELECT set_config('app.org_id', $1, true)`, [organisationId]);
      return await db.query(text);
    } finally {
      await db.query('ROLLBACK');
    }
  };

  it('uses a role that row-level security applies to', async () => {
    expect(await db.store.bypassesRowSecurity()).toBe(false);
  });

  it('hides every tenant table from queries that forget the organisation', async () => {
    const tables = await db.query(
      `SELECT c.relname AS name, c.relrowsecurity AND c.relforcerowsecurity AS protected
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`,
    );
    // A table added without protection fails here.
    expect(tables.filter((x) => !x.protected)).toEqual([]);
    expect(tables.length).toBeGreaterThan(15);
    for (const { name } of tables) {
      expect(await inTransaction(null, `SELECT * FROM "${name}"`), String(name)).toEqual([]);
      const own = await inTransaction(r.organisationId, `SELECT * FROM "${name}"`);
      const foreign = await inTransaction(rival.organisationId, `SELECT * FROM "${name}"`);
      expect(
        own.every((row) => (row.org_id ?? row.id) === r.organisationId),
        String(name),
      ).toBe(true);
      expect(
        foreign.every((row) => (row.org_id ?? row.id) === rival.organisationId),
        String(name),
      ).toBe(true);
    }
    expect(await inTransaction(r.organisationId, 'SELECT * FROM schemas')).toHaveLength(1);
  });

  it('refuses rows written on behalf of another organisation', async () => {
    const insert = `INSERT INTO events (org_id, id, namespace, name, created_at) VALUES ('${r.organisationId}', '${createId('evt')}', 'default', 'x.y', now())`;
    await expect(inTransaction(rival.organisationId, insert)).rejects.toThrow(/row-level security/);
    // Updates and deletes of foreign rows find nothing to change.
    expect(
      await inTransaction(rival.organisationId, `UPDATE schemas SET description = 'x' RETURNING id`),
    ).toEqual([]);
    expect(await inTransaction(rival.organisationId, 'DELETE FROM observations RETURNING id')).toEqual([]);
  });

  it('protects versions and the audit log from direct changes', async () => {
    const run = (text: string) => inTransaction(r.organisationId, text);
    await expect(run(`UPDATE schema_versions SET source = '{}'`)).rejects.toThrow(/immutable/);
    await expect(run('DELETE FROM schema_versions')).rejects.toThrow(/immutable/);
    await expect(run('DELETE FROM audit_log')).rejects.toThrow(/audit log/);
    await expect(run(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(/audit log/);
    expect(await run(`UPDATE schema_versions SET changelog = 'ok' RETURNING changelog`)).toEqual([
      { changelog: 'ok' },
    ]);
  });

  it('explains input that cannot be stored', async () => {
    await expect(r.services.save({ name: 'x', description: 'a\u0000b' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('runs the full life of a schema', async () => {
    const { schema } = await r.schemas.register({ event: 'cart.closed', source: SOURCE });
    await r.organisation.savePolicy({
      name: 'review',
      type: 'breaking_changes',
      enforcement: 'require_approval',
    });
    const pending = await r
      .as('developer', 'dev')
      .schemas.submitVersion('cart.closed', { source: objectSchema({ id: 'string', user: 'string' }) });
    await r.schemas.decide(pending.approval!.id, 'approve');
    await r.organisation.deletePolicy('review');
    await r.services.declare('web', 'production', [{ event: 'cart.closed', role: 'producer', version: 2 }]);
    expect(
      (await r.services.impact('cart.closed', { source: objectSchema({ user: 'integer' }) })).status,
    ).toBe('breaking');
    await r.services.delete('web');
    await r.schemas.deprecate('cart.closed');
    await r.schemas.delete(schema.id);
    r.advance(24 * 31);
    await r.schemas.purge(schema.id);
    const { data } = await r.organisation.auditLog({ targetId: schema.id });
    expect(data.map((a) => a.action)).toEqual([
      'schema.purged',
      'schema.deleted',
      'schema.deprecated',
      'version.approved',
      'version.submitted',
      'version.published',
      'schema.registered',
    ]);
    expect(await r.organisation.overview()).toMatchObject({
      schemas: { total: 1 },
      services: { observedOnly: 1 },
    });
  });

  it('reports usage in parallel without losing any', async () => {
    const items = ['a.a', 'b.b', 'c.c', 'd.d'].map((event) => ({
      event,
      role: 'consumer' as const,
      messageCount: 1,
    }));
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        r.services.reportUsage({
          service: 'parallel',
          environment: 'production',
          items: i % 2 ? items : items.toReversed(),
        }),
      ),
    );
    const dependencies = await r.services.dependencies({ service: 'parallel' });
    expect(dependencies.map((d) => d.observed[0]!.messageCount)).toEqual([20, 20, 20, 20]);
  });
});

describe.runIf(SERVER)('PostgreSQL server', () => {
  it('lets several processes migrate at the same time', async () => {
    const { connectionString, drop } = await createServerDatabase(SERVER!);
    await Promise.all(Array.from({ length: 4 }, () => migratePostgres({ connectionString })));
    await migratePostgres({ connectionString });
    const store = connectPostgres({ connectionString });
    await store.ping();
    expect(await store.system.listOrganisations()).toEqual([]);
    await store.close();
    await drop();
  });

  /** A database as it was after the first migrations, and a connection as its owner. */
  const databaseAfter = async (migrations: number) => {
    const { connectionString, drop } = await createServerDatabase(SERVER!);
    const earlier = await mkdtemp(join(tmpdir(), 'migrations-'));
    await cp(MIGRATIONS, earlier, { recursive: true });
    const journal = JSON.parse(await readFile(join(earlier, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.slice(0, migrations);
    await writeFile(join(earlier, 'meta/_journal.json'), JSON.stringify(journal));
    const client = new pg.Client({ connectionString });
    await client.connect();
    await migrate(drizzle(client), { migrationsFolder: earlier });
    await rm(earlier, { recursive: true });
    return {
      connectionString,
      client,
      close: async () => {
        await client.end();
        await drop();
      },
    };
  };

  it('upgrades a database that holds approvals from an earlier release', async () => {
    const { connectionString, client, close } = await databaseAfter(2);
    await client.query(`
      SELECT set_config('app.org_id', 'org_1', false);
      INSERT INTO organisations (id, slug, name, settings, created_at) VALUES ('org_1', 'acme', 'Acme', '{}', now());
      INSERT INTO projects (org_id, id, slug, name, description, created_at) VALUES ('org_1', 'prj_1', 'default', 'Default', '', now());
      INSERT INTO namespaces (org_id, id, project_id, name, description, created_at) VALUES ('org_1', 'nsp_1', 'prj_1', 'default', '', now());
      INSERT INTO events (org_id, id, namespace, name, created_at) VALUES ('org_1', 'evt_1', 'default', 'a.b', now());
      INSERT INTO schemas (org_id, id, namespace, name, format, description, compatibility_policy, tags, metadata, status, created_by, created_at, updated_at)
        VALUES ('org_1', 'sch_1', 'default', 'a.b', 'avro', '', 'FULL', '{}', '{}', 'active', 'x', now(), now());
      INSERT INTO schema_versions (org_id, id, schema_id, version, state, source, format_options, fingerprint, changelog, created_by, created_at)
        VALUES ('org_1', 'ver_1', 'sch_1', 1, 'pending_approval', '"string"', '{}', 'f', '', 'x', now());
      INSERT INTO approvals (org_id, id, schema_id, version, state, reasons, requested_by, requested_at)
        VALUES ('org_1', 'apr_1', 'sch_1', 1, 'pending', '{}', 'key_1', now());
      SELECT set_config('app.org_id', '', false);`);
    await migratePostgres({ connectionString });
    await client.query(`SELECT set_config('app.org_id', 'org_1', false)`);
    expect((await client.query('SELECT requester_id FROM approvals')).rows).toEqual([
      { requester_id: 'key_1' },
    ]);
    await close();
  });

  it('gives organisations that shared a person records of their own', async () => {
    const { connectionString, client, close } = await databaseAfter(3);
    await client.query(`
      INSERT INTO users (id, email, name, created_at) VALUES
        ('usr_1', 'ada@example.com', 'Ada (leaves in May)', '2026-01-01'), ('usr_2', 'gone@example.com', 'Gone', '2026-01-01');`);
    for (const [org, since] of [
      ['org_1', '2026-01-01T00:00:00.000Z'],
      ['org_2', '2026-02-01T00:00:00.000Z'],
    ])
      await client.query(`
        SELECT set_config('app.org_id', '${org}', false);
        INSERT INTO organisations (id, slug, name, settings, created_at) VALUES ('${org}', '${org}', '', '{}', now());
        INSERT INTO memberships (org_id, id, user_id, role, created_at) VALUES ('${org}', 'mem_${org}', 'usr_1', 'viewer', '${since}');
        INSERT INTO api_keys (org_id, id, hash, name, prefix, role, user_id, created_by, created_at)
          VALUES ('${org}', 'key_${org}', '${org}', 'k', 'es', 'viewer', 'usr_1', 'x', '${since}');
        SELECT set_config('app.org_id', '', false);`);
    await migratePostgres({ connectionString });

    const store = connectPostgres({ connectionString });
    const people = (org: string) =>
      store.transaction(org, async (session) => ({
        users: await session.users.list(),
        owners: [(await session.memberships.list())[0]!.userId, (await session.apiKeys.list())[0]!.userId],
      }));
    const first = await people('org_1');
    const second = await people('org_2');
    expect(first.users).toMatchObject([{ id: 'usr_1', name: 'Ada (leaves in May)' }]);
    expect(first.owners).toEqual(['usr_1', 'usr_1']);
    expect(second.users).toMatchObject([
      { email: 'ada@example.com', name: 'ada@example.com', createdAt: '2026-02-01T00:00:00.000Z' },
    ]);
    const { id } = second.users[0]!;
    expect(id).toMatch(/^usr_[0-9a-f]{26}$/);
    expect(second.owners).toEqual([id, id]);
    await store.close();
    expect((await client.query('SELECT * FROM users')).rows).toEqual([]);
    await close();
  });

  it('registers one event from many connections exactly once', async () => {
    const db = await openTestDatabase();
    const r = await createTestRegistry({ store: db.store });
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        r.schemas.register({
          event: 'x.y',
          source: i % 3 === 0 ? SOURCE : objectSchema({ id: 'string', [`f${i}?`]: 'string' }),
        }),
      ),
    );
    const { data } = await r.schemas.versions('x.y');
    expect(new Set(results.map((x) => x.schema.id)).size).toBe(1);
    expect(data.map((v) => v.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    await db.store.close();
  });

  it('fails the health check when the server cannot be reached', async () => {
    const store = connectPostgres({ connectionString: 'postgres://nobody@127.0.0.1:1/none' });
    await expect(store.ping()).rejects.toThrow();
    await store.close();
  });
});
