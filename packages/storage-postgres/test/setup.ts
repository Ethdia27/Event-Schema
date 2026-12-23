import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import {
  connectPostgres,
  type Database,
  MIGRATIONS,
  migratePostgres,
  PostgresStore,
} from '@eventschema/storage-postgres';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';

/** Superuser connection to a PostgreSQL server. Without it, tests run on PGlite inside this process. */
export const SERVER = process.env.TEST_DATABASE_URL;

export interface TestDatabase {
  store: PostgresStore;
  /** Runs SQL as the role of the application, which row-level security applies to. */
  query(text: string, values?: unknown[]): Promise<Array<Record<string, unknown>>>;
}

/** A fresh database, used through a role without special rights, as in production. */
export async function openTestDatabase(): Promise<TestDatabase> {
  return SERVER ? openServerDatabase(SERVER) : openEmbeddedDatabase();
}

async function openEmbeddedDatabase(): Promise<TestDatabase> {
  const client = await PGlite.create();
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS });
  await client.exec(`
    CREATE ROLE app NOLOGIN;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app;
    SET ROLE app;
  `);
  return {
    store: new PostgresStore(drizzle(client) as unknown as Database, () => client.close()),
    query: async (text, values) => (await client.query<Record<string, unknown>>(text, values)).rows,
  };
}

/** Creates an unprivileged role that owns a new database, which is how managed services set things up. */
export async function createServerDatabase(
  server: string,
): Promise<{ connectionString: string; drop: () => Promise<void> }> {
  const name = `es_test_${randomBytes(6).toString('hex')}`;
  const admin = async (...statements: string[]): Promise<void> => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    for (const statement of statements) await client.query(statement);
    await client.end();
  };
  await admin(`CREATE ROLE ${name} LOGIN PASSWORD '${name}'`, `CREATE DATABASE ${name} OWNER ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  url.username = name;
  url.password = name;
  return {
    connectionString: url.toString(),
    drop: () => admin(`DROP DATABASE ${name} WITH (FORCE)`, `DROP ROLE ${name}`),
  };
}

async function openServerDatabase(server: string): Promise<TestDatabase> {
  const { connectionString, drop } = await createServerDatabase(server);
  await migratePostgres({ connectionString });
  const connected = connectPostgres({ connectionString });
  const client = new pg.Client({ connectionString });
  await client.connect();
  const close = connected.close.bind(connected);
  connected.close = async () => {
    await client.end();
    await close();
    await drop();
  };
  return { store: connected, query: async (text, values) => (await client.query(text, values)).rows };
}
