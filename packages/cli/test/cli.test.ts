import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { eventNameOf, eventNameOfMessage, run } from '@eventschema/cli';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startApi } from '../../../tests/support/api.js';
import { objectSchema } from '../../../tests/support/registry.js';

const V1 = objectSchema({ order_id: 'string', total: 'number' });
const V2 = objectSchema({ order_id: 'string', total: 'number', 'note?': 'string' });
const BREAKING = objectSchema({ order_id: 'integer', total: 'number' });

let cwd: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'eventschema-cli-'));
  env = {};
});

const file = (path: string, content: unknown): string => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), typeof content === 'string' ? content : JSON.stringify(content));
  return path;
};
const text = (path: string): string => readFileSync(join(cwd, path), 'utf8');

async function es(...args: string[]) {
  return esWithInput('', ...args);
}
async function esWithInput(input: string, ...args: string[]) {
  const written = { out: '', err: '' };
  const sink = (name: 'out' | 'err') => ({
    write: (chunk: string) => {
      written[name] += chunk;
      return true;
    },
  });
  const code = await run(args, {
    cwd,
    env,
    stdin: Readable.from([input]),
    stdout: sink('out'),
    stderr: sink('err'),
  });
  return { code, ...written, json: () => JSON.parse(written.out) };
}
const json = async (...args: string[]) => {
  const result = await es(...args, '--json');
  return { code: result.code, ...result.json() };
};

describe('names from files', () => {
  it('derives event names', () => {
    expect(
      [
        './schemas/order-created.json',
        'order.created.json',
        'order_created.v2.schema.json',
        'a/payment-failed.avsc',
        'UserSignedUp.proto',
        'refund-issued.event.yaml',
      ].map(eventNameOf),
    ).toEqual([
      'order.created',
      'order.created',
      'order.created',
      'payment.failed',
      'UserSignedUp',
      'refund.issued',
    ]);
    expect(
      ['OrderCreated', 'orderCreated', 'com.shop.OrderCreated', 'order.created', 'HTTPRequestSent'].map(
        eventNameOfMessage,
      ),
    ).toEqual(['order.created', 'order.created', 'order.created', 'order.created', 'http.request.sent']);
  });
});

