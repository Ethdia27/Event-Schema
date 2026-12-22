import type { JsonObject, JsonValue } from './json.js';

/** All timestamps are ISO 8601 strings in UTC, in storage records as well as API responses. */
export type Timestamp = string;

export const SCHEMA_FORMATS = ['json-schema', 'avro', 'protobuf', 'asyncapi', 'cloudevents'] as const;
export type BuiltInFormat = (typeof SCHEMA_FORMATS)[number];

export const COMPATIBILITY_POLICIES = [
  'BACKWARD',
  'FORWARD',
  'FULL',
  'BACKWARD_TRANSITIVE',
  'FORWARD_TRANSITIVE',
  'FULL_TRANSITIVE',
  'NONE',
] as const;
export type CompatibilityPolicy = (typeof COMPATIBILITY_POLICIES)[number];

/** Options a format needs to interpret a source, e.g. which Protobuf message is the event. */
export type FormatOptions = Record<string, string | boolean>;

export const ROLES = ['viewer', 'reporter', 'developer', 'maintainer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Actor {
  type: 'api_key' | 'user' | 'system';
  id: string;
  name: string;
}

export interface OrganisationSettings {
  defaultCompatibilityPolicy: CompatibilityPolicy;
  /** Whether the person who submitted a version may approve it. */
  allowSelfApproval: boolean;
  /** A schema can only be deleted once its versions are deprecated. */
  deletionRequiresDeprecation: boolean;
  /** Days a deleted schema is kept before it can be purged. */
  deletionRetentionDays: number;
  /** Hours without telemetry after which an observed dependency is considered stale. */
  staleAfterHours: number;
  /** Share of failed messages above which a consumer or producer is considered failing. */
  failingErrorRate: number;
}

export const DEFAULT_SETTINGS: OrganisationSettings = {
  defaultCompatibilityPolicy: 'BACKWARD',
  allowSelfApproval: false,
  deletionRequiresDeprecation: true,
  deletionRetentionDays: 30,
  staleAfterHours: 168,
  failingErrorRate: 0.05,
};

export interface Organisation {
  id: string;
  slug: string;
  name: string;
  settings: OrganisationSettings;
  createdAt: Timestamp;
}

export interface User {
  id: string;
  email: string;
  name: string;
  createdAt: Timestamp;
}

export interface Member extends User {
  role: Role;
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  description: string;
  createdAt: Timestamp;
}

export interface Namespace {
  id: string;
  projectId: string;
  name: string;
  description: string;
  owner: string | null;
  /** Overrides the organisation default for schemas created in this namespace. */
  compatibilityPolicy: CompatibilityPolicy | null;
  createdAt: Timestamp;
}

export interface SchemaRecord {
  id: string;
  namespace: string;
  /** Event name. Unique within a namespace. */
  name: string;
  format: string;
  description: string;
  owner: string | null;
  compatibilityPolicy: CompatibilityPolicy;
  tags: string[];
  metadata: JsonObject;
  status: 'active' | 'deprecated' | 'deleted';
  /** Highest published version, or null while the first version awaits approval. */
  latestVersion: number | null;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  deletedAt: Timestamp | null;
}

/** A named event. Exists as soon as a schema or a service refers to it. */
export interface EventRecord {
  id: string;
  namespace: string;
  name: string;
  createdAt: Timestamp;
}

export type VersionState = 'pending_approval' | 'published' | 'deprecated' | 'rejected';

export interface Deprecation {
  message: string;
  migrationPlan: string | null;
  replacementVersion: number | null;
  sunsetAt: Timestamp | null;
  deprecatedAt: Timestamp;
  deprecatedBy: string;
}

/** The content of a version (source, format options, fingerprint) never changes once stored. */
export interface SchemaVersionRecord {
  id: string;
  schemaId: string;
  version: number;
  state: VersionState;
  source: string;
  formatOptions: FormatOptions;
  /** Hash of the normalised schema. Formatting changes do not alter it. */
  fingerprint: string;
  changelog: string;
  createdBy: string;
  createdAt: Timestamp;
  publishedAt: Timestamp | null;
  deprecation: Deprecation | null;
}

export type DependencyRole = 'producer' | 'consumer';
export type EnvironmentKind = 'production' | 'staging' | 'development' | 'test';

export interface Environment {
  id: string;
  name: string;
  kind: EnvironmentKind;
  createdAt: Timestamp;
}

