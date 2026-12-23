import type {
  Actor,
  CompatibilityPolicy,
  DependencyRole,
  Deprecation,
  Enforcement,
  EnvironmentKind,
  FormatOptions,
  JsonObject,
  JsonValue,
  OrganisationSettings,
  Role,
  SchemaRecord,
  ServiceRecord,
  ValidationOutcome,
  VersionState,
} from '@eventschema/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
} from 'drizzle-orm/pg-core';

/** Identifiers and names compare byte by byte, whatever the locale of the database is. */
const key = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });

/** `timestamptz` that reads and writes ISO 8601 strings in UTC. */
const time = customType<{ data: string; driverData: string | Date }>({
  dataType: () => 'timestamp (3) with time zone',
  fromDriver: (value) => new Date(value).toISOString(),
});

const orgId = () =>
  key('org_id')
    .notNull()
    .references(() => organisations.id);

export const organisations = pgTable('organisations', {
  id: key('id').primaryKey(),
  slug: key('slug').notNull().unique('organisations_slug_key'),
  name: text('name').notNull(),
  settings: jsonb('settings').$type<OrganisationSettings>().notNull(),
  createdAt: time('created_at').notNull(),
});

/** People, as one organisation knows them. Two organisations never share a record of the same person. */
export const users = pgTable(
  'users',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    /** Stored in lower case. */
    email: text('email').notNull(),
    name: text('name').notNull(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [unique('users_email_key').on(t.orgId, t.email), unique('users_org_id_key').on(t.orgId, t.id)],
);

export const memberships = pgTable(
  'memberships',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    userId: key('user_id').notNull(),
    role: text('role').$type<Role>().notNull(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [
    unique('memberships_key').on(t.orgId, t.userId),
    foreignKey({
      name: 'memberships_user_fk',
      columns: [t.orgId, t.userId],
      foreignColumns: [users.orgId, users.id],
    }),
  ],
);

export const projects = pgTable(
  'projects',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    slug: key('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [unique('projects_key').on(t.orgId, t.slug), unique('projects_org_id_key').on(t.orgId, t.id)],
);

export const namespaces = pgTable(
  'namespaces',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    projectId: key('project_id').notNull(),
    name: key('name').notNull(),
    description: text('description').notNull(),
    owner: text('owner'),
    compatibilityPolicy: text('compatibility_policy').$type<CompatibilityPolicy>(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [
    unique('namespaces_key').on(t.orgId, t.name),
    // Every reference between tenant tables includes the organisation, so none can cross the border.
    foreignKey({
      name: 'namespaces_project_fk',
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }),
  ],
);

export const environments = pgTable(
  'environments',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    name: key('name').notNull(),
    kind: text('kind').$type<EnvironmentKind>().notNull(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [unique('environments_key').on(t.orgId, t.name)],
);

export const events = pgTable(
  'events',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    namespace: key('namespace').notNull(),
    name: key('name').notNull(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [
    unique('events_key').on(t.orgId, t.namespace, t.name),
    foreignKey({
      name: 'events_namespace_fk',
      columns: [t.orgId, t.namespace],
      foreignColumns: [namespaces.orgId, namespaces.name],
    }),
  ],
);

export const schemas = pgTable(
  'schemas',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    namespace: key('namespace').notNull(),
    name: key('name').notNull(),
    format: text('format').notNull(),
    description: text('description').notNull(),
    owner: text('owner'),
    compatibilityPolicy: text('compatibility_policy').$type<CompatibilityPolicy>().notNull(),
    tags: text('tags').array().notNull(),
    metadata: jsonb('metadata').$type<JsonObject>().notNull(),
    status: text('status').$type<SchemaRecord['status']>().notNull(),
    latestVersion: integer('latest_version'),
    createdBy: text('created_by').notNull(),
    createdAt: time('created_at').notNull(),
    updatedAt: time('updated_at').notNull(),
    deletedAt: time('deleted_at'),
  },
  (t) => [
    unique('schemas_key').on(t.orgId, t.namespace, t.name),
    unique('schemas_org_id_key').on(t.orgId, t.id),
    index('schemas_name_idx').on(t.orgId, t.name, t.id),
    index('schemas_tags_idx').using('gin', t.tags),
    foreignKey({
      name: 'schemas_event_fk',
      columns: [t.orgId, t.namespace, t.name],
      foreignColumns: [events.orgId, events.namespace, events.name],
    }),
    check('schemas_status_check', sql`${t.status} IN ('active', 'deprecated', 'deleted')`),
  ],
);

export const schemaVersions = pgTable(
  'schema_versions',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    schemaId: key('schema_id').notNull(),
    version: integer('version').notNull(),
    state: text('state').$type<VersionState>().notNull(),
    source: text('source').notNull(),
    formatOptions: jsonb('format_options').$type<FormatOptions>().notNull(),
    fingerprint: text('fingerprint').notNull(),
    changelog: text('changelog').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: time('created_at').notNull(),
    publishedAt: time('published_at'),
    deprecation: jsonb('deprecation').$type<Deprecation>(),
  },
  (t) => [
    unique('schema_versions_key').on(t.orgId, t.schemaId, t.version),
    foreignKey({
      name: 'schema_versions_schema_fk',
      columns: [t.orgId, t.schemaId],
      foreignColumns: [schemas.orgId, schemas.id],
    }),
    check('schema_versions_number_check', sql`${t.version} > 0`),
    check(
      'schema_versions_state_check',
      sql`${t.state} IN ('pending_approval', 'published', 'deprecated', 'rejected')`,
    ),
  ],
);

export const compatibilityChecks = pgTable(
  'compatibility_checks',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    schemaId: key('schema_id').notNull(),
    version: integer('version'),
    policy: text('policy').$type<CompatibilityPolicy>().notNull(),
    status: text('status').notNull(),
    compatible: boolean('compatible').notNull(),
    against: integer('against').array().notNull(),
    report: jsonb('report').$type<JsonValue>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: time('created_at').notNull(),
  },
  (t) => [
    index('compatibility_checks_schema_idx').on(t.orgId, t.schemaId, t.id),
    index('compatibility_checks_failed_idx').on(t.orgId, t.id).where(sql`NOT ${t.compatible}`),
    foreignKey({
      name: 'compatibility_checks_schema_fk',
      columns: [t.orgId, t.schemaId],
      foreignColumns: [schemas.orgId, schemas.id],
    }),
  ],
);

export const approvals = pgTable(
  'approvals',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    schemaId: key('schema_id').notNull(),
    version: integer('version').notNull(),
    state: text('state').$type<'pending' | 'approved' | 'rejected'>().notNull(),
    reasons: text('reasons').array().notNull(),
    requesterId: text('requester_id').notNull(),
    requestedBy: text('requested_by').notNull(),
    requestedAt: time('requested_at').notNull(),
    decidedBy: text('decided_by'),
    decidedAt: time('decided_at'),
    comment: text('comment'),
  },
  (t) => [
    unique('approvals_key').on(t.orgId, t.schemaId, t.version),
    index('approvals_state_idx').on(t.orgId, t.state, t.id),
    foreignKey({
      name: 'approvals_version_fk',
      columns: [t.orgId, t.schemaId, t.version],
      foreignColumns: [schemaVersions.orgId, schemaVersions.schemaId, schemaVersions.version],
    }),
  ],
);

export const services = pgTable(
  'services',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    name: key('name').notNull(),
    application: text('application'),
    description: text('description').notNull(),
    owner: text('owner'),
    tags: text('tags').array().notNull(),
    metadata: jsonb('metadata').$type<JsonObject>().notNull(),
    origin: text('origin').$type<ServiceRecord['origin']>().notNull(),
    createdAt: time('created_at').notNull(),
    updatedAt: time('updated_at').notNull(),
  },
  (t) => [unique('services_key').on(t.orgId, t.name), unique('services_org_id_key').on(t.orgId, t.id)],
);

/** What a dependency consists of. Shared by declarations, observations and the hourly history. */
const dependencyColumns = () => ({
  serviceId: key('service_id').notNull(),
  namespace: key('namespace').notNull(),
  event: key('event').notNull(),
  role: text('role').$type<DependencyRole>().notNull(),
  environment: key('environment').notNull(),
  version: integer('version'),
});

/** Producers and consumers as declared by people and pipelines. */
export const declarations = pgTable(
  'declarations',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    ...dependencyColumns(),
    declaredBy: text('declared_by').notNull(),
    declaredAt: time('declared_at').notNull(),
  },
  (t) => [
    unique('declarations_key').on(t.orgId, t.serviceId, t.namespace, t.event, t.role, t.environment),
    index('declarations_event_idx').on(t.orgId, t.namespace, t.event),
    foreignKey({
      name: 'declarations_service_fk',
      columns: [t.orgId, t.serviceId],
      foreignColumns: [services.orgId, services.id],
    }),
    foreignKey({
      name: 'declarations_event_fk',
      columns: [t.orgId, t.namespace, t.event],
      foreignColumns: [events.orgId, events.namespace, events.name],
    }),
    foreignKey({
      name: 'declarations_environment_fk',
      columns: [t.orgId, t.environment],
      foreignColumns: [environments.orgId, environments.name],
    }),
    check('declarations_role_check', sql`${t.role} IN ('producer', 'consumer')`),
  ],
);

