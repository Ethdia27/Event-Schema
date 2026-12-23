import {
  assertSlug,
  type CompatibilityPolicy,
  createId,
  DEFAULT_NAMESPACE,
  type Declaration,
  type Dependency,
  type DependencyHealth,
  type DependencyRole,
  type Environment,
  type EnvironmentKind,
  EventSchemaError,
  type FormatOptions,
  formatEventRef,
  type JsonObject,
  type Observation,
  type OrganisationSettings,
  type Page,
  parseEventRef,
  type SchemaRecord,
  type SchemaVersionRecord,
  type ServiceRecord,
  type UsageBucket,
} from '@eventschema/core';
import { type DependencyFilter, EventGraph } from '@eventschema/graph';
import type { ImpactReport } from '@eventschema/impact-analysis';
import { decodeCursor, notFound, type PageQuery, pageSize, toPage, UseCases } from './context.js';
import { ensureEvent, findSchema } from './schemas.js';
import type { StoreSession, UsageByDay, UsageFilter, UsageIncrement, UsageTotal } from './store.js';

const HOUR = 3_600_000;
/** The most hourly records one answer contains. */
export const MAX_HISTORY_ROWS = 10_000;

export interface ServiceInput {
  name: string;
  application?: string | null;
  description?: string;
  owner?: string | null;
  tags?: string[];
  metadata?: JsonObject;
}

export interface DeclarationItem {
  event: string;
  role: DependencyRole;
  version?: number | null;
}

export interface UsageItem {
  event: string;
  role: DependencyRole;
  /** Null when the message did not say which version it uses. */
  version?: number | null;
  messageCount: number;
  /** How many of those messages could not be processed. */
  errorCount?: number;
  /** When they were handled. Defaults to now. */
  at?: string;
}

export interface UsageReport {
  service: string;
  application?: string;
  environment: string;
  items: UsageItem[];
}

export interface UsageReceipt {
  accepted: number;
  rejected: Array<{ index: number; reason: string }>;
}

export interface DependencyQuery extends DependencyFilter {
  /** Event reference or schema id. */
  event?: string;
  /** Service id or name. */
  service?: string;
  role?: DependencyRole;
}

export interface UsageQuery {
  /** Event reference or schema id. */
  event?: string;
  /** Service id or name. */
  service?: string;
  /** Defaults to 7 days ago. */
  since?: string;
}

export interface ImpactQuery extends DependencyFilter {
  version?: number;
  source?: string;
  formatOptions?: FormatOptions;
  policy?: CompatibilityPolicy;
}

/** An event with everything that is known about it. */
export interface EventDetail {
  namespace: string;
  name: string;
  /** Null for events that services use although no schema is registered. */
  schema: SchemaRecord | null;
  /** Newest first, without their sources. At most 200. */
  versions: Array<Omit<SchemaVersionRecord, 'source'>>;
  producers: Dependency[];
  consumers: Dependency[];
}

/** Services, what they declare, what telemetry shows, and what follows from both. */
export class ServiceUseCases extends UseCases {
  // --- services ---------------------------------------------------------------------------------------

  /** Registers a service, or updates it when the name is already known. */
  async save(input: ServiceInput): Promise<{ service: ServiceRecord; created: boolean }> {
    this.require('service:write');
    assertServiceName(input.name);
    return this.transaction(async (session) => {
      const { name, ...rest } = input;
      const patch: Partial<ServiceRecord> = Object.fromEntries(
        Object.entries(rest).filter(([, value]) => value !== undefined),
      );
      const now = this.now();
      const draft = this.#newService(name, 'registered', now);
      const stored = await session.services.insertIfAbsent({ ...draft, ...patch });
      const created = stored.id === draft.id;
      const service = created
        ? stored
        : (await session.services.update(stored.id, { ...patch, origin: 'registered', updatedAt: now }))!;
      await this.audit(
        session,
        created ? 'service.registered' : 'service.updated',
        { type: 'service', id: service.id, name },
        { changed: Object.keys(patch) },
      );
      return { service, created };
    });
  }

