import {
  BEHAVIOUR_CAVEAT,
  type Change,
  type Comparison,
  CompatibilityEngine,
  type Direction,
  isProven,
  type Severity,
  worst,
} from '@eventschema/compatibility';
import { compareStrings, type Dependency } from '@eventschema/core';
import { planMigration } from './migration.js';
import type {
  FieldProblem,
  ImpactInput,
  ImpactReport,
  OverallImpact,
  ServiceImpact,
  ServiceStatus,
} from './types.js';

const SEVERITIES: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];
const STATUS_ORDER: ServiceStatus[] = ['breaks', 'unknown', 'at_risk', 'structurally_compatible'];
const maxSeverity = (all: Severity[]): Severity =>
  all.reduce((a, b) => (SEVERITIES.indexOf(b) > SEVERITIES.indexOf(a) ? b : a), 'info');

/**
 * Predicts what a proposed version means for the services known to use an event.
 *
 * A consumer is affected when the version it runs cannot read data written with the proposed version. A
 * producer is affected when data written with the version it runs cannot be read by consumers that have
 * moved to the proposed version.
 */
export class ImpactAnalyzer {
  readonly #compatibility: CompatibilityEngine;

  constructor(compatibility = new CompatibilityEngine()) {
    this.#compatibility = compatibility;
  }

  analyze(input: ImpactInput): ImpactReport {
    const versions = [...input.versions].sort((a, b) => a.version - b.version);
    const comparisons = new Map<number, Comparison>();
    const compareWith = (version: number): Comparison | undefined => {
      const existing = versions.find((v) => v.version === version);
      if (!existing) return undefined;
      let comparison = comparisons.get(version);
      if (!comparison) {
        comparison = this.#compatibility.compare(existing.schema, input.proposed.schema);
        comparisons.set(version, comparison);
      }
      return comparison;
    };
    // A stored version is judged as it was when it was new: against the versions before it.
    const { version: number } = input.proposed;
    const earlier = number === null ? versions : versions.filter((v) => v.version < number);
    const compatibility = this.#compatibility.check({
      policy: input.policy,
      candidate: input.proposed.schema,
      history: earlier,
    });
    const deprecated = new Set(versions.filter((v) => v.state === 'deprecated').map((v) => v.version));
    const known = versions.map((v) => v.version);

    const assess = (role: 'consumer' | 'producer'): ServiceImpact[] =>
      input.dependencies
        .filter((d) => d.role === role)
        .map((d) =>
          assessDependency(d, role === 'consumer' ? 'forward' : 'backward', compareWith, deprecated, known),
        )
        .sort(
          (a, b) =>
            STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
            SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) ||
            compareStrings(a.service.name, b.service.name) ||
            compareStrings(a.environment, b.environment),
        );
    const consumers = assess('consumer');
    const producers = assess('producer');
    const all = [...consumers, ...producers];
    const affected = all.filter((s) => s.status !== 'structurally_compatible');
    const distinct = (list: ServiceImpact[]) =>
      [...new Set(list.map((s) => s.service.name))].sort(compareStrings);

    const status = overall(all, compatibility.status);
    const severity = maxSeverity([
      ...affected.map((s) => s.severity),
      ...(compatibility.compatible ? [] : compatibility.changes.map((c) => c.severity)),
    ]);
    const affectedConsumers = distinct(consumers.filter((s) => s.status !== 'structurally_compatible'));
    const affectedProducers = distinct(producers.filter((s) => s.status !== 'structurally_compatible'));
    const evidence = {
      declaredOnly: input.dependencies.filter((d) => d.evidence === 'declared').length,
      observedOnly: input.dependencies.filter((d) => d.evidence === 'observed').length,
      both: input.dependencies.filter((d) => d.evidence === 'both').length,
    };
    const base = earlier.at(-1)?.version ?? null;
    return {
      event: input.event,
      proposedVersion: input.proposed.version,
      baseVersion: base,
      status,
      severity,
      summary: summarise(status, input, consumers, affectedConsumers, affectedProducers),
      compatibility,
      affected: {
        consumers: affectedConsumers.length,
        producers: affectedProducers.length,
        services: distinct(affected),
      },
      consumers,
      producers,
      incompatibleFields: collectFields(affected),
      environments: byEnvironment(all),
      indirect: (input.downstream ?? [])
        .filter((d) => d.depth > 1)
        .map((d) => ({ service: d.service.name, depth: d.depth, path: d.path })),
      migration: planMigration({
        comparison: base === null ? undefined : compareWith(base),
        consumers,
        producers,
      }),
      evidence,
      caveats: caveats(input, consumers),
    };
  }
}

