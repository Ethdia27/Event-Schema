import type { Comparison, CompatibilityReport } from '@eventschema/compatibility';
import type {
  ApiKeyRecord,
  ApprovalRecord,
  AuditRecord,
  CompatibilityCheckRecord,
  CompatibilityPolicy,
  Declaration,
  Dependency,
  DependencyRole,
  Environment,
  EnvironmentKind,
  EventRecord,
  FormatOptions,
  GovernancePolicyRecord,
  Member,
  Namespace,
  Organisation,
  OrganisationSettings,
  Page,
  Project,
  Role,
  SchemaRecord,
  SchemaVersionRecord,
  ServiceRecord,
  UsageBucket,
  ValidationBucket,
  ValidationOutcome,
} from '@eventschema/core';
import type { DependencyFilter, GraphInsights, GraphView, ViewQuery } from '@eventschema/graph';
import type { ImpactReport } from '@eventschema/impact-analysis';
import type {
  DeclarationItem,
  DependencyQuery,
  DeprecationInput,
  EventDetail,
  ImpactQuery,
  Inspection,
  Named,
  OverviewReport,
  Permission,
  PolicyInput,
  ProposalResult,
  RegisterInput,
  SchemaSearch,
  ServiceInput,
  SubmissionResult,
  SubmitInput,
  UpdateInput,
  UsageByDay,
  UsageQuery,
  UsageReceipt,
  UsageReport,
  UsageTotal,
  ValidationByDay,
  VersionDetail,
} from '@eventschema/registry';
import type { HttpClient, Query } from './http.js';

export interface PageOptions {
  /** Up to 200. */
  limit?: number;
  /** `nextCursor` of the page before. */
  cursor?: string;
}
export interface GeneratedFiles {
  language: string;
  rootType: string;
  files: Array<{ path: string; content: string }>;
  /** What the language cannot express, and therefore was left out. */
  notes: string[];
}

const id = encodeURIComponent;
const asQuery = (value: object): Query => value as Query;
type Listed<T> = Promise<{ data: T[] }>;

/** Follows the pages of a list: `for await (const schema of paginate((page) => client.schemas.list(page)))`. */
export async function* paginate<T>(load: (page: PageOptions) => Promise<Page<T>>): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const page = await load({ limit: 200, ...(cursor ? { cursor } : {}) });
    yield* page.data;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
}

/**
 * Schemas and their versions. Wherever a schema is named, its id, `order.created` or
 * `commerce/order.created` can be used.
 */
export class Schemas {
  readonly #http: HttpClient;
  constructor(http: HttpClient) {
    this.#http = http;
  }

  /**
   * Registers a schema, or a new version of it. Registering the same source again changes nothing. Throws
   * `COMPATIBILITY_VIOLATION` or `GOVERNANCE_VIOLATION` when the registry refuses the version.
   */
  register(input: RegisterInput): Promise<SubmissionResult> {
    return this.#http.request('POST', '/schemas', { body: input, isRepeatable: true });
  }
  submitVersion(schema: string, input: SubmitInput): Promise<SubmissionResult> {
    return this.#http.request('POST', `/schemas/${id(schema)}/versions`, { body: input, isRepeatable: true });
  }
  /** Tells what registering would do, without storing anything. */
  propose(input: RegisterInput): Promise<ProposalResult> {
    return this.#http.request('POST', '/schemas/propose', { body: input, isRepeatable: true });
  }
  /** Parses a source and lists its fields, without storing anything. */
  inspect(input: { source: string; format?: string; formatOptions?: FormatOptions }): Promise<Inspection> {
    return this.#http.request('POST', '/schemas/inspect', { body: input, isRepeatable: true });
  }

  get(schema: string): Promise<SchemaRecord> {
    return this.#http.request('GET', `/schemas/${id(schema)}`);
  }
  /** Finds schemas. `text` looks for words in name, namespace, description, owner and tags. */
  list({
    text,
    ...query
  }: Omit<SchemaSearch, 'limit' | 'after'> & PageOptions = {}): Promise<Page<SchemaRecord>> {
    return this.#http.request('GET', '/schemas', { query: asQuery({ ...query, q: text }) });
  }
  versions(schema: string, page: PageOptions = {}): Promise<Page<SchemaVersionRecord>> {
    return this.#http.request('GET', `/schemas/${id(schema)}/versions`, { query: asQuery(page) });
  }
  /** One version with its source and fields. */
  version(schema: string, version: number | 'latest' = 'latest'): Promise<VersionDetail> {
    return this.#http.request('GET', `/schemas/${id(schema)}/versions/${version}`);
  }

