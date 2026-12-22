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
    include: ['packages/**/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['packages/**/src/**', 'apps/api/src/**'],
      exclude: ['**/dist/**'],
    },
  },
});
