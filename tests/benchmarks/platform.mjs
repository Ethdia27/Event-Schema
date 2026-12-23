import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Registry } from '@eventschema/registry';
import { connectPostgres, migratePostgres } from '@eventschema/storage-postgres';
import pg from 'pg';
import { jsonSchema, payload } from './data.mjs';
import { hammer, repeat } from './measure.mjs';

const EVENTS = 2000;
const eventName = (i) => `area-${i % 20}/entity${i % 100}.event${i}`;

/** Creates a database that is dropped afterwards, owned by a role without special rights. */
async function withDatabase(server, work) {
  const name = `es_bench_${randomBytes(6).toString('hex')}`;
  const admin = async (...statements) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    for (const statement of statements) await client.query(statement);
    await client.end();
  };
  await admin(`CREATE ROLE ${name} LOGIN PASSWORD '${name}'`, `CREATE DATABASE ${name} OWNER ${name}`);
  const url = new URL(server);
  Object.assign(url, { pathname: `/${name}`, username: name, password: name });
  try {
    return await work(url.toString());
  } finally {
    await admin(`DROP DATABASE ${name} WITH (FORCE)`, `DROP ROLE ${name}`);
  }
}

/** Needs a superuser connection to a PostgreSQL server in TEST_DATABASE_URL. */
export async function platform(report, server) {
  await withDatabase(server, async (connectionString) => {
    await migratePostgres({ connectionString });
    const store = connectPostgres({ connectionString });
    const registry = new Registry({ store });
    const { id } = await registry.createOrganisation({ slug: 'bench' });
    const key = await registry.bootstrapKey(id);
    const use = registry.for({
      organisationId: id,
      role: 'admin',
      actor: { type: 'system', id: 'bench', name: 'bench' },
    });
    const source = jsonSchema(20);
    const indices = Array.from({ length: EVENTS }, (_, i) => i);
    const spread = async (work, workers = 8) => {
      const queue = indices.values();
      await Promise.all(
        Array.from({ length: workers }, async () => {
          for (const i of queue) await work(i);
        }),
      );
    };
    await spread((i) => use.schemas.register({ event: eventName(i), source }));
    for (let i = 0; i < 100; i++) await use.services.save({ name: `service-${i}` });
    const usage = (i) => ({
      service: `service-${i % 100}`,
      environment: 'production',
      items: Array.from({ length: 20 }, (_, k) => ({
        event: eventName((i * 20 + k) % EVENTS),
        role: k % 4 === 0 ? 'producer' : 'consumer',
        version: 1,
        messageCount: 100,
      })),
    });
    for (let i = 0; i < 100; i++) await use.services.reportUsage(usage(i));

    report.section(
      'Registry on PostgreSQL',
      `One request at a time, without HTTP. ${EVENTS.toLocaleString('en')} schemas, 100 services, 2,000 dependencies.`,
    );
    const measure = async (name, work) => report.add(name, await repeat(work, { budget: 600 }));
    await measure('Read a schema', (i) => use.schemas.get(eventName(i % EVENTS)));
    await measure('Search schemas by text', (i) =>
      use.schemas.list({ text: `event${i % EVENTS}`, limit: 20 }),
    );
    await measure('Register a schema', (i) => use.schemas.register({ event: `new.event${i}`, source }));
    await measure('Publish a compatible version', (i) =>
      use.schemas.submitVersion(eventName(i % EVENTS), {
        source: jsonSchema(20, (schema) => {
          schema.properties[`extra_${i}`] = { type: 'string' };
        }),
      }),
    );
    await measure('Report usage of 20 events', (i) => use.services.reportUsage(usage(i)));
    await measure('Analyse the impact of a change', (i) =>
      use.services.impact(eventName(i % EVENTS), { source: jsonSchema(19) }),
    );
    await measure('One page of the dependency graph', async () =>
      (await use.services.graph()).view({ limit: 150 }),
    );
    await store.close();

    const main = fileURLToPath(new URL('../../apps/api/dist/main.js', import.meta.url));
    const child = spawn('node', [main], {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: connectionString,
        HOST: '127.0.0.1',
        PORT: '0',
        LOG_LEVEL: 'info',
        RATE_LIMIT_PER_MINUTE: '10000000',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const base = await new Promise((resolve, reject) => {
        let log = '';
        child.on('exit', () => reject(new Error(`The server stopped: ${log}`)));
        child.stdout.on('data', (data) => {
          if (log === null) return;
          log += data;
          const url = /http:\/\/127\.0\.0\.1:\d+/.exec(log)?.[0];
          if (!url) return;
          log = null;
          resolve(url);
        });
      });
      const call = async (method, path, body) => {
        const response = await fetch(`${base}/v1${path}`, {
          method,
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          ...(body ? { body } : {}),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      };
      report.section(
        'REST API',
        'One server process on PostgreSQL, 32 requests at a time, load generator on the same machine.',
      );
      const ref = (i) => encodeURIComponent(eventName(i % EVENTS));
      const one = JSON.stringify({ payload: payload(20) });
      const batch = JSON.stringify({
        items: Array.from({ length: 1000 }, (_, i) => ({ event: eventName(i % 50), payload: payload(20) })),
      });
      report.add('Read a schema', await hammer((i) => call('GET', `/schemas/${ref(i)}`)));
      report.add(
        'Validate a payload',
        await hammer((i) => call('POST', `/schemas/${ref(i % 50)}/validate`, one)),
      );
      report.add(
        'Validate payloads, 1,000 per request',
        await hammer(() => call('POST', '/validate', batch), { parallel: 4, perCall: 1000 }),
      );
    } finally {
      child.kill('SIGTERM');
      await new Promise((resolve) => (child.exitCode === null ? child.on('exit', resolve) : resolve()));
    }
  });
}