  #newService(name: string, origin: ServiceRecord['origin'], now: string): ServiceRecord {
    return {
      id: createId('svc'),
      name,
      application: null,
      description: '',
      owner: null,
      tags: [],
      metadata: {},
      origin,
      createdAt: now,
      updatedAt: now,
    };
  }

  async list(query: PageQuery & { application?: string } = {}): Promise<Page<ServiceRecord>> {
    this.require('read');
    const limit = pageSize(query.limit);
    return this.transaction(async (session) => {
      const rows = await session.services.list({
        ...(query.application ? { where: { application: query.application } } : {}),
        ...(query.cursor ? { after: decodeCursor(query.cursor) as string } : {}),
        limit: limit + 1,
      });
      return toPage(rows, limit, (row) => row.id);
    });
  }

  async get(service: string): Promise<ServiceRecord> {
    this.require('read');
    return this.transaction((session) => findService(session, service));
  }

  /** Removes a service with its declarations. Telemetry that arrives later creates it again as `observed`. */
  async delete(name: string): Promise<void> {
    this.require('schema:delete');
    await this.transaction(async (session) => {
      const service = await findService(session, name);
      for (const table of ['declarations', 'observations'] as const) {
        for (const row of await session[table].list({ where: { serviceId: service.id } }))
          await session[table].delete(row.id);
      }
      await session.services.delete(service.id);
      await this.audit(session, 'service.deleted', { type: 'service', id: service.id, name: service.name });
    });
  }

  // --- environments -----------------------------------------------------------------------------------

  async environments(): Promise<Environment[]> {
    this.require('read');
    return this.transaction((session) => session.environments.list());
  }

  async saveEnvironment(name: string, kind: EnvironmentKind): Promise<Environment> {
    this.require('environment:write');
    assertSlug(name, 'Environment');
    return this.transaction(async (session) => {
      const stored = await session.environments.insertIfAbsent({
        id: createId('env'),
        name,
        kind,
        createdAt: this.now(),
      });
      const environment =
        stored.kind === kind ? stored : (await session.environments.update(stored.id, { kind }))!;
      await this.audit(
        session,
        'environment.saved',
        { type: 'environment', id: environment.id, name },
        { kind },
      );
      return environment;
    });
  }

  // --- declarations -----------------------------------------------------------------------------------

  /**
   * Records which events a service says it produces or consumes. With `replace`, declarations of the
   * service in this environment that are not listed are withdrawn, which suits a manifest kept in Git.
   */
  async declare(
    serviceName: string,
    environmentName: string,
    items: readonly DeclarationItem[],
    options: { replace?: boolean } = {},
  ): Promise<Declaration[]> {
    this.require('dependency:declare');
    return this.transaction(async (session) => {
      const environment = await findEnvironment(session, environmentName);
      const service = await this.#ensureService(session, serviceName, 'registered');
      const now = this.now();
      const out: Declaration[] = [];
      for (const item of items) {
        const { schema, namespace, name } = await locateEvent(session, item.event);
        const version = item.version ?? null;
        const state = await this.#versionState(session, schema, version);
        this.#assertAllowed(
          await session.policies.list(),
          schema,
          { namespace, name },
          {
            service: service.name,
            role: item.role,
            environment: environment.name,
            environmentKind: environment.kind,
            version,
            versionState: state,
          },
        );
        await ensureEvent(session, namespace, name, now);
        const declaredBy = this.context.actor.name;
        const stored = await session.declarations.insertIfAbsent({
          id: createId('dec'),
          serviceId: service.id,
          namespace,
          event: name,
          role: item.role,
          environment: environment.name,
          version,
          declaredBy,
          declaredAt: now,
        });
        out.push(
          stored.version === version
            ? stored
            : (await session.declarations.update(stored.id, { version, declaredBy, declaredAt: now }))!,
        );
      }
      let withdrawn = 0;
      if (options.replace) {
        const kept = new Set(out.map((d) => d.id));
        for (const row of await session.declarations.list({
          where: { serviceId: service.id, environment: environment.name },
        })) {
          if (!kept.has(row.id) && (await session.declarations.delete(row.id))) withdrawn++;
        }
      }
      await this.audit(
        session,
        'dependencies.declared',
        { type: 'service', id: service.id, name: service.name },
        {
          environment: environment.name,
          declared: out.map((d) => `${d.role}:${d.namespace}/${d.event}@${d.version ?? '?'}`),
          withdrawn,
        },
      );
      return out;
    });
  }

  async withdraw(
    serviceName: string,
    environment: string,
    item: Pick<DeclarationItem, 'event' | 'role'>,
  ): Promise<void> {
    this.require('dependency:declare');
    await this.transaction(async (session) => {
      const service = await findService(session, serviceName);
      const { namespace, name: event } = await locateEvent(session, item.event);
      const found = await session.declarations.find({
        serviceId: service.id,
        namespace,
        event,
        role: item.role,
        environment,
      });
      if (!found) throw notFound('The declaration');
      await session.declarations.delete(found.id);
      await this.audit(
        session,
        'dependency.withdrawn',
        { type: 'service', id: service.id, name: service.name },
        {
          environment,
          role: item.role,
          event: `${namespace}/${event}`,
        },
      );
    });
  }

  #assertAllowed(
    policies: Awaited<ReturnType<StoreSession['policies']['list']>>,
    schema: SchemaRecord | null,
    event: { namespace: string; name: string },
    dependency: Parameters<typeof this.engines.governance.evaluate>[1]['dependency'] & object,
  ): void {
    const governance = this.engines.governance.evaluate(policies, {
      stage: 'dependency.declare',
      schema: {
        ...event,
        format: schema?.format ?? '',
        description: schema?.description ?? '',
        owner: schema?.owner ?? null,
        tags: schema?.tags ?? [],
        metadata: schema?.metadata ?? {},
        compatibilityPolicy: schema?.compatibilityPolicy ?? null,
      },
      dependency,
    });
    if (governance.allowed) return;
    const blocking = governance.violations.filter((v) => v.enforcement === 'block');
    throw new EventSchemaError('GOVERNANCE_VIOLATION', blocking.map((v) => v.message).join(' '), {
      details: { governance },
      hint: blocking.map((v) => v.remediation).join(' '),
    });
  }

  /** Checks a version against the registered schema. Nothing can be said about unregistered events. */
  async #versionState(session: StoreSession, schema: SchemaRecord | null, version: number | null) {
    if (!schema || version === null) return null;
    const record = await session.versions.find({ schemaId: schema.id, version });
    if (record?.state !== 'published' && record?.state !== 'deprecated') {
      throw new EventSchemaError(
        'VERSION_NOT_FOUND',
        `${formatEventRef(schema)} has no published version ${version}`,
      );
    }
    return record.state;
  }

  async #ensureService(
    session: StoreSession,
    name: string,
    origin: ServiceRecord['origin'],
    application?: string,
  ): Promise<ServiceRecord> {
    const existing = await session.services.find(name.startsWith('svc_') ? { id: name } : { name });
    if (existing) {
      if (origin !== 'registered' || existing.origin === 'registered') return existing;
      return (await session.services.update(existing.id, { origin, updatedAt: this.now() }))!;
    }
    assertServiceName(name);
    return session.services.insertIfAbsent({
      ...this.#newService(name, origin, this.now()),
      application: application ?? null,
    });
  }

  // --- telemetry --------------------------------------------------------------------------------------

  /**
   * Records what a service actually produced or consumed. Items that cannot be right are rejected one by
   * one with a reason, so that a single mistake does not lose the rest of a report.
   */
  async reportUsage(report: UsageReport): Promise<UsageReceipt> {
    this.require('usage:report');
    return this.transaction(async (session) => {
      const environment = await findEnvironment(session, report.environment);
      const service = await this.#ensureService(session, report.service, 'observed', report.application);
      const now = this.engines.now().getTime();
      const receipt: UsageReceipt = { accepted: 0, rejected: [] };
      const increments: UsageIncrement[] = [];
      const located = new Map<string, Awaited<ReturnType<typeof locateEvent>>>();
      for (const [index, item] of report.items.entries()) {
        try {
          const { messageCount, errorCount = 0, version = null } = item;
          if (
            ![messageCount, errorCount].every((n) => Number.isSafeInteger(n) && n >= 0) ||
            messageCount === 0
          ) {
            throw new EventSchemaError(
              'INVALID_INPUT',
              'The counts must be whole numbers, with at least one message',
            );
          }
          if (errorCount > messageCount)
            throw new EventSchemaError('INVALID_INPUT', 'There are more errors than messages');
          const at = item.at === undefined ? now : Date.parse(item.at);
          if (!(at <= now + 5 * 60_000 && at >= now - 30 * 24 * HOUR)) {
            throw new EventSchemaError('INVALID_INPUT', 'The time must lie within the last 30 days');
          }
          let event = located.get(item.event);
          if (!event) {
            event = await locateEvent(session, item.event);
            await ensureEvent(session, event.namespace, event.name, this.now());
            located.set(item.event, event);
          }
          await this.#versionState(session, event.schema, version);
          increments.push({
            serviceId: service.id,
            namespace: event.namespace,
            event: event.name,
            role: item.role,
            environment: environment.name,
            version,
            messageCount,
            errorCount,
            at: new Date(at).toISOString(),
          });
          receipt.accepted++;
        } catch (error) {
          if (!(error instanceof EventSchemaError)) throw error;
          receipt.rejected.push({ index, reason: error.message });
        }
      }
      await session.recordUsage(increments);
      return receipt;
    });
  }

  /** The hourly rows. For charts and lists, the sums below are far smaller. */
  async usageHistory(query: UsageQuery = {}): Promise<Array<UsageBucket & { service: string }>> {
    return this.#usage(query, async (session, filter) => {
      const rows = await session.usageHistory({ ...filter, limit: MAX_HISTORY_ROWS + 1 });
      assertHistorySize(rows.length, 'one event or service');
      return nameServices(session, rows);
    });
  }
  /** Messages per UTC day and role. */
  usageByDay(query: UsageQuery = {}): Promise<UsageByDay[]> {
    return this.#usage(query, (session, filter) => session.usageByDay(filter));
  }
  /** Messages per service, event, role, environment and version. */
  usageTotals(query: UsageQuery = {}): Promise<Array<UsageTotal & { service: string }>> {
    return this.#usage(query, async (session, filter) =>
      nameServices(session, await session.usageTotals(filter)),
    );
  }

  async #usage<T>(
    query: UsageQuery,
    work: (session: StoreSession, filter: UsageFilter) => Promise<T>,
  ): Promise<T> {
    this.require('read');
    return this.transaction(async (session) => {
      const event = query.event === undefined ? null : await locateEvent(session, query.event);
      const service = query.service === undefined ? null : await findService(session, query.service);
      return work(session, {
        since: query.since ?? new Date(this.engines.now().getTime() - 7 * 24 * HOUR).toISOString(),
        ...(event ? { namespace: event.namespace, event: event.name } : {}),
        ...(service ? { serviceId: service.id } : {}),
      });
    });
  }

  // --- conclusions ------------------------------------------------------------------------------------

  /** Producers and consumers, each with the evidence it rests on. */
  async dependencies(query: DependencyQuery = {}): Promise<Dependency[]> {
    this.require('read');
    return this.transaction((session) => this.#dependencies(session, query));
  }

  async #dependencies(session: StoreSession, query: DependencyQuery): Promise<Dependency[]> {
    const event = query.event === undefined ? null : await locateEvent(session, query.event);
    const service = query.service === undefined ? null : await findService(session, query.service);
    const where = {
      ...(event ? { namespace: event.namespace, event: event.name } : {}),
      ...(service ? { serviceId: service.id } : {}),
      ...(query.role ? { role: query.role } : {}),
      ...(query.environment ? { environment: query.environment } : {}),
    };
    const now = this.engines.now().getTime();
    const [declarations, observations, environments, usage, { settings }] = [
      await session.declarations.list({ where }),
      await session.observations.list({ where }),
      await session.environments.list(),
      await session.usageTotals({
        since: new Date(now - 24 * HOUR).toISOString(),
        ...(event ? { namespace: event.namespace, event: event.name } : {}),
        ...(service ? { serviceId: service.id } : {}),
      }),
      await session.organisation(),
    ];
    const ids = [...new Set([...declarations, ...observations].map((row) => row.serviceId))];
    const services =
      ids.length === 0 ? [] : await session.services.list(ids.length < 500 ? { where: { id: ids } } : {});
    const merged = mergeEvidence({
      declarations,
      observations,
      environments,
      services,
      usage,
      settings,
      now,
    });
    return query.evidence
      ? merged.filter((d) => d.evidence === query.evidence || d.evidence === 'both')
      : merged;
  }

  /** A snapshot of the whole architecture, ready for questions. */
  async event(identifier: string): Promise<EventDetail> {
    this.require('read');
    return this.transaction(async (session) => {
      const dependencies = await this.#dependencies(session, { event: identifier });
      const known = dependencies[0];
      // An event without a schema still exists if a service produces or consumes it.
      const schema = await findSchema(session, identifier).catch((error: unknown) => {
        if (known && EventSchemaError.is(error, 'UNKNOWN_SCHEMA')) return null;
        throw error;
      });
      const versions = schema
        ? await session.versions.list({ where: { schemaId: schema.id }, order: 'desc', limit: 200 })
        : [];
      return {
        namespace: schema?.namespace ?? known!.namespace,
        name: schema?.name ?? known!.event,
        schema,
        versions: versions.map(({ source: _source, ...version }) => version),
        producers: dependencies.filter((d) => d.role === 'producer'),
        consumers: dependencies.filter((d) => d.role === 'consumer'),
      };
    });
  }

  async graph(): Promise<EventGraph> {
    this.require('read');
    return this.transaction((session) => this.#graph(session));
  }

  async #graph(session: StoreSession): Promise<EventGraph> {
    const events = await session.events.list();
    const schemas = await session.schemas.list({ where: { status: ['active', 'deprecated'] } });
    const versions = Map.groupBy(
      await session.versions.list({ where: { state: ['published', 'deprecated'] } }),
      (v) => v.schemaId,
    );
    const byEvent = new Map(schemas.map((s) => [`${s.namespace}/${s.name}`, s]));
    return new EventGraph({
      services: (await session.services.list()).map(({ id, name, application, owner }) => ({
        id,
        name,
        application,
        owner,
      })),
      events: events.map(({ namespace, name }) => {
        const schema = byEvent.get(`${namespace}/${name}`);
        return {
          namespace,
          name,
          schemaId: schema?.id ?? null,
          format: schema?.format ?? null,
          owner: schema?.owner ?? null,
          versions: (schema ? (versions.get(schema.id) ?? []) : []).map(({ version, state }) => ({
            version,
            state,
          })),
        };
      }),
      dependencies: await this.#dependencies(session, {}),
    });
  }

  /** What a stored version, or a source that has not been submitted, would mean for known services. */
  async impact(identifier: string, query: ImpactQuery = {}): Promise<ImpactReport> {
    this.require('read');
    return this.transaction(async (session) => {
      const schema = await findSchema(session, identifier);
      const records = (await session.versions.list({ where: { schemaId: schema.id } })).filter(
        (v) => v.state !== 'rejected',
      );
      const parse = (v: { source: string; formatOptions: FormatOptions }) =>
        this.engines.formats.parse(schema.format, v.source, v.formatOptions).schema;
      let proposed: { version: number | null; schema: ReturnType<typeof parse> };
      if (query.source !== undefined) {
        proposed = {
          version: null,
          schema: parse({ source: query.source, formatOptions: query.formatOptions ?? {} }),
        };
      } else {
        const number = query.version ?? schema.latestVersion;
        const record = records.find((v) => v.version === number);
        if (!record)
          throw new EventSchemaError(
            'VERSION_NOT_FOUND',
            `${formatEventRef(schema)} has no version ${number ?? ''}`.trimEnd(),
          );
        proposed = { version: record.version, schema: parse(record) };
      }
      const filter: DependencyFilter = {
        ...(query.environment ? { environment: query.environment } : {}),
        ...(query.evidence ? { evidence: query.evidence } : {}),
      };
      const graph = await this.#graph(session);
      const key = `${schema.namespace}/${schema.name}`;
      return this.engines.impact.analyze({
        event: { namespace: schema.namespace, name: schema.name },
        proposed,
        versions: records
          .filter((v) => v.state !== 'pending_approval')
          .map((v) => ({ version: v.version, schema: parse(v), state: v.state })),
        policy: query.policy ?? schema.compatibilityPolicy,
        dependencies: [...graph.consumersOf(key, filter), ...graph.producersOf(key, filter)],
        downstream: graph.downstream(key, filter),
      });
    });
  }
}