  update(schema: string, changes: UpdateInput): Promise<SchemaRecord> {
    return this.#http.request('PATCH', `/schemas/${id(schema)}`, { body: changes, isRepeatable: true });
  }
  deprecate(schema: string, input: Omit<DeprecationInput, 'replacementVersion'> = {}): Promise<SchemaRecord> {
    return this.#http.request('POST', `/schemas/${id(schema)}/deprecate`, { body: input });
  }
  deprecateVersion(
    schema: string,
    version: number,
    input: DeprecationInput = {},
  ): Promise<SchemaVersionRecord> {
    return this.#http.request('POST', `/schemas/${id(schema)}/versions/${version}/deprecate`, {
      body: input,
    });
  }
  restoreVersion(schema: string, version: number): Promise<SchemaVersionRecord> {
    return this.#http.request('POST', `/schemas/${id(schema)}/versions/${version}/restore`);
  }
  /** Hides a schema. It can be restored until it is purged. */
  delete(schema: string): Promise<void> {
    return this.#http.request('DELETE', `/schemas/${id(schema)}`);
  }
  restore(schemaId: string): Promise<SchemaRecord> {
    return this.#http.request('POST', `/schemas/${id(schemaId)}/restore`);
  }
  /** Removes a deleted schema for good, once its retention period is over. */
  purge(schemaId: string): Promise<void> {
    return this.#http.request('POST', `/schemas/${id(schemaId)}/purge`);
  }

  diff(
    schema: string,
    from: number,
    to: number,
  ): Promise<Comparison & { from: number; to: number; schemaId: string }> {
    return this.#http.request('GET', `/schemas/${id(schema)}/diff`, { query: { from, to } });
  }
  /** Checks a source or a stored version against the versions before it. */
  checkCompatibility(
    schema: string,
    input: {
      source?: string;
      formatOptions?: FormatOptions;
      version?: number;
      policy?: CompatibilityPolicy;
    } = {},
  ): Promise<CompatibilityReport> {
    return this.#http.request('POST', `/schemas/${id(schema)}/compatibility`, {
      body: input,
      isRepeatable: true,
    });
  }
  /** Results of earlier checks, of one schema or of all with `null`. */
  checks(
    schema: string | null,
    query: PageOptions & { compatible?: boolean } = {},
  ): Promise<Page<Named<CompatibilityCheckRecord>>> {
    return this.#http.request(
      'GET',
      schema === null ? '/compatibility-checks' : `/schemas/${id(schema)}/checks`,
      { query: asQuery(query) },
    );
  }
  generate(
    schema: string,
    language: string,
    options: { version?: number; package?: string } = {},
  ): Promise<GeneratedFiles> {
    return this.#http.request('GET', `/schemas/${id(schema)}/code/${id(language)}`, {
      query: asQuery(options),
    });
  }

  approvals(
    query: PageOptions & { state?: ApprovalRecord['state'] } = {},
  ): Promise<Page<Named<ApprovalRecord>>> {
    return this.#http.request('GET', '/approvals', { query: asQuery(query) });
  }
  decide(approvalId: string, decision: 'approve' | 'reject', comment?: string): Promise<SchemaVersionRecord> {
    return this.#http.request('POST', `/approvals/${id(approvalId)}/${decision}`, { body: { comment } });
  }
  async namespaces(): Promise<Array<Namespace & { schemas: number }>> {
    return (await this.#http.request<Awaited<Listed<Namespace & { schemas: number }>>>('GET', '/namespaces'))
      .data;
  }
  saveNamespace(
    name: string,
    input: {
      description?: string;
      owner?: string | null;
      compatibilityPolicy?: CompatibilityPolicy | null;
      project?: string;
    },
  ): Promise<Namespace> {
    return this.#http.request('PUT', `/namespaces/${id(name)}`, { body: input });
  }
}

/** Events, with the services that produce and consume them. */
export class Events {
  readonly #http: HttpClient;
  constructor(http: HttpClient) {
    this.#http = http;
  }

