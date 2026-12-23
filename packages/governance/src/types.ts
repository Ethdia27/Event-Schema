import type { CompatibilityReport } from '@eventschema/compatibility';
import type {
  CompatibilityPolicy,
  Deprecation,
  Enforcement,
  EnvironmentKind,
  JsonObject,
  RegExpFactory,
  UniversalSchema,
  VersionState,
} from '@eventschema/core';

/** The moments at which policies are evaluated. */
export type GovernanceStage =
  'schema.register' | 'schema.update' | 'version.submit' | 'version.deprecate' | 'dependency.declare';

export const GOVERNANCE_STAGES: readonly GovernanceStage[] = [
  'schema.register',
  'schema.update',
  'version.submit',
  'version.deprecate',
  'dependency.declare',
];

/** What a policy can look at. Only the parts relevant to the stage are present. */
export interface GovernanceSubject {
  stage: GovernanceStage;
  schema: {
    namespace: string;
    name: string;
    format: string;
    description: string;
    owner: string | null;
    tags: string[];
    metadata: JsonObject;
    /** Null for a dependency on an event that has no schema. */
    compatibilityPolicy: CompatibilityPolicy | null;
  };
  version?: { number: number; changelog: string };
  model?: UniversalSchema;
  compatibility?: CompatibilityReport;
  deprecation?: Pick<Deprecation, 'message' | 'migrationPlan' | 'replacementVersion' | 'sunsetAt'>;
  dependency?: {
    service: string;
    role: 'producer' | 'consumer';
    environment: string;
    environmentKind: EnvironmentKind;
    version: number | null;
    versionState: VersionState | null;
  };
}

export interface Finding {
  message: string;
  /** Field or attribute the finding is about. */
  path?: string;
  remediation: string;
}

export interface EvaluationContext {
  now: Date;
  regExp: RegExpFactory;
}

/**
 * A kind of policy. `parseConfig` checks and completes the stored configuration, so that a broken
 * policy is refused when it is saved rather than when it is needed.
 */
export interface PolicyType<C = unknown> {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly stages: readonly GovernanceStage[];
  /** A configuration that works, to start from. */
  readonly example: JsonObject;
  parseConfig(config: JsonObject, context: Pick<EvaluationContext, 'regExp'>): C;
  evaluate(config: C, subject: GovernanceSubject, context: EvaluationContext): Finding[];
}

export interface PolicyDefinition {
  id: string;
  name: string;
  description: string;
  type: string;
  config: JsonObject;
  enforcement: Enforcement;
  namespaces: string[];
}

export interface PolicyViolation extends Finding {
  policyId: string;
  policyName: string;
  policyType: string;
  enforcement: Exclude<Enforcement, 'off'>;
  /** Why the organisation has this policy. */
  explanation: string;
}

export interface GovernanceResult {
  stage: GovernanceStage;
  /** False when a blocking policy is violated. */
  allowed: boolean;
  /** True when the action may proceed only after someone approves it. */
  requiresApproval: boolean;
  violations: PolicyViolation[];
  /** Names of the policies that applied, including those that passed. */
  evaluated: string[];
}