/** Names must not look like ids, since both are accepted wherever a service is mentioned. */
function assertServiceName(name: string): void {
  if (name.startsWith('svc_')) throw notFound(`Service ${name}`);
  assertSlug(name, 'Service name');
}

export function assertHistorySize(rows: number, filter: string): void {
  if (rows <= MAX_HISTORY_ROWS) return;
  throw new EventSchemaError(
    'INVALID_INPUT',
    `This period has more than ${MAX_HISTORY_ROWS} hourly records`,
    { hint: `Ask for ${filter}, for a shorter period, or for daily sums.` },
  );
}

async function nameServices<T extends { serviceId: string }>(
  session: StoreSession,
  rows: readonly T[],
): Promise<Array<T & { service: string }>> {
  const names = new Map((await session.services.list()).map((s) => [s.id, s.name]));
  return rows.flatMap((row) => {
    const service = names.get(row.serviceId);
    return service === undefined ? [] : [{ ...row, service }];
  });
}

async function findService(session: StoreSession, nameOrId: string): Promise<ServiceRecord> {
  const service = await session.services.find(
    nameOrId.startsWith('svc_') ? { id: nameOrId } : { name: nameOrId },
  );
  if (!service) throw notFound(`Service "${nameOrId}"`);
  return service;
}

async function findEnvironment(session: StoreSession, name: string): Promise<Environment> {
  const environments = await session.environments.list();
  const found = environments.find((e) => e.name === name);
  if (!found) {
    throw new EventSchemaError('INVALID_INPUT', `The environment "${name}" does not exist`, {
      hint: `Known environments: ${environments.map((e) => e.name).join(', ')}.`,
    });
  }
  return found;
}