export interface ServiceRecord {
  id: string;
  name: string;
  /** Application or product the service belongs to. */
  application: string | null;
  description: string;
  owner: string | null;
  tags: string[];
  metadata: JsonObject;
  /** `observed` services were first seen in telemetry and nobody has registered them yet. */
  origin: 'registered' | 'observed';
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** A statement by a person or a pipeline that a service produces or consumes an event. */
export interface Declaration {
  id: string;
  serviceId: string;
  namespace: string;
  event: string;
  role: DependencyRole;
  environment: string;
  /** Null when the declaring party did not say which version it uses. */
  version: number | null;
  declaredBy: string;
  declaredAt: Timestamp;
}

/** Aggregated telemetry for one service, event, role, environment and version. */
export interface Observation {
  id: string;
  serviceId: string;
  namespace: string;
  event: string;
  role: DependencyRole;
  environment: string;
  /** Null when the message carried no recognisable version. */
  version: number | null;
  messageCount: number;
  errorCount: number;
  firstSeenAt: Timestamp;
  lastSeenAt: Timestamp;
}

/** Usage within one hour, for history charts and health. */
export interface UsageBucket {
  /** Start of the UTC hour. */
  bucket: Timestamp;
  serviceId: string;
  namespace: string;
  event: string;
  role: DependencyRole;
  environment: string;
  version: number | null;
  messageCount: number;
  errorCount: number;
}

export type Evidence = 'declared' | 'observed' | 'both';
export type HealthStatus = 'healthy' | 'failing' | 'stale' | 'unknown';

export interface DependencyHealth {
  status: HealthStatus;
  reason: string;
}

/** Declared and observed evidence for one service, event, role and environment, side by side. */
export interface Dependency {
  service: { id: string; name: string; application: string | null; owner: string | null };
  namespace: string;
  event: string;
  role: DependencyRole;
  environment: string;
  environmentKind: EnvironmentKind;
  evidence: Evidence;
  declared: { version: number | null; declaredBy: string; declaredAt: Timestamp } | null;
  observed: Array<
    Pick<Observation, 'version' | 'messageCount' | 'errorCount' | 'firstSeenAt' | 'lastSeenAt'>
  >;
  /** Versions in current use: recent observations if there are any, otherwise the declared version. */
  activeVersions: number[];
  health: DependencyHealth;
}

export type ApprovalState = 'pending' | 'approved' | 'rejected';

export interface ApprovalRecord {
  id: string;
  schemaId: string;
  version: number;
  state: ApprovalState;
  /** Why the version could not be published directly. */
  reasons: string[];
  /** Identifies who asked, so that others have to decide. */
  requesterId: string;
  requestedBy: string;
  requestedAt: Timestamp;
  decidedBy: string | null;
  decidedAt: Timestamp | null;
  comment: string | null;
}

export type Enforcement = 'block' | 'require_approval' | 'warn' | 'off';

export interface GovernancePolicyRecord {
  id: string;
  name: string;
  description: string;
  type: string;
  config: JsonObject;
  enforcement: Enforcement;
  /** Namespace patterns the policy applies to (`*` wildcard). Empty means every namespace. */
  namespaces: string[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Everything that ends up in the audit log. */
export const AUDIT_ACTIONS = [
  'schema.registered',
  'schema.updated',
  'schema.deprecated',
  'schema.deleted',
  'schema.restored',
  'schema.purged',
  'version.submitted',
  'version.published',
  'version.approved',
  'version.rejected',
  'version.refused',
  'version.deprecated',
  'version.restored',
  'service.registered',
  'service.updated',
  'service.deleted',
  'dependencies.declared',
  'dependency.withdrawn',
  'policy.created',
  'policy.updated',
  'policy.deleted',
  'member.saved',
  'member.removed',
  'api_key.created',
  'api_key.revoked',
  'project.created',
  'namespace.saved',
  'environment.saved',
  'settings.updated',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditRecord {
  id: string;
  actor: Actor;
  /** One of `AUDIT_ACTIONS`; a newer server may record others. */
  action: string;
  targetType: string;
  targetId: string;
  targetName: string;
  details: JsonValue;
  requestId: string | null;
  createdAt: Timestamp;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  /** Leading characters of the key, for recognition. The key itself is never stored. */
  prefix: string;
  role: Role;
  userId: string | null;
  createdBy: string;
  createdAt: Timestamp;
  expiresAt: Timestamp | null;
  lastUsedAt: Timestamp | null;
  revokedAt: Timestamp | null;
}

export type ValidationOutcome =
  | 'valid'
  | 'invalid_payload'
  | 'unknown_schema'
  | 'deprecated_schema'
  | 'unsupported_format'
  | 'compatibility_violation';

export interface ValidationBucket {
  bucket: Timestamp;
  schemaId: string;
  version: number;
  outcome: ValidationOutcome;
  count: number;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** Stored result of comparing a candidate with the existing versions of a schema. */
export interface CompatibilityCheckRecord {
  id: string;
  schemaId: string;
  /** Null when the candidate was only checked, or was refused and never stored. */
  version: number | null;
  policy: CompatibilityPolicy;
  status: string;
  compatible: boolean;
  against: number[];
  /** The full report, as returned at the time of the check. */
  report: JsonValue;
  createdBy: string;
  createdAt: Timestamp;
}

export interface MembershipRecord {
  id: string;
  userId: string;
  role: Role;
  createdAt: Timestamp;
}
