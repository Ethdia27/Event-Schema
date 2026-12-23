import type { ChangeCategory, Ruling, Severity, Verdict } from './types.js';

const RANK: Record<Verdict, number> = { compatible: 0, warning: 1, unknown: 2, incompatible: 3 };

export const worst = (...verdicts: Verdict[]): Verdict => worstOf(verdicts);

export function worstOf(verdicts: readonly Verdict[]): Verdict {
  return verdicts.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'compatible' as Verdict);
}

export const isProven = (verdict: Verdict): boolean => verdict === 'compatible' || verdict === 'warning';

export const ok = (rule: string, reason: string): Ruling => ({ verdict: 'compatible', rule, reason });
export const warn = (rule: string, reason: string): Ruling => ({ verdict: 'warning', rule, reason });
export const unknown = (rule: string, reason: string): Ruling => ({ verdict: 'unknown', rule, reason });
export const broken = (rule: string, reason: string): Ruling => ({ verdict: 'incompatible', rule, reason });

const NOTABLE = new Set<ChangeCategory>([
  'default_changed',
  'requirement_changed',
  'nullability_changed',
  'type_changed',
]);

/** Severity depends only on the change itself, never on the policy in force. */
export function severityOf(category: ChangeCategory, backward: Verdict, forward: Verdict): Severity {
  if (backward === 'incompatible' && forward === 'incompatible') return 'critical';
  if (backward === 'incompatible' || forward === 'incompatible') return 'high';
  if (worst(backward, forward) !== 'compatible') return 'medium';
  return NOTABLE.has(category) ? 'low' : 'info';
}