/** Producers and consumers as seen in telemetry: totals since the first report. */
export const observations = pgTable(
  'observations',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    ...dependencyColumns(),
    messageCount: bigint('message_count', { mode: 'number' }).notNull(),
    errorCount: bigint('error_count', { mode: 'number' }).notNull(),
    firstSeenAt: time('first_seen_at').notNull(),
    lastSeenAt: time('last_seen_at').notNull(),
  },
  (t) => [
    unique('observations_key')
      .on(t.orgId, t.serviceId, t.namespace, t.event, t.role, t.environment, t.version)
      .nullsNotDistinct(),
    index('observations_event_idx').on(t.orgId, t.namespace, t.event),
    foreignKey({
      name: 'observations_service_fk',
      columns: [t.orgId, t.serviceId],
      foreignColumns: [services.orgId, services.id],
    }),
    foreignKey({
      name: 'observations_event_fk',
      columns: [t.orgId, t.namespace, t.event],
      foreignColumns: [events.orgId, events.namespace, events.name],
    }),
    foreignKey({
      name: 'observations_environment_fk',
      columns: [t.orgId, t.environment],
      foreignColumns: [environments.orgId, environments.name],
    }),
    check('observations_role_check', sql`${t.role} IN ('producer', 'consumer')`),
  ],
);