// The same scenarios run against a registry file and against a server.
describe.each(['file', 'server'] as const)('with a registry %s', (kind) => {
  let api: Awaited<ReturnType<typeof startApi>>;
  let organisation = 0;
  beforeAll(async () => {
    if (kind === 'server') api = await startApi();
  });
  afterAll(() => api?.app.close());
  beforeEach(async () => {
    if (kind === 'file') {
      expect((await es('init')).code).toBe(0);
      return;
    }
    const { id } = await api.registry.createOrganisation({
      slug: `cli-${++organisation}`,
      settings: { allowSelfApproval: true },
    });
    env = { EVENTSCHEMA_URL: api.url, EVENTSCHEMA_API_KEY: await api.registry.bootstrapKey(id) };
  });

  it('registers, lists, inspects and compares', async () => {
    file('schemas/order-created.json', V1);
    const first = await es(
      'register',
      './schemas/order-created.json',
      '--owner',
      'checkout',
      '--tag',
      'core,money',
    );
    expect(first).toMatchObject({ code: 0, out: expect.stringContaining('Registered order.created v1') });
    expect((await es('register', './schemas/order-created.json')).out).toContain('registered already');
    file('schemas/order-created.json', V2);
    expect(await json('register', './schemas/order-created.json', '--changelog', 'note')).toMatchObject({
      code: 0,
      registered: [{ created: true, version: { version: 2 } }],
      failed: [],
    });
    expect(await json('list')).toMatchObject({
      schemas: [{ name: 'order.created', owner: 'checkout', tags: ['core', 'money'] }],
      more: false,
    });
    expect((await json('list', '--search', 'nothing')).schemas).toEqual([]);
    expect(await json('diff', 'order.created', '--from', '1', '--to', '2')).toMatchObject({
      backward: 'compatible',
      changes: [{ category: 'field_added' }],
    });
    expect((await es('diff', 'order.created')).out).toContain('v1 → v2: 1 change');
    expect(await json('inspect', 'order.created')).toMatchObject({
      version: { version: 2 },
      fields: [{ path: 'order_id' }, {}, {}],
      versions: [{ version: 2 }, { version: 1 }],
    });
    expect((await es('inspect', 'order.created', '--version', '1')).out).not.toContain('note  ');
    expect((await es('compatibility', 'order.created')).code).toBe(0);
  });

  it('refuses breaking changes with reasons and exit code 1', async () => {
    file('order-created.json', V1);
    await es('register', 'order-created.json');
    file('order-created.json', BREAKING);
    const refused = await es('register', 'order-created.json');
    expect(refused.code).toBe(1);
    expect(refused.out).toMatch(/order_id\s+Type changed/);
    expect(refused.out).toContain('behaviour');
    expect(await json('register', 'order-created.json')).toMatchObject({
      code: 1,
      registered: [],
      failed: [{ error: { code: 'COMPATIBILITY_VIOLATION' } }],
    });
    expect(await json('compatibility', 'order.created', '--file', 'order-created.json')).toMatchObject({
      code: 1,
      compatible: false,
    });
    expect(
      (await es('compatibility', 'order.created', '--file', 'order-created.json', '--policy', 'NONE')).code,
    ).toBe(0);
    expect((await es('register', 'order-created.json', '--dry-run')).code).toBe(1);
    expect((await json('list')).schemas[0].latestVersion).toBe(1);
  });

  it('analyses impact on declared services', async () => {
    file('order-created.json', V1);
    await es('register', 'order-created.json');
    await es(
      'declare',
      'billing',
      '--environment',
      'production',
      '--consumes',
      'order.created@1',
      '--owner',
      'fin',
    );
    await es('declare', 'checkout', '--environment', 'production', '--produces', 'order.created@1');
    file('next.json', BREAKING);
    const report = await es('impact', 'order.created', '--file', 'next.json', '--fail-on-breaking');
    expect(report.code).toBe(1);
    expect(report.out).toMatch(/billing\s+consumer\s+production\s+v1\s+declared\s+breaks/);
    expect(await json('impact', 'order.created', '--version', '1')).toMatchObject({
      code: 0,
      status: 'no_structural_impact_found',
    });
    expect((await json('services')).services).toHaveLength(2);
    expect((await json('services', 'billing')).dependencies).toMatchObject([
      { evidence: 'declared', role: 'consumer' },
    ]);
    expect((await es('graph')).out).toContain('billing consumes order.created');
    expect((await es('graph', 'order.created', '--format', 'mermaid')).out).toMatch(
      /^graph LR\n(?: {2}n\d.*\n){3} {2}n\d --> n\d\n {2}n\d --> n\d\n$/,
    );
    file('order-created.json', V2);
    await es('register', 'order-created.json');
    expect((await es('insights')).out).toContain('billing uses default/order.created v1, current is v2');
  });

  it('validates files, streams, CloudEvents and standard input', async () => {
    file('order-created.json', V1);
    await es('register', 'order-created.json');
    file('events/order-created.json', { order_id: 'a', total: 1 });
    expect((await es('validate', './events/order-created.json')).code).toBe(0);
    file('events/cloud.json', {
      specversion: '1.0',
      type: 'order.created',
      source: '/shop',
      id: '1',
      data: { order_id: 1 },
    });
    const bad = await es('validate', 'events/order-created.json', 'events/cloud.json');
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/order_id\s+must be string[\s\S]*1 of 2 not valid/);
    file('many.ndjson', '{"order_id":"a","total":1}\n{oops\n{"order_id":"b"}\n');
    expect(await json('validate', 'many.ndjson', '--event', 'order.created')).toMatchObject({
      code: 1,
      summary: { total: 3, valid: 1 },
      results: [{ line: 1 }, { line: 2, result: null }, { line: 3, result: { errors: [{ path: 'total' }] } }],
    });
    expect(
      (await esWithInput('{"order_id":"a","total":1}', 'validate', '-', '--event', 'order.created')).code,
    ).toBe(0);
    expect((await esWithInput('{}', 'validate', '-')).code).toBe(2);
    expect(await json('validate', 'events/cloud.json', '--event', 'no.such')).toMatchObject({
      code: 1,
      results: [{ result: { outcome: 'unknown_schema' } }],
    });
    file('extra.json', { order_id: 'a', total: 1, x: 1 });
    expect((await es('validate', 'extra.json', '--event', 'order.created')).code).toBe(0);
    expect(
      (await es('validate', 'extra.json', '--event', 'order.created', '--strictness', 'strict')).code,
    ).toBe(1);
  });

  it('generates code, and notices when files are out of date', async () => {
    file('order-created.json', V1);
    await es('register', 'order-created.json');
    expect((await es('generate', 'typescript', 'order.created')).out).toContain(
      'export interface OrderCreated',
    );
    const written = await json('generate', 'java', 'order.created', '--out', 'src', '--package', 'com.shop');
    expect(written.files.every((path: string) => existsSync(join(cwd, path)))).toBe(true);
    expect(
      (await es('generate', 'java', 'order.created', '--out', 'src', '--package', 'com.shop', '--check'))
        .code,
    ).toBe(0);
    file('order-created.json', V2);
    await es('register', 'order-created.json');
    expect(
      (await es('generate', 'java', 'order.created', '--out', 'src', '--package', 'com.shop', '--check'))
        .code,
    ).toBe(1);
    expect((await es('generate', 'cobol', 'order.created')).code).toBe(2);
  });

  it('applies policies and approvals', async () => {
    expect(
      (
        await es(
          'policy',
          'set',
          'names',
          'naming_convention',
          '--config',
          '{"pattern":"^[a-z.]+$"}',
          '--description',
          'Lower case only',
        )
      ).code,
    ).toBe(0);
    file('OrderCreated.json', V1);
    const refused = await es('register', 'OrderCreated.json');
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('Lower case only');
    await es('policy', 'set', 'review', 'breaking_changes', '--enforcement', 'require_approval');
    expect((await json('policy', 'list')).policies).toHaveLength(2);
    await es('policy', 'delete', 'names');
    await es('register', 'OrderCreated.json', '--event', 'order.created');
    file('OrderCreated.json', BREAKING);
    expect((await es('register', 'OrderCreated.json', '--event', 'order.created')).out).toContain(
      'waits for approval',
    );
    expect((await es('approvals')).out).toContain('order.created@2');
    expect((await es('approve', 'order.created@3')).code).toBe(2);
    expect((await es('approve', 'order.created@2', '--comment', 'fine')).code).toBe(0);
    expect((await es('approvals')).out).toContain('Nothing waits');
    expect(
      (
        await es(
          'deprecate',
          'order.created',
          '--version',
          '1',
          '--message',
          'old',
          '--sunset',
          '2030-01-31',
          '--replacement',
          '2',
        )
      ).code,
    ).toBe(0);
    expect((await es('inspect', 'order.created', '--version', '1')).out).toContain('Deprecated: old');
  });

  it('works through every configured file', async () => {
    file('schemas/shop/order-created.json', V1);
    file(
      'schemas/payments.proto',
      'syntax = "proto3";\nmessage Money { int64 cents = 1; }\nmessage PaymentCaptured { string id = 1; Money amount = 2; }\n',
    );
    file(
      'schemas/users.yaml',
      'asyncapi: 3.0.0\ninfo: { title: Users, version: 1.0.0 }\ncomponents:\n  messages:\n    userSignedUp: { payload: { type: object } }\n    userDeleted: { payload: { type: object } }\n',
    );
    const registry = kind === 'file' ? '.eventschema/registry.json' : api.url;
    file('eventschema.config.json', {
      registry,
      schemas: [
        { files: 'schemas/shop/*.json', namespace: 'shop', owner: 'checkout', compatibilityPolicy: 'FULL' },
        { files: 'schemas/payments.proto', messages: { PaymentCaptured: 'payment.captured' } },
        './schemas/users.yaml',
      ],
    });
    expect(await json('check')).toMatchObject({
      code: 0,
      passed: true,
      results: [
        { event: 'order.created', outcome: 'would_publish' },
        { event: 'payment.captured' },
        { event: 'user.signed.up' },
        { event: 'user.deleted' },
      ],
    });
    expect((await es('register')).code).toBe(0);
    expect(
      (await json('list')).schemas.map(
        (s: { namespace: string; name: string; compatibilityPolicy: string }) =>
          `${s.namespace}/${s.name} ${s.compatibilityPolicy}`,
      ),
    ).toEqual(
      expect.arrayContaining([
        'shop/order.created FULL',
        'default/payment.captured BACKWARD',
        'default/user.deleted BACKWARD',
        'default/user.signed.up BACKWARD',
      ]),
    );
    expect((await es('register', 'schemas/payments.proto', '--message', 'Nope')).err).toContain(
      'Money, PaymentCaptured',
    );
    // Settings also apply when the file is named, and from a folder below.
    file('schemas/shop/order-created.json', BREAKING);
    file('schemas/users.yaml', 'asyncapi: [');
    const summary = file('summary.md', '');
    env.GITHUB_STEP_SUMMARY = join(cwd, summary);
    const check = await es('check', '--github');
    expect(check.code).toBe(1);
    expect(check.out).toMatch(
      /::error file=schemas\/shop\/order-created\.json,title=order\.created%3A rejected::.*%0Aorder_id: /,
    );
    expect(check.out).toContain('::error file=schemas/users.yaml,title=error::');
    expect(text(summary)).toContain('| rejected |');
    env.GITHUB_WORKSPACE = cwd;
    cwd = join(cwd, 'schemas/shop');
    expect((await es('check', 'order-created.json', '--github')).out).toContain(
      'file=schemas/shop/order-created.json,',
    );
    expect((await json('check', 'order-created.json')).results).toMatchObject([
      { outcome: 'would_be_rejected' },
    ]);
  });
});