function assessDependency(
  dependency: Dependency,
  direction: Direction,
  compareWith: (version: number) => Comparison | undefined,
  deprecated: ReadonlySet<number>,
  known: number[],
): ServiceImpact {
  const active = dependency.activeVersions;
  // Without a known version, look at every version the service might be using.
  const candidates = active.length > 0 ? active : known;
  const versions = candidates.map((version) => {
    const comparison = compareWith(version);
    return {
      version,
      deprecated: deprecated.has(version),
      verdict: comparison ? comparison[direction] : ('unknown' as const),
      problems: comparison ? problemsOf(comparison.changes, direction) : [],
    };
  });
  const verdict = worst(...versions.map((v) => v.verdict));
  const status: ServiceStatus =
    active.length === 0 && verdict !== 'compatible'
      ? 'unknown'
      : verdict === 'incompatible'
        ? 'breaks'
        : verdict === 'unknown'
          ? 'unknown'
          : verdict === 'warning'
            ? 'at_risk'
            : 'structurally_compatible';
  const production = dependency.environmentKind === 'production';
  const severity: Severity =
    status === 'breaks'
      ? production
        ? 'critical'
        : 'high'
      : status === 'unknown'
        ? production
          ? 'high'
          : 'medium'
        : status === 'at_risk'
          ? production
            ? 'medium'
            : 'low'
          : 'info';
  return {
    service: dependency.service,
    role: dependency.role,
    environment: dependency.environment,
    environmentKind: dependency.environmentKind,
    evidence: dependency.evidence,
    health: dependency.health.status,
    status,
    severity,
    versions: active.length > 0 ? versions : versions.filter((v) => v.verdict !== 'compatible'),
    explanation: explain(
      dependency,
      status,
      versions.filter((v) => v.verdict === verdict).map((v) => v.version),
    ),
  };
}

function problemsOf(changes: Change[], direction: Direction): FieldProblem[] {
  return changes
    .filter((c) => c[direction].verdict !== 'compatible')
    .flatMap((c) =>
      c.affectedFields.map((path) => ({
        path,
        category: c.category,
        verdict: c[direction].verdict,
        reason: c[direction].reason,
        recommendation: c.recommendation,
      })),
    );
}

function explain(dependency: Dependency, status: ServiceStatus, versions: number[]): string {
  const { name } = dependency.service;
  const source = { declared: 'declared', observed: 'observed in telemetry', both: 'declared and observed' }[
    dependency.evidence
  ];
  const using = `version ${versions.join(', ')} (${source})`;
  const consumer = dependency.role === 'consumer';
  if (dependency.activeVersions.length === 0) {
    return status === 'structurally_compatible'
      ? `The version ${name} uses is not known, but the proposal is structurally compatible with every existing version.`
      : `The version ${name} uses is not known. The proposal is not proven compatible with ${using.replace(/ \(.*/, '')}, which it may be using.`;
  }
  switch (status) {
    case 'breaks':
      return consumer
        ? `${name} uses ${using} and cannot read data written with the proposed version.`
        : `${name} writes ${using}, which consumers on the proposed version cannot read.`;
    case 'at_risk':
      return consumer
        ? `${name} uses ${using}. It can read the new data, but some values may be lost or misread.`
        : `${name} writes ${using}. Consumers on the proposed version can read it, but some values may be lost or misread.`;
    case 'unknown':
      return `${name} uses ${using}. Whether that works with the proposed version cannot be proven.`;
    case 'structurally_compatible':
      return `${name} uses ${using}. No structural problem was found.`;
  }
}

