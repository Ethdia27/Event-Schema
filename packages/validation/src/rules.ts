import { evaluate, matchesName, type RegExpFactory } from '@eventschema/core';
import type { ValidationIssue } from '@eventschema/schema-engine';
import type { PayloadRule, RuleContext } from './types.js';

export function applyRules(
  rules: readonly PayloadRule[],
  payload: unknown,
  context: RuleContext,
  regExp?: RegExpFactory,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const rule of rules) {
    if (!matchesName(rule.events, context.event)) continue;
    const severity = rule.severity ?? 'error';
    if ('expression' in rule) {
      if (!evaluate(rule.expression, payload, regExp)) {
        issues.push({ path: rule.path ?? '', code: `rule:${rule.id}`, message: rule.message, severity });
      }
      continue;
    }
    for (const found of rule.validate(payload, context)) {
      issues.push({ path: found.path ?? '', code: `rule:${rule.id}`, message: found.message, severity });
    }
  }
  return issues;
}
