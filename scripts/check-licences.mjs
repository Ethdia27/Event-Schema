// Fails when a dependency has a licence that does not fit a project under the MIT licence.
import { execFileSync } from 'node:child_process';

const PERMISSIVE = [
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT OR Apache-2.0',
  'Python-2.0',
  'Unlicense',
];
const ALLOWED = {
  // The Open Font License covers the fonts of the dashboard.
  prod: [...PERMISSIVE, 'OFL-1.1'],
  // Tools may also use the Mozilla licence, because nothing of them is distributed.
  dev: [...PERMISSIVE, 'MPL-2.0'],
};

let failed = false;
for (const [kind, allowed] of Object.entries(ALLOWED)) {
  const output = execFileSync('pnpm', ['licenses', 'list', `--${kind}`, '--json'], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  const licences = Object.entries(JSON.parse(output));
  for (const [licence, packages] of licences) {
    if (allowed.includes(licence)) continue;
    failed = true;
    console.error(`${licence} (${kind}): ${packages.map((p) => p.name).join(', ')}`);
  }
  const total = licences.reduce((sum, [, packages]) => sum + packages.length, 0);
  console.log(`${kind}: ${total} packages, ${licences.map(([name]) => name).join(', ')}`);
}
process.exit(failed ? 1 : 0);