export const usageHourly = pgTable(
  'usage_hourly',
  {
    orgId: orgId(),
    bucket: time('bucket').notNull(),
    ...dependencyColumns(),
    messageCount: bigint('message_count', { mode: 'number' }).notNull(),
    errorCount: bigint('error_count', { mode: 'number' }).notNull(),
  },
  (t) => [
    unique('usage_hourly_key')
      .on(t.orgId, t.bucket, t.serviceId, t.namespace, t.event, t.role, t.environment, t.version)
      .nullsNotDistinct(),
    index('usage_hourly_event_idx').on(t.orgId, t.namespace, t.event, t.bucket),
    foreignKey({
      name: 'usage_hourly_service_fk',
      columns: [t.orgId, t.serviceId],
      foreignColumns: [services.orgId, services.id],
    }).onDelete('cascade'),
  ],
);

export const validationHourly = pgTable(
  'validation_hourly',
  {
    orgId: orgId(),
    bucket: time('bucket').notNull(),
    schemaId: key('schema_id').notNull(),
    version: integer('version').notNull(),
    outcome: key('outcome').$type<ValidationOutcome>().notNull(),
    count: bigint('count', { mode: 'number' }).notNull(),
  },
  (t) => [
    unique('validation_hourly_key').on(t.orgId, t.bucket, t.schemaId, t.version, t.outcome),
    foreignKey({
      name: 'validation_hourly_schema_fk',
      columns: [t.orgId, t.schemaId],
      foreignColumns: [schemas.orgId, schemas.id],
    }),
  ],
);

export const governancePolicies = pgTable(
  'governance_policies',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    type: text('type').notNull(),
    config: jsonb('config').$type<JsonObject>().notNull(),
    enforcement: text('enforcement').$type<Enforcement>().notNull(),
    namespaces: text('namespaces').array().notNull(),
    createdAt: time('created_at').notNull(),
    updatedAt: time('updated_at').notNull(),
  },
  (t) => [unique('governance_policies_key').on(t.orgId, t.name)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    actor: jsonb('actor').$type<Actor>().notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    targetName: text('target_name').notNull(),
    details: jsonb('details').$type<JsonValue>().notNull(),
    requestId: text('request_id'),
    createdAt: time('created_at').notNull(),
  },
  (t) => [
    index('audit_log_org_idx').on(t.orgId, t.id),
    index('audit_log_target_idx').on(t.orgId, t.targetId, t.id),
    index('audit_log_type_idx').on(t.orgId, t.targetType, t.id),
  ],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    orgId: orgId(),
    id: key('id').primaryKey(),
    /** SHA-256 of the key. The key itself is never stored. */
    hash: key('hash').notNull().unique('api_keys_hash_key'),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    role: text('role').$type<Role>().notNull(),
    userId: key('user_id'),
    createdBy: text('created_by').notNull(),
    createdAt: time('created_at').notNull(),
    expiresAt: time('expires_at'),
    lastUsedAt: time('last_used_at'),
    revokedAt: time('revoked_at'),
  },
  (t) => [
    index('api_keys_org_idx').on(t.orgId, t.id),
    foreignKey({
      name: 'api_keys_user_fk',
      columns: [t.orgId, t.userId],
      foreignColumns: [users.orgId, users.id],
    }),
  ],
);