function overall(
  all: ServiceImpact[],
  compatibility: ImpactReport['compatibility']['status'],
): OverallImpact {
  const has = (status: ServiceStatus) => all.some((s) => s.status === status);
  if (has('breaks') || compatibility === 'incompatible') return 'breaking';
  if (has('unknown') || compatibility === 'review_required') return 'review_required';
  if (has('at_risk') || compatibility === 'compatible_with_warnings') return 'at_risk';
  return 'no_structural_impact_found';
}

function collectFields(affected: ServiceImpact[]): ImpactReport['incompatibleFields'] {
  const fields = new Map<string, FieldProblem & { services: Set<string> }>();
  for (const impact of affected) {
    for (const problem of impact.versions.flatMap((v) => v.problems)) {
      if (isProven(problem.verdict)) continue;
      const key = `${problem.path}|${problem.category}|${problem.reason}`;
      const entry = fields.get(key) ?? { ...problem, services: new Set<string>() };
      entry.services.add(impact.service.name);
      fields.set(key, entry);
    }
  }
  return [...fields.values()]
    .map((f) => ({ ...f, services: [...f.services].sort(compareStrings) }))
    .sort(
      (a, b) =>
        compareStrings(a.path, b.path) ||
        compareStrings(a.category, b.category) ||
        compareStrings(a.reason, b.reason),
    );
}

function byEnvironment(all: ServiceImpact[]): ImpactReport['environments'] {
  const environments = new Map<string, ImpactReport['environments'][number]>();
  for (const { environment, environmentKind: kind, status } of all) {
    const entry = environments.get(environment) ?? { environment, kind, breaks: 0, atRisk: 0, unknown: 0 };
    if (status === 'breaks') entry.breaks++;
    if (status === 'at_risk') entry.atRisk++;
    if (status === 'unknown') entry.unknown++;
    environments.set(environment, entry);
  }
  return [...environments.values()].sort((a, b) => compareStrings(a.environment, b.environment));
}

function summarise(
  status: OverallImpact,
  input: ImpactInput,
  consumers: ServiceImpact[],
  affectedConsumers: string[],
  affectedProducers: string[],
): string {
  const label = input.proposed.version === null ? 'The proposed schema' : `Version ${input.proposed.version}`;
  const total = new Set(consumers.map((c) => c.service.name)).size;
  const breaking = new Set(consumers.filter((c) => c.status === 'breaks').map((c) => c.service.name)).size;
  switch (status) {
    case 'breaking':
      return breaking > 0
        ? `${label} breaks ${breaking} of ${total} known ${total === 1 ? 'consumer' : 'consumers'}.`
        : affectedProducers.length > 0
          ? `${label} cannot read data still written by: ${affectedProducers.join(', ')}.`
          : `${label} violates the ${input.policy} policy, although no known service is directly affected.`;
    case 'review_required':
      return `The effect of ${label.toLowerCase()} on ${affectedConsumers.length + affectedProducers.length} known ${affectedConsumers.length + affectedProducers.length === 1 ? 'service' : 'services'} cannot be determined automatically.`;
    case 'at_risk':
      return `${label} is readable everywhere, but values may be lost or misread.`;
    case 'no_structural_impact_found':
      return total === 0
        ? `No consumers of ${input.event.name} are known, so no impact could be assessed.`
        : `No structural problem was found for ${total} known ${total === 1 ? 'consumer' : 'consumers'}.`;
  }
}

function caveats(input: ImpactInput, consumers: ServiceImpact[]): string[] {
  const out = [BEHAVIOUR_CAVEAT];
  out.push(
    consumers.length === 0
      ? 'No service has declared or reported that it consumes this event. That does not show that nobody does.'
      : 'Only services that declared their dependency or report telemetry are considered. Others may exist.',
  );
  if (input.dependencies.some((d) => d.evidence === 'declared')) {
    out.push(
      'Some dependencies are declared but have not been observed, so the versions given for them are unconfirmed.',
    );
  }
  if (consumers.some((c) => c.health === 'stale')) {
    out.push(
      'Some consumers have not reported telemetry recently and may have moved to another version or been shut down.',
    );
  }
  return out;
}
