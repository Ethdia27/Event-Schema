import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@eventschema/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerDatabase, SERVER } from '../../../packages/storage-postgres/test/setup.js';

describe('configuration', () => {
  it('reads values and files, and explains what is wrong without repeating secrets', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'eventschema-')), 'url');
    writeFileSync(file, 'postgres://from-file/db\n');
    expect(
      loadConfig({
        DATABASE_URL_FILE: file,
        PORT: '9000',
        CORS_ORIGINS: 'https://a.example, https://b.example',
      }),
    ).toMatchObject({
      DATABASE_URL: 'postgres://from-file/db',
      PORT: 9000,
      CORS_ORIGINS: ['https://a.example', 'https://b.example'],
      MIGRATE_ON_START: false,
    });
    expect(() => loadConfig({})).toThrow('DATABASE_URL: is required');
    expect(() => loadConfig({ DATABASE_URL: 'mysql://user:hunter2@x' })).toThrow(/must start with postgres/);
    expect(() => loadConfig({ DATABASE_URL: 'mysql://user:hunter2@x' })).not.toThrow(/hunter2/);
  });
});

const dist = fileURLToPath(new URL('../dist/', import.meta.url));

// Runs the built server as its own process, against a real database.
describe.runIf(SERVER && existsSync(join(dist, 'main.js')))('server process', () => {
  let database: Awaited<ReturnType<typeof createServerDatabase>>;
  let child: ChildProcess;
  let key: string;
  let base: string;
  let log = '';
  const env = (): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH,
    DATABASE_URL: database.connectionString,
    PORT: '0',
    HOST: '127.0.0.1',
    ...(process.env.TEST_REDIS_URL ? { REDIS_URL: process.env.TEST_REDIS_URL } : {}),
  });
  const admin = (...args: string[]): string =>
    execFileSync('node', [join(dist, 'admin.js'), ...args], {
      env: env(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  beforeAll(async () => {
    database = await createServerDatabase(SERVER!);
    admin('migrate');
    key = admin('create-organisation', 'acme', '--name', 'Acme Ltd').trim();
    child = spawn('node', [join(dist, 'main.js')], { env: env() });
    child.stdout!.on('data', (data) => {
      log += data;
    });
    child.stderr!.on('data', (data) => {
      log += data;
    });
    for (let i = 0; i < 100 && !log.includes('listening'); i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect(log).toContain('listening');
    base = /http:\/\/127\.0\.0\.1:\d+/.exec(log)![0];
  });
  afterAll(async () => {
    child?.kill('SIGKILL');
    await database.drop();
  });

  it('serves requests, uses an ordinary role, and writes everything before it stops', async () => {
    const send = (method: string, path: string, body?: unknown): Promise<Response> =>
      fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    expect((await fetch(`${base}/readyz`)).status).toBe(200);
    expect(log).not.toContain('BYPASSRLS');
    expect((await send('POST', '/v1/schemas', { event: 'a.b', source: { type: 'object' } })).status).toBe(
      201,
    );
    expect(admin('list-organisations')).toContain('Acme Ltd');
    expect(() => admin('create-key', 'nobody')).toThrow(/no organisation/);

    // The counts of these validations are still in memory when the signal arrives.
    const running = Array.from({ length: 20 }, () =>
      send('POST', '/v1/schemas/a.b/validate', { payload: {} }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    child.kill('SIGTERM');
    const answers = await Promise.all(
      running.map((p) =>
        p.then(
          (r) => r.status,
          () => 'refused',
        ),
      ),
    );
    const code = await new Promise((resolve) => child.on('exit', resolve));
    expect(code, log).toBe(0);
    const served = answers.filter((a) => a === 200).length;
    expect(served).toBeGreaterThan(0);
    expect(log).toContain('shutting down');
    expect(log).not.toContain(key);

    const { default: pg } = await import('pg');
    const client = new pg.Client({
      connectionString: SERVER!.replace(
        /\/[^/]*$/,
        `/${new URL(database.connectionString).pathname.slice(1)}`,
      ),
    });
    await client.connect();
    const { rows } = await client.query('SELECT sum(count)::int AS count FROM validation_hourly');
    await client.end();
    expect(rows[0].count).toBe(served);
  });
});
