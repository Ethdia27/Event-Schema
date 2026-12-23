import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Tests run against package sources, so no build step is needed before `pnpm test`. */
function workspaceAliases(): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const group of ['packages', 'packages/integrations', 'apps']) {
    const root = fileURLToPath(new URL(`./${group}/`, import.meta.url));
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      const manifest = `${root}${entry}/package.json`;
      const source = `${root}${entry}/src/index.ts`;
      if (existsSync(manifest) && existsSync(source)) {
        aliases[JSON.parse(readFileSync(manifest, 'utf8')).name] = source;
      }
    }
  }
  return aliases;
}

export default defineConfig({
  resolve: { alias: workspaceAliases() },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**'],
    // Only there to end a test that hangs. Shared machines of a CI service can be several times slower.
    testTimeout: process.env.CI ? 90_000 : 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'code',
          include: ['packages/**/test/**/*.test.ts', 'apps/api/test/**/*.test.ts', 'tests/**/*.test.ts'],
        },
      },
      {
        // A browser and several servers fill a machine. Together with the compilers that the other tests
        // start, pages take so long that tests reach their time limit, so these run afterwards.
        extends: true,
        test: {
          name: 'dashboard',
          include: ['apps/dashboard/test/**/*.test.ts'],
          // Three keep the machine busy. More only make each test slower.
          maxConcurrency: 3,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/**/src/**', 'apps/api/src/**'],
      exclude: ['**/dist/**'],
    },
  },
});
