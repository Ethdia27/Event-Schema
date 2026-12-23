// Checks the documentation against the code: generated pages, links, TypeScript examples and commands.
// Needs the packages to be built: pnpm build:packages
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = fileURLToPath(new URL('../', import.meta.url));
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const problems = [];

const pages = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], {
  cwd: repository,
  encoding: 'utf8',
})
  .split('\n')
  .filter((path) => path && existsSync(join(repository, path)));
const texts = new Map(pages.map((path) => [path, readFileSync(join(repository, path), 'utf8')]));
const withoutCode = (text) => text.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');

// --- links ---------------------------------------------------------------------------------------------

/** The anchors that GitHub and VitePress give to headings. */
const anchors = (text) =>
  new Set(
    [...text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) =>
      title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replaceAll(/\s/g, '-'),
    ),
  );
let links = 0;
for (const [path, text] of texts)
  for (const [, target] of withoutCode(text).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/.test(target)) continue;
    links += 1;
    const [file, anchor] = target.split('#');
    const found = file ? relative(repository, join(repository, dirname(path), file)) : path;
    if (!existsSync(join(repository, found))) problems.push(`${path}: ${target} does not exist`);
    else if (anchor && !anchors(texts.get(found) ?? '').has(anchor))
      problems.push(`${path}: ${target} has no such heading`);
  }

// --- TypeScript ----------------------------------------------------------------------------------------

const folder = join(docs, '.examples');
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
const examples = new Map();
for (const [path, text] of texts)
  for (const match of text.matchAll(/(?:<!-- (.+?) -->\n\n)?^```ts\n([\s\S]*?)^```/gm)) {
    const name = `${path.replaceAll(/[^\w]/g, '_')}_${examples.size}.ts`;
    examples.set(name, path);
    // The example is a module of its own. Declarations stay on one line, so that line numbers match.
    writeFileSync(join(folder, name), `${match[1] ?? ''} export {};\n${match[2]}`);
  }
writeFileSync(
  join(folder, 'tsconfig.json'),
  JSON.stringify({
    extends: '../../../tsconfig.base.json',
    compilerOptions: {
      noEmit: true,
      noUnusedLocals: false,
      composite: false,
      incremental: false,
      rootDir: null,
      types: ['node'],
    },
    include: ['*.ts'],
  }),
);
const tsc = spawnSync(process.execPath, [join(repository, 'node_modules/typescript/bin/tsc'), '-p', folder], {
  cwd: folder,
  encoding: 'utf8',
});
if (tsc.status !== 0)
  for (const line of tsc.stdout.trim().split('\n')) {
    const name = /^([\w.]+)\(/.exec(line)?.[1];
    problems.push(name ? `${examples.get(name)}: ${line.slice(name.length)}` : line);
  }
rmSync(folder, { recursive: true });

// --- commands ------------------------------------------------------------------------------------------

const reference = readFileSync(join(docs, 'reference/commands.md'), 'utf8');
const help = new Map(
  reference
    .split(/^## /m)
    .slice(1)
    .map((section) => [/^`eventschema ?(.*?)`/.exec(section)[1], section]),
);
let commands = 0;
for (const [path, text] of texts)
  for (const [, block] of text.matchAll(/^```(?:bash|sh)\n([\s\S]*?)^```/gm))
    for (const line of block.replaceAll('\\\n', ' ').split('\n')) {
      const words = /^eventschema (.+)$/.exec(line)?.[1].split(' ');
      if (!words) continue;
      commands += 1;
      const section = help.get(words.slice(0, 2).join(' ')) ?? help.get(words[0]);
      if (!section) problems.push(`${path}: there is no command "${line}"`);
      for (const option of line.replaceAll(/"[^"]*"|'[^']*'/g, '').match(/--[a-z-]+/g) ?? [])
        if (section && !section.includes(option)) problems.push(`${path}: "${line}" has no option ${option}`);
    }

// --- generated pages -----------------------------------------------------------------------------------

const generated = spawnSync(process.execPath, [join(docs, 'scripts/generate.mjs'), '--check'], {
  encoding: 'utf8',
});
if (generated.status !== 0) problems.push(generated.stderr.trim());

for (const problem of problems) console.error(problem);
console.log(`${texts.size} pages, ${links} links, ${examples.size} examples, ${commands} commands`);
process.exit(problems.length > 0 ? 1 : 0);