/** Finds the event that a reference means, whether or not a schema is registered for it. */
async function locateEvent(
  session: StoreSession,
  ref: string,
): Promise<{ namespace: string; name: string; schema: SchemaRecord | null }> {
  try {
    const schema = await findSchema(session, ref);
    return { namespace: schema.namespace, name: schema.name, schema };
  } catch (error) {
    if (!EventSchemaError.is(error, 'UNKNOWN_SCHEMA') || ref.startsWith('sch_')) throw error;
    const { namespace = DEFAULT_NAMESPACE, name } = parseEventRef(ref);
    return { namespace, name, schema: null };
  }
}

export interface EvidenceInput {
  declarations: readonly Declaration[];
  observations: readonly Observation[];
  environments: readonly Environment[];
  services: readonly ServiceRecord[];
  /** Usage of the last 24 hours. */
  usage: readonly UsageTotal[];
  settings: Pick<OrganisationSettings, 'staleAfterHours' | 'failingErrorRate'>;
  now: number;
}

/** Puts what services declare next to what telemetry shows, without mixing the two up. */
export function mergeEvidence(input: EvidenceInput): Dependency[] {
  type Key = Pick<Declaration, 'serviceId' | 'namespace' | 'event' | 'role' | 'environment'>;
  const keyOf = (k: Key): string => [k.serviceId, k.namespace, k.event, k.role, k.environment].join('|');
  const declared = new Map(input.declarations.map((d) => [keyOf(d), d]));
  const observed = Map.groupBy(input.observations, keyOf);
  const usage = Map.groupBy(input.usage, keyOf);
  const services = new Map(input.services.map((s) => [s.id, s]));
  const kinds = new Map(input.environments.map((e) => [e.name, e.kind]));
  const staleBefore = new Date(input.now - input.settings.staleAfterHours * HOUR).toISOString();

  return [...new Set([...declared.keys(), ...observed.keys()])].sort().flatMap((key) => {
    const declaration = declared.get(key);
    const seen = observed.get(key) ?? [];
    const { serviceId, namespace, event, role, environment } = (declaration ?? seen[0])!;
    const service = services.get(serviceId);
    if (!service) return [];
    const recent = seen.filter((o) => o.lastSeenAt >= staleBefore);
    let inUse = versionsOf(recent);
    if (inUse.length === 0)
      inUse =
        declaration?.version != null
          ? [declaration.version]
          : versionsOf(seen.toSorted(byLastSeen).slice(0, 1));
    return {
      service: { id: service.id, name: service.name, application: service.application, owner: service.owner },
      namespace,
      event,
      role,
      environment,
      environmentKind: kinds.get(environment) ?? 'development',
      evidence: declaration ? (seen.length > 0 ? 'both' : 'declared') : 'observed',
      declared: declaration
        ? {
            version: declaration.version,
            declaredBy: declaration.declaredBy,
            declaredAt: declaration.declaredAt,
          }
        : null,
      observed: seen
        .map(({ version, messageCount, errorCount, firstSeenAt, lastSeenAt }) => ({
          version,
          messageCount,
          errorCount,
          firstSeenAt,
          lastSeenAt,
        }))
        .sort((a, b) => (a.version ?? 0) - (b.version ?? 0)),
      activeVersions: inUse,
      health: healthOf(seen, recent.length > 0, usage.get(key) ?? [], input.settings),
    } satisfies Dependency;
  });
}

