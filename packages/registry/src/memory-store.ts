import {
  type ApiKeyRecord,
  compareStrings,
  deepEqual,
  EventSchemaError,
  type Organisation,
  type SchemaRecord,
  type UsageBucket,
  type User,
  type ValidationBucket,
} from '@eventschema/core';
import {
  type Collection,
  type ListQuery,
  type RegistryStore,
  type StoreSession,
  type SystemStore,
  type TableName,
  type Tables,
  UNIQUE,
  type UsageByDay,
  type UsageFilter,
  type UsageTotal,
  type ValidationByDay,
  type ValidationFilter,
  type Where,
} from './store.js';

interface Tenant {
  organisation: Organisation;
  tables: { [K in TableName]: Map<string, Tables[K]> };
  usage: Map<string, UsageBucket>;
  validation: Map<string, ValidationBucket>;
}

export interface MemorySnapshot {
  version: 1;
  users: User[];
  keyHashes: Array<[hash: string, organisationId: string, keyId: string]>;
  tenants: Array<{
    organisation: Organisation;
    tables: { [K in TableName]?: Tables[K][] };
    usage: UsageBucket[];
    validation: ValidationBucket[];
  }>;
}

const TABLES: TableName[] = [
  'projects',
  'namespaces',
  'events',
  'schemas',
  'versions',
  'checks',
  'approvals',
  'services',
  'environments',
  'declarations',
  'observations',
  'policies',
  'audit',
  'apiKeys',
  'memberships',
];

function findUsage(tenant: Tenant, { since, namespace, event, serviceId }: UsageFilter): UsageBucket[] {
  return [...tenant.usage.values()].filter(
    (u) =>
      u.bucket >= hourOf(since) &&
      (!namespace || u.namespace === namespace) &&
      (!event || u.event === event) &&
      (!serviceId || u.serviceId === serviceId),
  );
}

function findValidation(tenant: Tenant, { since, schemaId }: ValidationFilter): ValidationBucket[] {
  return [...tenant.validation.values()].filter(
    (v) => v.bucket >= hourOf(since) && (!schemaId || v.schemaId === schemaId),
  );
}

export const hourOf = (at: string): string => `${new Date(at).toISOString().slice(0, 13)}:00:00.000Z`;

/** Keeps everything in memory. For tests, for local use through the CLI, and as the reference store. */
export class MemoryStore implements RegistryStore {
  readonly #tenants = new Map<string, Tenant>();
  readonly #users = new Map<string, User>();
  readonly #keys = new Map<string, { organisationId: string; keyId: string }>();
  #queue: Promise<unknown> = Promise.resolve();

  /** Runs transactions one after another and undoes the changes of any that fails. */
  transaction<T>(organisationId: string, work: (session: StoreSession) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const tenant = this.#tenants.get(organisationId);
      if (!tenant) throw new EventSchemaError('NOT_FOUND', 'The organisation does not exist');
      const undo: Array<() => void> = [];
      try {
        const result = await work(this.#session(tenant, undo));
        if (undo.length > 0) await this.afterCommit();
        return result;
      } catch (error) {
        for (const revert of undo.reverse()) revert();
        throw error;
      }
    };
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /** Called after each transaction that changed something. */
  protected async afterCommit(): Promise<void> {}

  async ping(): Promise<void> {}
  async close(): Promise<void> {
    await this.#queue;
  }

  readonly system: SystemStore = {
    createOrganisation: async (organisation) => {
      if ([...this.#tenants.values()].some((t) => t.organisation.slug === organisation.slug)) {
        throw new EventSchemaError(
          'CONFLICT',
          `An organisation with the slug "${organisation.slug}" already exists`,
        );
      }
      const tables = Object.fromEntries(
        TABLES.map((name) => [name, new Map()]),
      ) as unknown as Tenant['tables'];
      this.#tenants.set(organisation.id, {
        organisation: structuredClone(organisation),
        tables,
        usage: new Map(),
        validation: new Map(),
      });
      await this.afterCommit();
      return structuredClone(organisation);
    },
    findOrganisation: async (slugOrId) => {
      const found = [...this.#tenants.values()].find(
        ({ organisation: o }) => o.id === slugOrId || o.slug === slugOrId,
      );
      return found ? structuredClone(found.organisation) : null;
    },
    listOrganisations: async () => [...this.#tenants.values()].map((t) => structuredClone(t.organisation)),
    findOrCreateUser: async (user) => {
      const email = user.email.toLowerCase();
      const existing = [...this.#users.values()].find((u) => u.email === email);
      if (existing) return { ...existing };
      this.#users.set(user.id, { ...user, email });
      await this.afterCommit();
      return { ...user, email };
    },
    findApiKey: async (hash) => {
      const entry = this.#keys.get(hash);
      const key = entry && this.#tenants.get(entry.organisationId)?.tables.apiKeys.get(entry.keyId);
      return entry && key ? { organisationId: entry.organisationId, key: structuredClone(key) } : null;
    },
    touchApiKey: async (organisationId, id, at) => {
      const key = this.#tenants.get(organisationId)?.tables.apiKeys.get(id);
      if (key) key.lastUsedAt = at;
    },
  };

  /** Serialisable copy of the whole store. */
  snapshot(): MemorySnapshot {
    return structuredClone({
      version: 1 as const,
      users: [...this.#users.values()],
      keyHashes: [...this.#keys].map(([hash, k]): [string, string, string] => [
        hash,
        k.organisationId,
        k.keyId,
      ]),
      tenants: [...this.#tenants.values()].map((t) => ({
        organisation: t.organisation,
        tables: Object.fromEntries(TABLES.map((name) => [name, [...t.tables[name].values()]])),
        usage: [...t.usage.values()],
        validation: [...t.validation.values()],
      })),
    });
  }