describe('mistakes and failures', () => {
  it('explains them, with distinct exit codes', async () => {
    file('a.json', V1);
    expect(await es('list')).toMatchObject({ code: 2, err: expect.stringContaining('eventschema init') });
    expect((await es('list', '--registry', 'https://registry.test')).err).toContain('EVENTSCHEMA_API_KEY');
    env = { EVENTSCHEMA_URL: 'http://127.0.0.1:1', EVENTSCHEMA_API_KEY: 'secret-key' };
    const away = await es('list', '--json');
    expect(away).toMatchObject({ code: 3 });
    expect(away.json().error.code).toBe('UNAVAILABLE');
    expect(away.out + away.err).not.toContain('secret-key');
    env = {};
    await es('init');
    expect(await es('init')).toMatchObject({ code: 0, out: expect.stringContaining('exists already') });
    file('eventschema.config.json', { registry: './named.json', schemas: [] });
    expect((await es('init')).out).toContain('Created ./named.json');
    expect((await es('list')).code).toBe(0);
    expect((await es('regster')).err).toContain('Did you mean register?');
    expect((await es('register')).err).toContain('No schema files were given');
    expect((await es('register', 'missing.json')).err).toContain('There is no file missing.json');
    file('broken.json', '{"type": "objekt"}');
    expect(await es('register', 'broken.json')).toMatchObject({
      code: 2,
      err: expect.stringMatching(/#\/type .*string/),
    });
    expect((await es('impact', 'order.created', '--version', 'x')).code).toBe(2);
    expect((await es('inspect', 'order.created')).code).toBe(2);
    file('eventschema.config.json', { schemas: [{ file: 'x' }] });
    expect((await es('check')).err).toContain('schemas[0].files is required');
    expect((await es('--version')).out).toBe('0.1.0\n');
    expect((await es('register', '--help')).out).toContain('--dry-run');
  });

  it('inspects files without a registry, and never passes on control characters', async () => {
    file('a.json', {
      type: 'object',
      description: 'evil \u001b[2J\u009b31m text',
      properties: { a: { type: 'string' } },
    });
    const { code, out } = await es('inspect', './a.json');
    expect(code).toBe(0);
    expect(out).toContain('evil [2J31m text');
    env.FORCE_COLOR = '1';
    expect((await es('inspect', './a.json')).out).toContain('\u001b[1m');
  });

  it('does not overwrite what another process saved', async () => {
    await es('init');
    const { FileStore, Registry } = await import('@eventschema/registry');
    const store = await FileStore.open(join(cwd, '.eventschema/registry.json'));
    file('a.b.json', V1);
    await es('register', 'a.b.json');
    const organisation = (await store.system.findOrganisation('local'))!;
    const scope = new Registry({ store }).for({
      organisationId: organisation.id,
      role: 'admin',
      actor: { type: 'user', id: 'x', name: 'x' },
    });
    await expect(scope.services.save({ name: 'late' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await json('list')).schemas).toHaveLength(1);
  });
});

describe('check --base', () => {
  it('compares with the registry of another git revision', async () => {
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    git('init', '-q', '-b', 'main');
    await es('init');
    file('order-created.json', V1);
    await es('register', 'order-created.json');
    git('add', '.');
    git('commit', '-qm', 'first');
    // Somebody registers a breaking version by turning the policy off, and commits the registry with it.
    file('order-created.json', BREAKING);
    await es('policy', 'list');
    writeFileSync(
      join(cwd, '.eventschema/registry.json'),
      text('.eventschema/registry.json').replaceAll('"BACKWARD"', '"NONE"'),
    );
    expect((await es('register', 'order-created.json')).code).toBe(0);
    expect((await es('check', 'order-created.json')).code).toBe(0);
    expect((await es('check', 'order-created.json', '--base', 'main')).code).toBe(1);
    // Where the registry does not exist yet, nothing can be incompatible.
    git('checkout', '-q', '--orphan', 'empty');
    git('rm', '-rqf', '--cached', '.');
    git('commit', '-q', '--allow-empty', '-m', 'nothing');
    const fresh = await es('check', 'order-created.json', '--base', 'empty');
    expect(fresh).toMatchObject({ code: 0, out: expect.stringContaining('does not exist yet') });
    expect((await es('check', 'order-created.json', '--base', 'nowhere')).err).toContain('nowhere');
    expect((await es('check', 'order-created.json', '--base', '--output=x')).code).toBe(2);
  });
});

const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
describe.runIf(existsSync(bin))('the executable', () => {
  it('runs as a program', () => {
    const call = (...args: string[]) =>
      spawnSync('node', [bin, ...args], { cwd, env: { PATH: process.env.PATH }, encoding: 'utf8' });
    expect(call('init').status).toBe(0);
    expect(call('list', '--json')).toMatchObject({
      status: 0,
      stderr: '',
      stdout: '{\n  "schemas": [],\n  "more": false\n}\n',
    });
    expect(call('nonsense').status).toBe(2);
  });

  it('finishes its work, with its own exit code, when nobody reads its output', async () => {
    /** Closes the pipe before the program has written anything, like `| true` would. */
    const unread = (...args: string[]) =>
      new Promise<number | null>((resolve, reject) => {
        const child = spawn('node', [bin, ...args], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
        child.stdout.destroy();
        child.on('error', reject).on('close', resolve);
      });
    const schema = (type: string) =>
      JSON.stringify({ type: 'object', properties: { id: { type } }, required: ['id'] });
    const names = Array.from({ length: 5 }, (_, i) => `event-${i}.json`);
    for (const name of names) writeFileSync(join(cwd, name), schema('string'));

    expect(await unread('init')).toBe(0);
    expect(await unread('register', ...names)).toBe(0);
    const { stdout } = spawnSync('node', [bin, 'list', '--json'], { cwd, encoding: 'utf8' });
    expect(JSON.parse(stdout).schemas).toHaveLength(names.length);

    for (const name of names) writeFileSync(join(cwd, name), schema('integer'));
    expect(await unread('check', ...names)).toBe(1);
  });
});