  list(
    query: PageOptions & { namespace?: string } = {},
  ): Promise<Page<EventRecord & { schema: SchemaRecord | null }>> {
    return this.#http.request('GET', '/events', { query: asQuery(query) });
  }
  get(event: string): Promise<EventDetail> {
    return this.#http.request('GET', `/events/${id(event)}`);
  }
  async producers(event: string, filter: DependencyFilter = {}): Promise<Dependency[]> {
    return (
      await this.#http.request<Awaited<Listed<Dependency>>>('GET', `/events/${id(event)}/producers`, {
        query: asQuery(filter),
      })
    ).data;
  }
  /** Each entry says whether it was declared, observed, or both. */
  async consumers(event: string, filter: DependencyFilter = {}): Promise<Dependency[]> {
    return (
      await this.#http.request<Awaited<Listed<Dependency>>>('GET', `/events/${id(event)}/consumers`, {
        query: asQuery(filter),
      })
    ).data;
  }
  /** Which services a stored version or a new source would affect, as far as schemas can tell. */
  impact(event: string, query: ImpactQuery = {}): Promise<ImpactReport> {
    return this.#http.request('POST', `/events/${id(event)}/impact-analysis`, {
      body: query,
      isRepeatable: true,
    });
  }
}

/** Services, what they declare, and what they report. */
export class Services {
  readonly #http: HttpClient;
  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** Registers a service, or changes it if it exists. */
  async save(input: ServiceInput): Promise<{ service: ServiceRecord; created: boolean }> {
    const { status, body } = await this.#http.send<ServiceRecord>('POST', '/services', {
      body: input,
      isRepeatable: true,
    });
    return { service: body, created: status === 201 };
  }
  list(query: PageOptions & { application?: string } = {}): Promise<Page<ServiceRecord>> {
    return this.#http.request('GET', '/services', { query: asQuery(query) });
  }
  get(service: string): Promise<ServiceRecord> {
    return this.#http.request('GET', `/services/${id(service)}`);
  }
  delete(service: string): Promise<void> {
    return this.#http.request('DELETE', `/services/${id(service)}`);
  }

  /** Declares what a service produces and consumes. With `replace`, other declarations there are removed. */
  async declare(
    service: string,
    environment: string,
    dependencies: readonly DeclarationItem[],
    { replace = false }: { replace?: boolean } = {},
  ): Promise<Declaration[]> {
    const body = { environment, dependencies, replace };
    return (
      await this.#http.request<Awaited<Listed<Declaration>>>(
        'POST',
        `/services/${id(service)}/dependencies`,
        { body, isRepeatable: true },
      )
    ).data;
  }
  withdraw(
    service: string,
    environment: string,
    item: { event: string; role: DependencyRole },
  ): Promise<void> {
    return this.#http.request('DELETE', `/services/${id(service)}/dependencies`, {
      query: { environment, event: item.event, role: item.role },
    });
  }
  async dependencies({ service, event, role, ...filter }: DependencyQuery): Promise<Dependency[]> {
    if (service !== undefined) {
      const { data } = await this.#http.request<Awaited<Listed<Dependency>>>(
        'GET',
        `/services/${id(service)}/dependencies`,
        { query: asQuery(filter) },
      );
      return data.filter(
        (d) =>
          (role === undefined || d.role === role) &&
          (event === undefined || event === d.event || event === `${d.namespace}/${d.event}`),
      );
    }
    if (event === undefined) return [];
    const { producers, consumers } = await new Events(this.#http).get(event);
    return [...producers, ...consumers].filter(
      (d) =>
        (role === undefined || d.role === role) &&
        (filter.environment === undefined || d.environment === filter.environment) &&
        (filter.evidence === undefined || d.evidence === 'both' || d.evidence === filter.evidence),
    );
  }

  /** Sends message counts. `client.usage()` collects and sends them for you. */
  reportUsage(report: UsageReport): Promise<UsageReceipt> {
    return this.#http.request('POST', '/usage', { body: report });
  }
  /** Messages per UTC day and role, for the last 7 days unless `since` is given. */
  async usageByDay(query: UsageQuery = {}): Promise<UsageByDay[]> {
    return (
      await this.#http.request<Awaited<Listed<UsageByDay>>>('GET', '/usage/daily', { query: asQuery(query) })
    ).data;
  }
  /** Messages per service, event, role, environment and version. */
  async usageTotals(query: UsageQuery = {}): Promise<Array<UsageTotal & { service: string }>> {
    return (
      await this.#http.request<Awaited<Listed<UsageTotal & { service: string }>>>('GET', '/usage/totals', {
        query: asQuery(query),
      })
    ).data;
  }
  /** Every hourly record. Narrow it down by event, service or time: long histories are refused. */
  async usageHistory(query: UsageQuery = {}): Promise<Array<UsageBucket & { service: string }>> {
    return (
      await this.#http.request<Awaited<Listed<UsageBucket & { service: string }>>>('GET', '/usage', {
        query: asQuery(query),
      })
    ).data;
  }
  async environments(): Promise<Environment[]> {
    return (await this.#http.request<Awaited<Listed<Environment>>>('GET', '/environments')).data;
  }
  saveEnvironment(name: string, kind: EnvironmentKind): Promise<Environment> {
    return this.#http.request('PUT', `/environments/${id(name)}`, { body: { kind } });
  }

  graph({ include, ...query }: ViewQuery = {}): Promise<GraphView> {
    return this.#http.request('GET', '/graph', { query: asQuery({ ...query, include: include?.join(',') }) });
  }
  /** Events without producers or consumers, outdated services, use of deprecated versions and cycles. */
  insights(filter: DependencyFilter = {}): Promise<GraphInsights> {
    return this.#http.request('GET', '/graph/insights', { query: asQuery(filter) });
  }
}

