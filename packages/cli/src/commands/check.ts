import type { ErrorCode } from '@eventschema/core';
import { EventSchemaError } from '@eventschema/core';
import type { ProposalResult } from '@eventschema/registry';
import type { Backend } from '../backend.js';
import type { BrokenFile, SourceFile } from '../sources.js';

export interface CheckResult {
  file: string;
  event: string | null;
  outcome: ProposalResult['outcome'] | 'error';
  version: number | null;
  reasons: string[];
  proposal: ProposalResult | null;
}

/** Problems of one file, as opposed to problems with the registry, which end the whole check. */
const FILE_PROBLEMS = new Set<ErrorCode>([
  'SCHEMA_PARSE_ERROR',
  'UNSUPPORTED_FORMAT',
  'INVALID_INPUT',
  'INVALID_STATE',
  'AMBIGUOUS_EVENT',
  'PAYLOAD_TOO_LARGE',
]);

/** Finds out for every file what registering it would do. */
export async function checkSources(
  backend: Backend,
  { sources, broken }: { sources: readonly SourceFile[]; broken: readonly BrokenFile[] },
): Promise<CheckResult[]> {
  const results: CheckResult[] = broken.map(({ file, error }) => ({
    file,
    event: null,
    outcome: 'error',
    version: null,
    reasons: [error.message],
    proposal: null,
  }));
  for (const { file, input } of sources) {
    try {
      const proposal = await backend.schemas.propose(input);
      results.push({
        file,
        event: input.event,
        outcome: proposal.outcome,
        version: proposal.version,
        reasons: proposal.reasons,
        proposal,
      });
    } catch (error) {
      if (!(error instanceof EventSchemaError) || !FILE_PROBLEMS.has(error.code)) throw error;
      results.push({
        file,
        event: input.event,
        outcome: 'error',
        version: null,
        reasons: [error.message],
        proposal: null,
      });
    }
  }
  return results;
}
