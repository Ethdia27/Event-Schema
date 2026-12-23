import type { CompatibilityReport, Severity, Verdict } from '@eventschema/compatibility';
import type {
  CompatibilityPolicy,
  Dependency,
  DependencyRole,
  EnvironmentKind,
  Evidence,
  HealthStatus,
  UniversalSchema,
  VersionState,
} from '@eventschema/core';
import type { DownstreamService } from '@eventschema/graph';

export interface ImpactInput {
  event: { namespace: string; name: string };
  /** `version` is null for a schema that has not been submitted yet. */
  proposed: { version: number | null; schema: UniversalSchema };
  /** Published and deprecated versions, in any order. */
  versions: ReadonlyArray<{ version: number; schema: UniversalSchema; state: VersionState }>;
  policy: CompatibilityPolicy;
  /** Known producers and consumers of the event. */
  dependencies: readonly Dependency[];
  /** Services reachable through further events, from `EventGraph.downstream`. */
  downstream?: readonly DownstreamService[];
}

/**
 * - `breaks`: the service cannot read, or its data cannot be read, once the version is in use.
 * - `at_risk`: readable, but values may be lost or misread.
 * - `unknown`: the version in use is unknown, or compatibility cannot be proven.
 * - `structurally_compatible`: no structural problem was found.
 */
export type ServiceStatus = 'breaks' | 'at_risk' | 'unknown' | 'structurally_compatible';

export interface FieldProblem {
  path: string;
  category: string;
  verdict: Verdict;
  reason: string;
  recommendation: string;
}

export interface ServiceImpact {
  service: { id: string; name: string; application: string | null; owner: string | null };
  role: DependencyRole;
  environment: string;
  environmentKind: EnvironmentKind;
  evidence: Evidence;
  health: HealthStatus;
  status: ServiceStatus;
  severity: Severity;
  /** One entry for each version the service is known to use. */
  versions: Array<{ version: number; deprecated: boolean; verdict: Verdict; problems: FieldProblem[] }>;
  explanation: string;
}

export type OverallImpact = 'breaking' | 'at_risk' | 'review_required' | 'no_structural_impact_found';

export type RolloutOrder = 'any_order' | 'consumers_first' | 'producers_first' | 'expand_and_contract';

export interface MigrationStep {
  order: number;
  title: string;
  detail: string;
  services: string[];
}

export interface ImpactReport {
  event: { namespace: string; name: string };
  proposedVersion: number | null;
  /** The version before the proposed one. Null for a first version. */
  baseVersion: number | null;
  status: OverallImpact;
  severity: Severity;
  summary: string;
  compatibility: CompatibilityReport;
  /** Distinct services with a status other than `structurally_compatible`. */
  affected: { consumers: number; producers: number; services: string[] };
  consumers: ServiceImpact[];
  producers: ServiceImpact[];
  incompatibleFields: Array<FieldProblem & { services: string[] }>;
  environments: Array<{
    environment: string;
    kind: EnvironmentKind;
    breaks: number;
    atRisk: number;
    unknown: number;
  }>;
  /** Services that consume events produced by direct consumers. Shown for orientation only. */
  indirect: Array<{ service: string; depth: number; path: string[] }>;
  migration: { order: RolloutOrder; rationale: string; steps: MigrationStep[] };
  evidence: { declaredOnly: number; observedOnly: number; both: number };
  caveats: string[];
}