/** Settings, policies, members, keys and the audit log. */
export class Organisations {
  readonly #http: HttpClient;
  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** The organisation and the rights of the key in use. */
  me(): Promise<{
    organisation: Organisation;
    role: Role;
    permissions: Permission[];
    actor: { type: string; id: string; name: string };
  }> {
    return this.#http.request('GET', '/me');
  }
  get(): Promise<Organisation> {
    return this.#http.request('GET', '/organisation');
  }
  updateSettings(input: Partial<OrganisationSettings> & { name?: string }): Promise<Organisation> {
    return this.#http.request('PATCH', '/organisation', { body: input, isRepeatable: true });
  }
  overview(periodDays?: number): Promise<OverviewReport> {
    return this.#http.request('GET', '/overview', { query: asQuery({ days: periodDays }) });
  }
  auditLog(query: PageOptions & { action?: string; targetId?: string } = {}): Promise<Page<AuditRecord>> {
    return this.#http.request('GET', '/audit-log', { query: asQuery(query) });
  }
  async projects(): Promise<Project[]> {
    return (await this.#http.request<Awaited<Listed<Project>>>('GET', '/projects')).data;
  }
  createProject(input: { slug: string; name: string; description?: string }): Promise<Project> {
    return this.#http.request('POST', '/projects', { body: input });
  }

  async policies(): Promise<GovernancePolicyRecord[]> {
    return (await this.#http.request<Awaited<Listed<GovernancePolicyRecord>>>('GET', '/policies')).data;
  }
  savePolicy({ name, ...policy }: PolicyInput): Promise<GovernancePolicyRecord> {
    return this.#http.request('PUT', `/policies/${id(name)}`, { body: policy });
  }
  deletePolicy(name: string): Promise<void> {
    return this.#http.request('DELETE', `/policies/${id(name)}`);
  }

  async members(): Promise<Member[]> {
    return (await this.#http.request<Awaited<Listed<Member>>>('GET', '/members')).data;
  }
  saveMember(input: { email: string; name?: string; role: Role }): Promise<Member> {
    return this.#http.request('PUT', '/members', { body: input });
  }
  removeMember(userId: string): Promise<void> {
    return this.#http.request('DELETE', `/members/${id(userId)}`);
  }
  async apiKeys(): Promise<ApiKeyRecord[]> {
    return (await this.#http.request<Awaited<Listed<ApiKeyRecord>>>('GET', '/api-keys')).data;
  }
  /** The secret is in this answer only. */
  createApiKey(input: {
    name: string;
    role: Role;
    userId?: string;
    expiresAt?: string;
  }): Promise<{ key: ApiKeyRecord; secret: string }> {
    return this.#http.request('POST', '/api-keys', { body: input });
  }
  revokeApiKey(keyId: string): Promise<void> {
    return this.#http.request('DELETE', `/api-keys/${id(keyId)}`);
  }

  recordValidations(
    items: ReadonlyArray<{
      schemaId: string;
      version: number;
      outcome: ValidationOutcome;
      count: number;
      at?: string;
    }>,
  ): Promise<void> {
    return this.#http.request('POST', '/validation-reports', { body: { items } });
  }
  /** Validations per UTC day and outcome, for the last 7 days unless `since` is given. */
  async validationByDay(query: { since?: string; schemaId?: string } = {}): Promise<ValidationByDay[]> {
    return (
      await this.#http.request<Awaited<Listed<ValidationByDay>>>('GET', '/validation-history/daily', {
        query: asQuery(query),
      })
    ).data;
  }
  /** Every hourly record. Narrow it down by schema or time: long histories are refused. */
  async validationHistory(query: { since?: string; schemaId?: string } = {}): Promise<ValidationBucket[]> {
    return (
      await this.#http.request<Awaited<Listed<ValidationBucket>>>('GET', '/validation-history', {
        query: asQuery(query),
      })
    ).data;
  }
}
