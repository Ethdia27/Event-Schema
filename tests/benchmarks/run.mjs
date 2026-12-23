/**
 * Run `pnpm build` first, then:
 *
 *   node tests/benchmarks/run.mjs            everything; the parts on PostgreSQL need TEST_DATABASE_URL
 *   node tests/benchmarks/run.mjs core       the engines alone
 *   node tests/benchmarks/run.mjs platform   the registry on PostgreSQL, and the REST API
 *
 * Add `--json <file>` to keep the results.
 */
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { parseArgs } from 'node:util';
import { core } from './core.mjs';
import { Report } from './measure.mjs';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { json: { type: 'string' } } });
const wanted = positionals.length > 0 ? positionals : ['core', 'platform'];
const unknown = wanted.find((part) => !['core', 'platform'].includes(part));
if (unknown) throw new Error(`There is no benchmark "${unknown}". Choose core or platform.`);

const machine = { node: process.version, cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length };
console.log(`Node.js ${machine.node}, ${machine.cores} × ${machine.cpu}`);
const report = new Report();
if (wanted.includes('core')) await core(report);
if (wanted.includes('platform')) {
  const server = process.env.TEST_DATABASE_URL;
  if (server) await (await import('./platform.mjs')).platform(report, server);
  else console.log('\nSkipping the parts on PostgreSQL: TEST_DATABASE_URL is not set.');
}
if (values.json)
  writeFileSync(values.json, `${JSON.stringify({ machine, sections: report.sections }, null, 2)}\n`);
