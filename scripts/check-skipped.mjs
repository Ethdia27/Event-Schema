// Fails when a test run skipped something. Tests that lack a service or a tool skip themselves, which
// is convenient on a laptop and would hide a broken set-up in continuous integration.
import { readFileSync } from 'node:fs';

const { testResults } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const skipped = testResults.flatMap(({ assertionResults }) =>
  assertionResults.filter(({ status }) => status !== 'passed' && status !== 'failed'),
);
for (const { fullName } of skipped) console.error(`Skipped: ${fullName}`);
process.exit(skipped.length > 0 ? 1 : 0);