const byLastSeen = (a: Observation, b: Observation): number => b.lastSeenAt.localeCompare(a.lastSeenAt);
const versionsOf = (rows: readonly Observation[]): number[] =>
  [...new Set(rows.flatMap((o) => (o.version === null ? [] : [o.version])))].sort((a, b) => a - b);

function healthOf(
  seen: readonly Observation[],
  isRecent: boolean,
  lastDay: readonly UsageTotal[],
  settings: EvidenceInput['settings'],
): DependencyHealth {
  if (seen.length === 0)
    return { status: 'unknown', reason: 'Declared only; no telemetry has been reported.' };
  const lastSeen = seen.toSorted(byLastSeen)[0]!.lastSeenAt;
  if (!isRecent) return { status: 'stale', reason: `No telemetry since ${lastSeen}.` };
  const messages = lastDay.reduce((sum, u) => sum + u.messageCount, 0);
  const errors = lastDay.reduce((sum, u) => sum + u.errorCount, 0);
  if (messages === 0)
    return { status: 'healthy', reason: `No messages in the last 24 hours; last seen ${lastSeen}.` };
  const rate = errors / messages;
  const text = `${errors} of ${messages} messages failed in the last 24 hours.`;
  return { status: rate > settings.failingErrorRate ? 'failing' : 'healthy', reason: text };
}
