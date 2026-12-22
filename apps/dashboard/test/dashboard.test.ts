import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventSchemaClient } from '@eventschema/sdk';
import { type Browser, type BrowserContext, chromium, type Page, type Request } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seed } from '../../../examples/ecommerce/seed.mjs';
import { startApi } from '../../../tests/support/api.js';

const PREINSTALLED = '/opt/pw-browsers/chromium';
const executablePath = process.env.TEST_BROWSER ?? (existsSync(PREINSTALLED) ? PREINSTALLED : undefined);

let folder: string;
let browser: Browser;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'dashboard-'));
  // Without a preinstalled browser, use the Chrome of the machine.
  const launching = chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  await build({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'error',
    build: { outDir: folder, emptyOutDir: true },
  });
  browser = await launching;
}, 60_000);
afterAll(async () => {
  await browser?.close();
  if (folder) await rm(folder, { recursive: true });
});

/** Waiting for a page costs no computing time, so it is not a reason to fail early on a busy machine. */
const WAIT = { timeout: 8000, interval: 50 };
/** Waits until the page has every answer it asked the API for. */
const settled = async (page: Page): Promise<void> => {
  await page.locator('main h1, main .empty').first().waitFor();
  await vi.waitFor(async () => {
    expect(waiting.get(page)?.size).toBe(0);
    expect(await page.getByText('Loading…').count()).toBe(0);
  }, WAIT);
};
const waiting = new WeakMap<Page, Set<Request>>();
type Api = Awaited<ReturnType<typeof startApi>>;
/** Opens a page in a browser profile of its own, or in that of another page. */
type Open = (path: string, key?: string, alike?: Page) => Promise<Page>;

/** Runs a test with a registry of its own, served by the real API with its security headers. */
const withDashboard = (run: (api: Api, open: Open) => Promise<void>) => async (): Promise<void> => {
  const api = await startApi({ dashboardDir: folder, requestsPerMinute: 100_000 });
  const problems: string[] = [];
  const contexts: BrowserContext[] = [];
  const open: Open = async (path, key, alike) => {
    const context =
      alike?.context() ?? (await browser.newContext({ viewport: { width: 1360, height: 900 } }));
    if (!alike) contexts.push(context);
    if (key && !alike) await context.addInitScript((k) => sessionStorage.setItem('eventschema.key', k), key);
    const page = await context.newPage();
    page.setDefaultTimeout(WAIT.timeout);
    const requests = new Set<Request>();
    waiting.set(page, requests);
    page.on('request', (request) => requests.add(request));
    page.on('requestfinished', (request) => requests.delete(request));
    page.on('requestfailed', (request) => requests.delete(request));
    page.on('pageerror', (error) => problems.push(`${path}: ${error.message}`));
    // Violations of the content security policy arrive here as well.
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type()) && !/status of 4\d\d/.test(message.text()))
        problems.push(`${path}: ${message.text()}`);
    });
    await page.goto(api.url + path);
    return page;
  };
  try {
    await seed(new EventSchemaClient({ baseUrl: api.url, apiKey: api.acme.keys.admin }));
    await run(api, open);
    expect(problems).toEqual([]);
  } catch (error) {
    // An error in the page is usually the reason why something did not appear.
    if (problems.length > 0) throw new Error(problems.join('\n'), { cause: error });
    throw error;
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await api.app.close();
  }
};