  restore(snapshot: MemorySnapshot): void {
    if (snapshot.version !== 1) {
      throw new EventSchemaError(
        'INVALID_INPUT',
        `Unsupported registry file version ${String(snapshot.version)}`,
      );
    }
    this.#tenants.clear();
    this.#users.clear();
    this.#keys.clear();
    for (const user of snapshot.users) this.#users.set(user.id, user);
    for (const [hash, organisationId, keyId] of snapshot.keyHashes)
      this.#keys.set(hash, { organisationId, keyId });
    for (const tenant of snapshot.tenants) {
      const tables = Object.fromEntries(
        TABLES.map((name) => [
          name,
          new Map((tenant.tables[name] ?? []).map((row: { id: string }) => [row.id, row])),
        ]),
      ) as unknown as Tenant['tables'];
      this.#tenants.set(tenant.organisation.id, {
        organisation: tenant.organisation,
        tables,
        usage: new Map(tenant.usage.map((u) => [usageKey(u), u])),
        validation: new Map(tenant.validation.map((v) => [validationKey(v), v])),
      });
    }
  }

  #session(tenant: Tenant, undo: Array<() => void>): StoreSession {
    const collections = Object.fromEntries(
      TABLES.map((name) => [name, createCollection(name, tenant.tables[name] as Map<string, never>, undo)]),
    ) as unknown as { [K in TableName]: Collection<Tables[K]> };

    const setIn = <V>(map: Map<string, V>, key: string, value: V): void => {
      const previous = map.get(key);
      undo.push(() => {
        if (previous === undefined) map.delete(key);
        else map.set(key, previous);
      });
      map.set(key, value);
    };

    return {
      ...collections,
      organisation: async () => structuredClone(tenant.organisation),
      updateOrganisation: async (patch) => {
        const previous = tenant.organisation;
        undo.push(() => {
          tenant.organisation = previous;
        });
        tenant.organisation = structuredClone({ ...previous, ...patch });
        return structuredClone(tenant.organisation);
      },
      // Transactions already run one at a time.
      lockSchema: (id) => collections.schemas.get(id),
      searchSchemas: async (query) => {
        const words = (query.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const matches = (s: SchemaRecord): boolean => {
          const text = [s.name, s.namespace, s.description, s.owner ?? '', ...s.tags].join(' ').toLowerCase();
          return (
            (query.status ? s.status === query.status : s.status !== 'deleted') &&
            (!query.namespace || s.namespace === query.namespace) &&
            (!query.format || s.format === query.format) &&
            (!query.owner || s.owner === query.owner) &&
            (!query.tag || s.tags.includes(query.tag)) &&
            words.every((word) => text.includes(word))
          );
        };
        const { after } = query;
        return structuredClone(
          [...tenant.tables.schemas.values()]
            .filter(matches)
            .sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.id, b.id))
            .filter(
              (s) => !after || (compareStrings(s.name, after.name) || compareStrings(s.id, after.id)) > 0,
            )
            .slice(0, query.limit),
        );
      },
      recordUsage: async (increments) => {
        const index = new Map([...tenant.tables.observations.values()].map((o) => [observationKey(o), o]));
        for (const { at, ...inc } of increments) {
          const existing = index.get(observationKey(inc));
          if (existing) {
            const updated = {
              ...existing,
              messageCount: existing.messageCount + inc.messageCount,
              errorCount: existing.errorCount + inc.errorCount,
              firstSeenAt: [at, existing.firstSeenAt].sort()[0]!,
              lastSeenAt: [at, existing.lastSeenAt].sort()[1]!,
            };
            setIn(tenant.tables.observations, existing.id, updated);
            index.set(observationKey(inc), updated);
          } else {
            const created = { ...inc, id: `obs_${observationKey(inc)}`, firstSeenAt: at, lastSeenAt: at };
            setIn(tenant.tables.observations, created.id, created);
            index.set(observationKey(inc), created);
          }
          const bucket = { ...inc, bucket: hourOf(at) };
          const known = tenant.usage.get(usageKey(bucket));
          if (known) {
            bucket.messageCount += known.messageCount;
            bucket.errorCount += known.errorCount;
          }
          setIn(tenant.usage, usageKey(bucket), bucket);
        }
      },
      usageHistory: async ({ limit, ...filter }) =>
        structuredClone(
          findUsage(tenant, filter)
            .sort((a, b) => compareStrings(a.bucket, b.bucket) || compareStrings(usageKey(a), usageKey(b)))
            .slice(0, limit),
        ),
      usageByDay: async (filter) => {
        const days = new Map<string, UsageByDay>();
        for (const { bucket, role, messageCount, errorCount } of findUsage(tenant, filter)) {
          const day = bucket.slice(0, 10);
          const sum = days.get(day + role) ?? { day, role, messageCount: 0, errorCount: 0 };
          sum.messageCount += messageCount;
          sum.errorCount += errorCount;
          days.set(day + role, sum);
        }
        return [...days.values()].sort(
          (a, b) => compareStrings(a.day, b.day) || compareStrings(a.role, b.role),
        );
      },
      usageTotals: async (filter) => {
        const totals = new Map<string, UsageTotal>();
        for (const { bucket, ...row } of findUsage(tenant, filter)) {
          const key = observationKey(row);
          const sum = totals.get(key);
          if (!sum) {
            totals.set(key, { ...row, lastBucket: bucket });
            continue;
          }
          sum.messageCount += row.messageCount;
          sum.errorCount += row.errorCount;
          if (bucket > sum.lastBucket) sum.lastBucket = bucket;
        }
        return [...totals.entries()].sort(([a], [b]) => compareStrings(a, b)).map(([, total]) => total);
      },
      recordValidation: async (increments) => {
        for (const inc of increments) {
          const row = { ...inc, bucket: hourOf(inc.bucket) };
          const known = tenant.validation.get(validationKey(row));
          setIn(tenant.validation, validationKey(row), { ...row, count: row.count + (known?.count ?? 0) });
        }
      },
      validationHistory: async ({ limit, ...filter }) =>
        structuredClone(
          findValidation(tenant, filter)
            .sort((a, b) => compareStrings(validationKey(a), validationKey(b)))
            .slice(0, limit),
        ),
      validationByDay: async (filter) => {
        const days = new Map<string, ValidationByDay>();
        for (const { bucket, outcome, count } of findValidation(tenant, filter)) {
          const day = bucket.slice(0, 10);
          const sum = days.get(day + outcome) ?? { day, outcome, count: 0 };
          sum.count += count;
          days.set(day + outcome, sum);
        }
        return [...days.values()].sort(
          (a, b) => compareStrings(a.day, b.day) || compareStrings(a.outcome, b.outcome),
        );
      },
      purgeSchema: async (id) => {
        const removeWhere = <T>(map: Map<string, T>, test: (value: T) => boolean): void => {
          for (const [key, value] of [...map]) {
            if (!test(value)) continue;
            undo.push(() => map.set(key, value));
            map.delete(key);
          }
        };
        const schema = tenant.tables.schemas.get(id);
        if (schema?.status !== 'deleted')
          throw new EventSchemaError('INVALID_STATE', 'Only deleted schemas can be purged');
        for (const name of ['versions', 'checks', 'approvals'] as const) {
          removeWhere(tenant.tables[name] as Map<string, { schemaId: string }>, (row) => row.schemaId === id);
        }
        removeWhere(tenant.validation, (row) => row.schemaId === id);
        removeWhere(tenant.tables.schemas, (row) => row.id === id);
      },
      insertApiKey: async (key: ApiKeyRecord, hash) => {
        setIn(this.#keys, hash, { organisationId: tenant.organisation.id, keyId: key.id });
        return collections.apiKeys.insert(key);
      },
      users: async (ids) => ids.flatMap((id) => (this.#users.has(id) ? [{ ...this.#users.get(id)! }] : [])),
    };
  }
}

