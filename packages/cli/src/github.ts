import { appendFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import type { CheckResult } from './commands/check.js';

const escapeData = (text: string): string =>
  text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (text: string): string =>
  escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C');
/** Text from schemas must not be able to add markup to the summary. */
const cell = (text: string): string =>
  text.replace(/[\\`*_{}[\]()#+!|<>&~@]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\s+/g, ' ');

/** The reasons, and for incompatible changes also the fields. */
function explain({ reasons, proposal }: CheckResult): string[] {
  const violations = proposal?.compatibility?.compatible === false ? proposal.compatibility.violations : [];
  const fields = violations.map((v) => `${v.path || '(root)'}: ${v.reason}`);
  return [...reasons, ...new Set(fields.slice(0, 10))];
}

const LABEL: Record<CheckResult['outcome'], string> = {
  unchanged: 'unchanged',
  would_publish: 'ok',
  would_need_approval: 'needs approval',
  would_be_rejected: 'rejected',
  error: 'error',
};

export interface GitHubOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  write(text: string): void;
}

/** Marks problems in the files of a pull request, and writes an overview into the summary of the job. */
export async function reportToGitHub(
  results: readonly CheckResult[],
  { cwd, env, write }: GitHubOptions,
): Promise<void> {
  for (const result of results) {
    const { file, event, outcome } = result;
    if (outcome === 'unchanged' || outcome === 'would_publish') continue;
    const level = outcome === 'would_need_approval' ? 'warning' : 'error';
    // GitHub knows files by their path in the repository, wherever the command runs.
    const path = env.GITHUB_WORKSPACE ? relative(env.GITHUB_WORKSPACE, resolve(cwd, file)) : file;
    const title = event ? `${event}: ${LABEL[outcome]}` : LABEL[outcome];
    write(
      `::${level} file=${escapeProperty(path)},title=${escapeProperty(title)}::${escapeData(explain(result).join('\n'))}\n`,
    );
  }
  if (!env.GITHUB_STEP_SUMMARY) return;
  const rows = results.map(
    (r) =>
      `| ${cell(r.event ?? r.file)} | ${r.version ? `v${r.version}` : ''} | ${LABEL[r.outcome]} | ${explain(r).map(cell).join('<br>')} |`,
  );
  await appendFile(
    env.GITHUB_STEP_SUMMARY,
    `## Event schemas\n\n| Event | Version | Result | Reasons |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n\nSchema compatibility says nothing about how services behave.\n`,
  );
}
