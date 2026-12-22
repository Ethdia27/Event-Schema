import { Registry } from '@eventschema/registry';
import { connectPostgres, migratePostgres } from '@eventschema/storage-postgres';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import { linearRegExp } from './regexp.js';
import type { App } from './routes/shared.js';

/** Connects everything that a running server needs. */
export async function createServer(config: Config): Promise<{ app: App; stop: () => Promise<void> }> {
  const ssl = config.DATABASE_SSL ? { ssl: { rejectUnauthorized: true } } : {};
  if (config.MIGRATE_ON_START) await migratePostgres({ connectionString: config.DATABASE_URL, ...ssl });
  let log: App['log'] | undefined;
  const store = connectPostgres({
    connectionString: config.DATABASE_URL,
    maxConnections: config.DATABASE_POOL_SIZE,
    ...ssl,
    onIdleError: (error) => log?.warn({ err: error }, 'database connection lost'),
  });
  const redis = config.REDIS_URL
    ? new Redis(config.REDIS_URL, {
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        enableOfflineQueue: false,
      })
    : undefined;
  redis?.on('error', (error) =>
    log?.warn({ err: error }, 'Redis is not available; requests are not limited until it is'),
  );
  const app = await buildApp({
    registry: new Registry({ store, regExp: linearRegExp }),
    logger: { level: config.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie'] },
    redis,
    requestsPerMinute: config.RATE_LIMIT_PER_MINUTE,
    failuresPerMinute: config.FAILED_AUTH_PER_MINUTE,
    bodyLimit: config.BODY_LIMIT_BYTES,
    trustedProxies: config.TRUSTED_PROXIES,
    corsOrigins: config.CORS_ORIGINS,
    dashboardDir: config.DASHBOARD_DIR,
  });
  log = app.log;
  if (await store.bypassesRowSecurity()) {
    app.log.warn(
      'The database role is a superuser or has BYPASSRLS, so row-level security does not apply. Use an ordinary role in production.',
    );
  }
  return {
    app,
    stop: async () => {
      // Waits for running requests, then writes what is left before the connections go away.
      await app.close();
      redis?.disconnect();
      await store.close();
    },
  };
}