type DependencyKey = Pick<
  UsageBucket,
  'serviceId' | 'namespace' | 'event' | 'role' | 'environment' | 'version'
>;
const observationKey = (o: DependencyKey): string =>
  [o.serviceId, o.namespace, o.event, o.role, o.environment, o.version ?? '-'].join('|');
const usageKey = (u: UsageBucket): string => `${u.bucket}|${observationKey(u)}`;
const validationKey = (v: ValidationBucket): string => [v.bucket, v.schemaId, v.version, v.outcome].join('|');

function createCollection<K extends TableName>(
  name: K,
  rows: Map<string, Tables[K]>,
  undo: Array<() => void>,
): Collection<Tables[K]> {
  type T = Tables[K];
  const matches = (row: T, where: Where<T> | undefined): boolean =>
    Object.entries(where ?? {}).every(([key, expected]) => {
      if (expected === undefined) return true;
      const actual = row[key as keyof T];
      return Array.isArray(expected) ? expected.includes(actual) : actual === expected;
    });
  const assertUnique = (row: T): void => {
    const columns = UNIQUE[name] as ReadonlyArray<keyof T> | undefined;
    if (!columns) return;
    for (const other of rows.values()) {
      if (other.id !== row.id && columns.every((c) => deepEqual(other[c], row[c]))) {
        throw new EventSchemaError(
          'CONFLICT',
          `${name}: ${columns.map((c) => String(row[c])).join('/')} already exists`,
        );
      }
    }
  };
  const ordered = (): T[] => [...rows.values()].sort((a, b) => compareStrings(a.id, b.id));
  const collection: Collection<T> = {
    async insert(record) {
      if (rows.has(record.id)) throw new EventSchemaError('CONFLICT', `${name}: ${record.id} already exists`);
      assertUnique(record);
      rows.set(record.id, structuredClone(record));
      undo.push(() => rows.delete(record.id));
      return structuredClone(record);
    },
    async insertIfAbsent(record) {
      const columns = UNIQUE[name] as ReadonlyArray<keyof T>;
      const existing = [...rows.values()].find((row) => columns.every((c) => deepEqual(row[c], record[c])));
      return existing ? structuredClone(existing) : collection.insert(record);
    },
    async update(id, patch) {
      const current = rows.get(id);
      if (!current) return null;
      const next = structuredClone({ ...current, ...patch, id }) as T;
      if (name === 'versions') assertImmutable(current as Tables['versions'], next as Tables['versions']);
      assertUnique(next);
      rows.set(id, next);
      undo.push(() => rows.set(id, current));
      return structuredClone(next);
    },
    async delete(id) {
      const current = rows.get(id);
      if (!current) return false;
      rows.delete(id);
      undo.push(() => rows.set(id, current));
      return true;
    },
    get: async (id) => structuredClone(rows.get(id) ?? null),
    find: async (where) => structuredClone(ordered().find((row) => matches(row, where)) ?? null),
    async list(query: ListQuery<T> = {}) {
      const list = ordered().filter((row) => matches(row, query.where));
      if (query.order === 'desc') list.reverse();
      const { after } = query;
      const rest = after
        ? list.filter((row) => (query.order === 'desc' ? row.id < after : row.id > after))
        : list;
      return structuredClone(query.limit === undefined ? rest : rest.slice(0, query.limit));
    },
    count: async (where, after = '') =>
      [...rows.values()].filter((row) => row.id > after && matches(row, where)).length,
  };
  return collection;
}

const IMMUTABLE = [
  'schemaId',
  'version',
  'source',
  'formatOptions',
  'fingerprint',
  'createdBy',
  'createdAt',
] as const;

/** The content of a stored version never changes. PostgreSQL enforces the same rule with a trigger. */
export function assertImmutable(before: Tables['versions'], after: Tables['versions']): void {
  const changed = IMMUTABLE.filter((key) => !deepEqual(before[key], after[key]));
  if (changed.length > 0) {
    throw new EventSchemaError(
      'IMMUTABLE_VERSION',
      `Version ${before.version} is immutable; ${changed.join(', ')} cannot change`,
      {
        hint: 'Submit a new version instead.',
      },
    );
  }
}
