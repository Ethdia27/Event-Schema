import type {
  ApiKeyRecord,
  ApprovalRecord,
  AuditRecord,
  CompatibilityCheckRecord,
  Declaration,
  DependencyRole,
  Environment,
  EventRecord,
  GovernancePolicyRecord,
  MembershipRecord,
  Namespace,
  Observation,
  Organisation,
  Project,
  SchemaRecord,
  SchemaVersionRecord,
  ServiceRecord,
  UsageBucket,
  User,
  ValidationBucket,
  ValidationOutcome,
} from '@eventschema/core';

/** Records owned by one organisation, by collection name. */
export interface Tables {
  projects: Project;
  namespaces: Namespace;
  events: EventRecord;
  schemas: SchemaRecord;
  versions: SchemaVersionRecord;
  checks: CompatibilityCheckRecord;
  approvals: ApprovalRecord;
  services: ServiceRecord;
  environments: Environment;
  declarations: Declaration;
  observations: Observation;
  policies: GovernancePolicyRecord;
  audit: AuditRecord;
  apiKeys: ApiKeyRecord;
  /** People, as this organisation knows them. Others that know the same person have a record of their own. */
  users: User;
  memberships: MembershipRecord;
}
export type TableName = keyof Tables;

/** Columns that must be unique within an organisation. Every store enforces these. */
export const UNIQUE: { [K in TableName]?: ReadonlyArray<keyof Tables[K]> } = {
  projects: ['slug'],
  namespaces: ['name'],
  events: ['namespace', 'name'],
  schemas: ['namespace', 'name'],
  versions: ['schemaId', 'version'],
  approvals: ['schemaId', 'version'],
  services: ['name'],
  environments: ['name'],
  declarations: ['serviceId', 'namespace', 'event', 'role', 'environment'],
  policies: ['name'],
  users: ['email'],
  memberships: ['userId'],
};

type Scalar = string | number | boolean | null;
/** A value to equal, or a list of alternatives. */
export type Where<T> = { [K in keyof T as T[K] extends Scalar ? K : never]?: T[K] | readonly T[K][] };

export interface ListQuery<T> {
  where?: Where<T>;
  /** Records are ordered by id, which is creation order. */
  order?: 'asc' | 'desc';
  /** Continue after this id. */
  after?: string;
  limit?: number;
}

export interface Collection<T extends { id: string }> {
  /** Throws `CONFLICT` when a unique column set is already taken. */
  insert(record: T): Promise<T>;
  /** Returns the record that already has these unique columns, or inserts this one. Safe under concurrency. */
  insertIfAbsent(record: T): Promise<T>;
  /** Returns null when the record does not exist. */
  update(id: string, patch: Partial<Omit<T, 'id'>>): Promise<T | null>;
  delete(id: string): Promise<boolean>;
  get(id: string): Promise<T | null>;
  find(where: Where<T>): Promise<T | null>;
  list(query?: ListQuery<T>): Promise<T[]>;
  count(where?: Where<T>, after?: string): Promise<number>;
}

export interface SchemaSearch {
  /** Words to look for in name, namespace, description, owner and tags. All must match. */
  text?: string;
  namespace?: string;
  format?: string;
  owner?: string;
  tag?: string;
  status?: SchemaRecord['status'];
  limit: number;
  /** Continue after this record in name order. */
  after?: { name: string; id: string };
}

export interface UsageIncrement {
  serviceId: string;
  namespace: string;
  event: string;
  role: DependencyRole;
  environment: string;
  version: number | null;
  messageCount: number;
  errorCount: number;
  /** When the messages were handled. */
  at: string;
}

/** Messages of one UTC day. */
export interface UsageByDay {
  /** `2026-03-01` */
  day: string;
  role: DependencyRole;
  messageCount: number;
  errorCount: number;
}
/** Messages of one service, event, role, environment and version since a point in time. */
export interface UsageTotal extends Omit<UsageBucket, 'bucket'> {
  /** The last hour with messages. */
  lastBucket: string;
}

export interface UsageFilter {
  since: string;
  namespace?: string;
  event?: string;
  serviceId?: string;
}

export type ValidationIncrement = ValidationBucket;
export interface ValidationFilter {
  since: string;
  schemaId?: string;
}
/** Validations of one UTC day. */
export interface ValidationByDay {
  /** `2026-03-01` */
  day: string;
  outcome: ValidationOutcome;
  count: number;
}

/** Everything one organisation's use cases can do within a transaction. */
export type StoreSession = { readonly [K in TableName]: Collection<Tables[K]> } & {
  organisation(): Promise<Organisation>;
  updateOrganisation(patch: Partial<Pick<Organisation, 'name' | 'settings'>>): Promise<Organisation>;
  /** Serialises writers of one schema until the transaction ends. Returns null when it does not exist. */
  lockSchema(id: string): Promise<SchemaRecord | null>;
  searchSchemas(query: SchemaSearch): Promise<SchemaRecord[]>;
  /** Adds to the totals per dependency and to the hourly history. */
  recordUsage(increments: readonly UsageIncrement[]): Promise<void>;
  usageHistory(filter: UsageFilter & { limit?: number }): Promise<UsageBucket[]>;
  usageByDay(filter: UsageFilter): Promise<UsageByDay[]>;
  usageTotals(filter: UsageFilter): Promise<UsageTotal[]>;
  recordValidation(increments: readonly ValidationIncrement[]): Promise<void>;
  validationHistory(filter: ValidationFilter & { limit?: number }): Promise<ValidationBucket[]>;
  validationByDay(filter: ValidationFilter): Promise<ValidationByDay[]>;
  /** Permanently removes a schema that has been marked as deleted, with everything that refers to it. */
  purgeSchema(id: string): Promise<void>;
  /** Stores a key together with the hash of its secret. The hash cannot be read back. */
  insertApiKey(key: ApiKeyRecord, hash: string): Promise<ApiKeyRecord>;
};

/** Operations that are not limited to one organisation. Only authentication and set-up use them. */
export interface SystemStore {
  createOrganisation(organisation: Organisation): Promise<Organisation>;
  findOrganisation(slugOrId: string): Promise<Organisation | null>;
  listOrganisations(): Promise<Organisation[]>;
  /** Looks up an API key by the hash of its secret. */
  findApiKey(hash: string): Promise<{ organisationId: string; key: ApiKeyRecord } | null>;
  touchApiKey(organisationId: string, id: string, at: string): Promise<void>;
}

/**
 * The storage port. Work on tenant data always happens inside `transaction`, which binds every
 * operation to one organisation, so that forgetting a filter cannot expose another tenant's data.
 */
export interface RegistryStore {
  readonly system: SystemStore;
  transaction<T>(organisationId: string, work: (session: StoreSession) => Promise<T>): Promise<T>;
  /** Fails when the storage cannot be reached. */
  ping(): Promise<void>;
  close(): Promise<void>;
}
