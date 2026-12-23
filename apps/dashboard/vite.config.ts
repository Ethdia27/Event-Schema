import { appendFile, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, gzip } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const LICENCES = 'licences.md';

function fontNotices(): Plugin {
  const fonts = ['@fontsource-variable/ibm-plex-sans', '@fontsource/ibm-plex-mono'];
  return {
    name: 'font-notices',
    apply: 'build',
    writeBundle: async ({ dir }) => {
      for (const font of fonts) {
        const licence = await readFile(new URL(`./node_modules/${font}/LICENSE`, import.meta.url), 'utf8');
        await appendFile(join(dir!, LICENCES), `\n## ${font}\n\n${licence}`);
      }
    },
  };
}

/** Writes compressed copies next to the files. The API sends them to browsers that accept them. */
function precompress(): Plugin {
  let folder = '';
  return {
    name: 'precompress',
    apply: 'build',
    configResolved: (config) => {
      folder = resolve(config.root, config.build.outDir);
    },
    closeBundle: async () => {
      const files = await readdir(folder, { recursive: true });
      await Promise.all(
        files
          .filter((file) => /\.(js|css|svg)$/.test(file))
          .map(async (file) => {
            const path = join(folder, file);
            const content = await readFile(path);
            await writeFile(`${path}.gz`, await promisify(gzip)(content, { level: 9 }));
            await writeFile(`${path}.br`, await promisify(brotliCompress)(content));
          }),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), fontNotices(), precompress()],
  resolve: {
    // Only the hashing helpers of the core need it, and the dashboard does not use them.
    alias: { 'node:crypto': fileURLToPath(new URL('./src/no-crypto.ts', import.meta.url)) },
  },
  build: {
    outDir: 'dist',
    // Notices of everything in the bundle, which the licences ask for. `fontNotices` adds the fonts.
    license: { fileName: LICENCES },
    sourcemap: false,
    target: 'es2023',
    chunkSizeWarningLimit: 700,
  },
  server: { proxy: { '/v1': process.env.EVENTSCHEMA_URL ?? 'http://127.0.0.1:8080' } },
});
