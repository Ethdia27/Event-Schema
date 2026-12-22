import type { Change, CompatibilityReport, Severity, Verdict } from '@eventschema/compatibility';
import { type Dependency, type FieldSummary, formatEventRef } from '@eventschema/core';
import type { GovernanceResult } from '@eventschema/governance';
import type { ImpactReport, ServiceStatus } from '@eventschema/impact-analysis';
import type { ValidationResult } from '@eventschema/validation';
import { type Output, type Style, style, wrap } from './output.js';

const VERDICT: Record<Verdict, Style> = {
  compatible: 'green',
  warning: 'yellow',
  unknown: 'yellow',
  incompatible: 'red',
};
const SEVERITY: Record<Severity, Style> = {
  critical: 'red',
  high: 'red',
  medium: 'yellow',
  low: 'cyan',
  info: 'dim',
};
const SERVICE: Record<ServiceStatus, Style> = {
  breaks: 'red',
  at_risk: 'yellow',
  unknown: 'yellow',
  structurally_compatible: 'green',
};

export const good = (text: string): string => `${style('✓', 'green')} ${text}`;
export const bad = (text: string): string => `${style('✗', 'red')} ${text}`;
export const caution = (text: string): string => `${style('!', 'yellow')} ${text}`;
export const words = (value: string): string => value.replaceAll('_', ' ');

export function printChanges(out: Output, changes: readonly Change[], only?: ReadonlySet<string>): void {
  for (const change of changes) {
    if (only && !only.has(change.id)) continue;
    out.line();
    out.line(
      `  ${style(change.severity.toUpperCase(), SEVERITY[change.severity])}  ${style(change.path || '(root)', 'bold')}  ${change.summary}`,
    );
    out.line(
      `    backward ${style(change.backward.verdict, VERDICT[change.backward.verdict])}, forward ${style(change.forward.verdict, VERDICT[change.forward.verdict])}${change.confidence === 'inferred' ? ', recognised by similarity' : ''}`,
    );
    out.line(wrap(change.explanation, '    '));
    if (change.affectedFields.length > 1)
      out.line(
        wrap(
          `Affects ${change.affectedFields.join(', ')}${change.affectedFieldsOmitted > 0 ? ` and ${change.affectedFieldsOmitted} more` : ''}.`,
          '    ',
        ),
      );
    if (change.recommendation) out.line(wrap(`→ ${change.recommendation}`, '    '));
  }
}

export function printCompatibility(out: Output, report: CompatibilityReport): void {
  const mark = report.compatible ? (report.status === 'compatible' ? good : caution) : bad;
  out.line(mark(report.summary));
  const compared = report.checks.map((c) => `v${c.against}`).join(', ');
  if (compared) out.line(style(`  Policy ${report.policy}, compared with ${compared}`, 'dim'));
  printChanges(out, report.changes);
  // With a transitive policy, older versions can object to things that the newest one accepts.
  const listed = new Set(report.changes.map((c) => c.id));
  const older = report.violations.filter((v) => !listed.has(v.changeId));
  for (const v of older)
    out.line(
      `\n  ${style(v.path || '(root)', 'bold')}  not ${v.direction} compatible with v${v.against}\n${wrap(v.reason, '    ')}`,
    );
  out.line();
  out.line(style(wrap(report.caveat, '  '), 'dim'));
}

export function printGovernance(out: Output, governance: GovernanceResult | null): void {
  for (const v of governance?.violations ?? []) {
    out.line(`${v.enforcement === 'block' ? bad(v.message) : caution(v.message)}`);
    out.line(style(wrap(`Policy "${v.policyName}". ${v.explanation}`, '    '), 'dim'));
    if (v.remediation) out.line(wrap(`→ ${v.remediation}`, '    '));
  }
}

export function printFields(out: Output, fields: readonly FieldSummary[]): void {
  out.table(
    ['FIELD', 'TYPE', 'REQUIRED', 'DESCRIPTION'],
    fields.map((f) => [
      `${'  '.repeat(f.depth)}${f.name}${f.deprecated ? style(' deprecated', 'yellow') : ''}`,
      f.nullable ? `${f.type} | null` : f.type,
      f.required ? 'yes' : 'no',
      f.description && f.description.length > 60 ? `${f.description.slice(0, 57)}...` : f.description,
    ]),
  );
}

export function printDependencies(out: Output, dependencies: readonly Dependency[]): void {
  out.table(
    ['SERVICE', 'EVENT', 'ROLE', 'ENVIRONMENT', 'VERSIONS', 'EVIDENCE', 'HEALTH'],
    dependencies.map((d) => [
      d.service.name,
      formatEventRef({ namespace: d.namespace, name: d.event }),
      d.role,
      d.environment,
      d.activeVersions.map((v) => `v${v}`).join(', '),
      d.evidence === 'both' ? 'declared and observed' : d.evidence,
      d.health.status,
    ]),
  );
}

export function printValidation(out: Output, label: string, result: ValidationResult): void {
  const schema = result.schema ? style(` (${result.schema.event} v${result.schema.version})`, 'dim') : '';
  out.line(
    `${result.valid ? (result.warnings.length > 0 ? caution(label) : good(label)) : bad(label)}${schema}${result.valid ? '' : `  ${result.message}`}`,
  );
  for (const issue of [...result.errors, ...result.warnings])
    out.line(`    ${style(issue.path || '(root)', 'bold')}  ${issue.message}`);
  if (result.omittedIssues > 0) out.line(`    and ${result.omittedIssues} more`);
}

export function printImpact(out: Output, report: ImpactReport): void {
  const isFine = report.status === 'no_structural_impact_found';
  const event = `${formatEventRef(report.event)}${report.proposedVersion ? ` v${report.proposedVersion}` : ' (proposed)'}`;
  out.line(
    `${isFine ? good(event) : report.status === 'breaking' ? bad(event) : caution(event)}: ${style(words(report.status), isFine ? 'green' : report.status === 'breaking' ? 'red' : 'yellow')}, severity ${report.severity}`,
  );
  out.line(wrap(report.summary, '  '));
  const services = [...report.consumers, ...report.producers];
  if (services.length > 0) {
    out.line();
    out.table(
      ['SERVICE', 'ROLE', 'ENVIRONMENT', 'USES', 'EVIDENCE', 'RESULT'],
      services.map((s) => [
        s.service.name,
        s.role,
        s.environment,
        s.versions.map((v) => `v${v.version}`).join(', '),
        s.evidence,
        style(words(s.status), SERVICE[s.status]),
      ]),
    );
  }
  if (report.incompatibleFields.length > 0) {
    out.line(`\n${style('Fields', 'bold')}`);
    for (const f of report.incompatibleFields)
      out.line(
        `  ${style(f.path || '(root)', 'bold')}  ${f.reason}\n${style(wrap(`Affects ${f.services.join(', ')}`, '    '), 'dim')}`,
      );
  }
  if (report.indirect.length > 0)
    out.line(`\n${wrap(`Further downstream: ${report.indirect.map((i) => i.service).join(', ')}`, '  ')}`);
  if (report.migration.steps.length > 0 && !isFine) {
    out.line(`\n${style('Migration', 'bold')}  ${words(report.migration.order)}`);
    out.line(wrap(report.migration.rationale, '  '));
    for (const step of report.migration.steps)
      out.line(`  ${step.order}. ${style(step.title, 'bold')}\n${wrap(step.detail, '     ')}`);
  }
  out.line();
  for (const caveat of report.caveats) out.line(style(wrap(caveat, '  '), 'dim'));
}