describe.concurrent('dashboard', { timeout: 30_000 }, () => {
  const write = async (page: Page, source: string): Promise<void> => {
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(source);
  };
  const text = (page: Page) => page.locator('main').innerText();

  it(
    'signs in with a key, and keeps it only in the tab',
    withDashboard(async (api, open) => {
      const page = await open('/schemas');
      await page.getByLabel('API key').fill('es_live_wrong');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('alert').waitFor();
      expect(await page.evaluate(() => sessionStorage.length)).toBe(0);

      await page.getByLabel('API key').fill(api.acme.keys.viewer);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('heading', { name: 'Schemas' }).waitFor();
      await page.reload();
      await page.getByRole('link', { name: 'commerce/order.created' }).waitFor();
      expect(page.url()).toBe(`${api.url}/schemas`);
      expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('es_live');
      expect((await page.context().cookies()).length).toBe(0);

      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByLabel('API key').waitFor();
      expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    }),
  );

  it(
    'shows nothing of one organisation after signing in to another',
    withDashboard(async (api, open) => {
      const page = await open('/schemas');
      await page.getByLabel('API key').fill(api.acme.keys.admin);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('link', { name: 'commerce/order.created' }).waitFor();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByLabel('API key').fill(api.rival.keys.admin);
      // Hold back the answers, so that anything left in the cache would be visible.
      await page.route('**/v1/schemas*', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.continue();
      });
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('heading', { name: 'Schemas' }).waitFor();
      expect(await text(page)).not.toContain('order.created');
      await page.getByText('No schema matches').waitFor();
      await page.goto(`${api.url}/events/commerce/order.created`);
      await page.getByRole('alert').waitFor();
      expect(await text(page)).not.toContain('A customer placed an order');
    }),
  );

  const EVENT = '/events/commerce/order.created';
  const PATHS = [
    '/',
    '/schemas',
    '/schemas/new',
    '/schemas?status=deprecated',
    EVENT,
    `${EVENT}?tab=versions`,
    `${EVENT}?tab=compare&from=1&to=3`,
    `${EVENT}?tab=usage`,
    `${EVENT}?tab=code`,
    `${EVENT}?tab=manage`,
    `${EVENT}/new-version`,
    '/events/inventory/stock.reserved',
    '/events/identity/customer.registered',
    '/events/commerce/session.recorded',
    '/compatibility',
    '/compatibility?event=commerce/order.created',
    '/compatibility?tab=history&result=violations',
    '/compatibility?tab=policies',
    '/architecture',
    '/architecture?tab=findings',
    '/impact',
    '/impact?event=commerce/order.created',
    '/services',
    '/services/order-service',
    '/services/finance-ledger',
    '/governance',
    '/governance?tab=policies',
    '/governance?tab=ownership',
    '/governance?tab=deprecations',
    '/governance?tab=deleted',
    '/settings',
    '/settings?tab=roles',
    '/settings?tab=environments',
    '/settings?tab=integrations',
    '/settings?tab=audit',
    '/settings?tab=keys',
    '/settings?tab=members',
    '/nowhere',
  ];
  const isForAdmins = (path: string) => /tab=(audit|keys|members)/.test(path);
  const visits = (['viewer', 'admin'] as const).flatMap((role) => {
    const paths = PATHS.filter((path) => role === 'admin' || !isForAdmins(path));
    return [0, 1].map((half) => ({ role, half, paths: paths.filter((_, index) => index % 2 === half) }));
  });
  it.each(visits)('opens every page as $role without an error ($half)', ({ role, paths }) =>
    withDashboard(async (api, open) => {
      let first: Page | undefined;
      const visit = async (path: string): Promise<void> => {
        // In one browser profile, so that files come from its cache as they do for people.
        const page = await open(path, api.acme.keys[role], first);
        first ??= page;
        await settled(page);
        expect(await page.getByRole('alert').count(), path).toBe(0);
        const overflow = 'document.documentElement.scrollWidth - innerWidth';
        expect(await page.evaluate<number>(overflow), path).toBeLessThanOrEqual(0);
        if (page !== first) await page.close();
      };
      await visit(paths[0]!);
      for (let i = 1; i < paths.length; i += 3) await Promise.all(paths.slice(i, i + 3).map(visit));
    })(),
  );

  it(
    'offers people only what their role allows',
    withDashboard(async (api, open) => {
      const first: Partial<Record<'viewer' | 'admin', Page>> = {};
      const buttons = async (path: string, role: 'viewer' | 'admin') => {
        const page = await open(path, api.acme.keys[role], first[role]);
        first[role] ??= page;
        await settled(page);
        return (await page.locator('main button, main a.button, nav.tabs a').allInnerTexts()).join('|');
      };
      for (const [path, action] of [
        ['/schemas', 'Register a schema'],
        [EVENT, 'New version'],
        [`${EVENT}?tab=versions`, 'Deprecate'],
        ['/services/order-service', 'Withdraw'],
        ['/governance', 'Approve'],
        ['/governance?tab=policies', 'Add a policy'],
        ['/settings', 'API keys'],
      ] as const) {
        expect(await buttons(path, 'admin'), path).toContain(action);
        expect((await buttons(path, 'viewer')).split('|'), path).not.toContain(action);
      }
    }),
  );

  it(
    'checks a definition while it is written, and publishes it',
    withDashboard(async (api, open) => {
      const page = await open('/schemas/new', api.acme.keys.developer);
      await write(page, '{"type": "objekt"}');
      await page
        .getByRole('alert')
        .getByText(/must be one of/)
        .waitFor();
      expect(await page.getByRole('button', { name: 'Publish' }).isDisabled()).toBe(true);
      await write(
        page,
        'syntax = "proto3";\nmessage PriceChanged { string sku = 1; int64 price_minor = 2; }',
      );
      await page.getByRole('cell', { name: 'price_minor' }).waitFor();
      await page.getByLabel('Event name').fill('PriceChanged');
      await page.getByRole('combobox', { name: /^Namespace/ }).fill('pricing');
      await page.getByLabel('Owner').fill('pricing');
      await page.getByRole('button', { name: 'Check' }).click();
      await page.getByText('The registry would refuse this version.').waitFor();
      await page
        .getByText(/dot\.case/)
        .first()
        .waitFor();
      await page.getByLabel('Event name').fill('price.changed');
      await page.getByRole('button', { name: 'Check' }).click();
      await page.getByText('This can be published as version 1.').waitFor();
      await page.getByRole('button', { name: 'Publish' }).click();
      await page.waitForURL('**/events/pricing/price.changed?tab=versions');
      await page.getByRole('link', { name: 'Schema', exact: true }).click();
      await page.getByText('Protocol Buffers').waitFor();
    }),
  );

  it(
    'explains why a new version would break others, and does not let it pass',
    withDashboard(async (api, open) => {
      const page = await open(`${EVENT}/new-version`, api.acme.keys.developer);
      const source = JSON.parse(
        (await api.admin('GET', '/v1/schemas/commerce%2Forder.created/versions/latest')).body.version.source,
      );
      source.properties.total = { type: 'string' };
      await page.locator('.cm-content').waitFor();
      await write(page, JSON.stringify(source));
      await page.getByRole('row', { name: /^total string/ }).waitFor();
      await page.getByRole('button', { name: 'Check' }).click();
      const result = page.getByLabel('Result of the check');
      await result.getByText('The registry would refuse this version.').waitFor();
      const change = result.locator('.change', { hasText: 'total' });
      await change.getByText('Incompatible').first().waitFor();
      expect(await page.getByRole('button', { name: 'Publish' }).isDisabled()).toBe(true);
    }),
  );

  it(
    'names the services that a draft would break',
    withDashboard(async (api, open) => {
      const page = await open('/impact?event=commerce/order.created', api.acme.keys.viewer);
      await page.getByRole('button', { name: 'A draft' }).click();
      await page.locator('.cm-content').waitFor();
      const source = JSON.parse(
        (await api.admin('GET', '/v1/schemas/commerce%2Forder.created/versions/latest')).body.version.source,
      );
      delete source.properties.customer_id;
      source.required = source.required.filter((f: string) => f !== 'customer_id');
      await write(page, JSON.stringify(source));
      await page.getByRole('button', { name: 'Analyse the draft' }).click();
      await page.getByText(/breaks 6 of 6 known consumers/).waitFor();
      await page.locator('details', { hasText: 'finance-ledger' }).getByText('customer_id').first().waitFor();
    }),
  );

  it(
    'finds connections in the graph, by mouse and as a table',
    withDashboard(async (api, open) => {
      const page = await open('/architecture', api.acme.keys.viewer);
      await vi.waitFor(
        async () => expect(await page.locator('.react-flow__node').count()).toBeGreaterThan(20),
        WAIT,
      );
      await page.locator('.react-flow__node', { hasText: 'payment.captured' }).click();
      const panel = page.locator('.card', { hasText: 'Produced by' });
      await panel.getByText('finance-ledger, order-service').waitFor();
      await panel.getByRole('button', { name: 'Focus on this' }).click();
      await page.getByLabel('Steps').selectOption('1');
      await vi.waitFor(async () => expect(await page.locator('.react-flow__node').count()).toBe(4), WAIT);
      await page.getByRole('button', { name: 'Show table' }).click();
      expect(await page.locator('tbody tr').count()).toBe(3);
      await page.getByLabel('Evidence').selectOption('declared');
      await vi.waitFor(async () => expect(await page.locator('tbody tr').count()).toBe(2), WAIT);
    }),
  );

  it(
    'decides about versions that wait for approval',
    withDashboard(async (api, open) => {
      const own = await open('/governance', api.acme.keys.admin);
      await own.getByRole('button', { name: 'Approve' }).click();
      await own.getByRole('alert').getByText('You cannot approve your own submission').waitFor();
      const page = await open('/governance', api.acme.keys.maintainer);
      await page.getByLabel('Comment').fill('Agreed with finance');
      await page.getByRole('button', { name: 'Approve' }).click();
      await page.getByText('Nothing waits for a decision').waitFor();
      const row = page.getByRole('row', { name: /refund\.issued v2/ });
      expect(await row.innerText()).toMatch(/Approved\s+admin\s+maintainer\s+Agreed with finance/);
    }),
  );

  it(
    'shows text from schemas as text',
    withDashboard(async (api, open) => {
      const attack = `<img src=x onerror="document.title='owned'"><script>document.title='owned'</script>`;
      await api.admin('POST', '/v1/schemas', {
        event: 'x.attack',
        description: attack,
        owner: attack,
        tags: [attack],
        metadata: { link: 'javascript:alert(1)' },
        changelog: attack,
        source: JSON.stringify({
          type: 'object',
          description: attack,
          properties: { [attack]: { type: 'string', description: attack } },
        }),
      });
      for (const path of [
        '/schemas?q=attack',
        '/events/default/x.attack',
        '/events/default/x.attack?tab=versions',
        '/events/default/x.attack?tab=code',
      ]) {
        const page = await open(path, api.acme.keys.viewer);
        await settled(page);
        expect(await text(page), path).toContain('<img src=x');
        expect(await page.title(), path).toBe('EventSchema');
        expect(await page.locator('main img, a[href^="javascript"]').count(), path).toBe(0);
      }
    }),
  );

  it(
    'creates a key that works, shows it once, and signs out whoever uses it when it is revoked',
    withDashboard(async (api, open) => {
      const page = await open('/settings?tab=keys', api.acme.keys.admin);
      const create = async (name: string, role: string): Promise<string> => {
        await page.getByRole('button', { name: 'Create a key' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Name').fill(name);
        await dialog.getByLabel('Role').selectOption(role);
        await dialog.getByRole('button', { name: 'Create the key' }).click();
        const secret = await page.locator('.note code').innerText();
        await page.getByRole('button', { name: 'Done' }).click();
        return secret;
      };
      const secret = await create('second-admin', 'admin');
      expect(await page.content()).not.toContain(secret);
      const second = await open('/settings?tab=keys', secret);
      const own = second.getByRole('row', { name: /second-admin/ });
      await own.getByText('In use here').waitFor();
      expect(await own.getByRole('button').count()).toBe(0);
      await page
        .getByRole('row', { name: /second-admin/ })
        .getByRole('button', { name: 'Revoke' })
        .click();
      await page.getByRole('button', { name: 'Revoke the key' }).click();
      await page.getByRole('row', { name: /second-admin.*Revoked/ }).waitFor();
      await second.getByRole('link', { name: 'Permissions' }).click();
      await second.getByRole('link', { name: 'Services' }).click();
      await second.getByLabel('API key').waitFor();
      expect(await second.evaluate(() => sessionStorage.length)).toBe(0);
    }),
  );

  it(
    'finds an event with the keyboard',
    withDashboard(async (api, open) => {
      const page = await open('/', api.acme.keys.viewer);
      await page.getByRole('heading', { name: 'acme' }).waitFor();
      await page.keyboard.press('Control+k');
      await page.keyboard.type('stock');
      await page.getByRole('dialog').getByText('inventory/stock.reserved').waitFor();
      await vi.waitFor(async () => expect(await page.locator('dialog li').count()).toBe(3), WAIT);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.waitForURL('**/events/inventory/stock.reserved');
      expect(await page.getByRole('dialog').count()).toBe(0);
    }),
  );
});
