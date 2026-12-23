import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as applyMigrations } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { PostgresStore } from './store.js';

/** Folder with the SQL migrations, for tools that apply them in another way. */
export const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
/** Arbitrary number that identifies the migration lock. */
const MIGRATION_LOCK = 7_426_001;

export interface PostgresOptions {
  connectionString: string;
  /** Connections held by this process. Defaults to 10. */
  maxConnections?: number;
  /** Aborts statements that run longer. Defaults to 30 seconds. */
  statementTimeoutMs?: number;
  ssl?: pg.PoolConfig['ssl'];
  /** Called when an idle connection fails. The pool replaces it. */
  onIdleError?: (error: Error) => void;
}

export function connectPostgres(options: PostgresOptions): PostgresStore {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.maxConnections ?? 10,
    connectionTimeoutMillis: 10_000,
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    idle_in_transaction_session_timeout: 60_000,
    application_name: 'eventschema',
    ...(options.ssl === undefined ? {} : { ssl: options.ssl }),
  });
  // Without a listener, a connection that the server closes would end the process.
  pool.on('error', (error) => options.onIdleError?.(error));
  return new PostgresStore(drizzle(pool), () => pool.end());
}

/** Brings the database up to date. Several processes may call this at once; one does the work. */
export async function migratePostgres(
  options: Pick<PostgresOptions, 'connectionString' | 'ssl'>,
): Promise<void> {
  const client = new pg.Client({
    connectionString: options.connectionString,
    ...(options.ssl === undefined ? {} : { ssl: options.ssl }),
  });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await applyMigrations(drizzle(client), { migrationsFolder: MIGRATIONS });
  } finally {
    await client.end();
  }
}
