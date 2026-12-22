import {
  type ApiKeyRecord,
  createId,
  EventSchemaError,
  type Organisation,
  type User,
} from '@eventschema/core';
import {
  type Collection,
  hourOf,
  type ListQuery,
  type RegistryStore,
  type SchemaSearch,
  type StoreSession,
  type SystemStore,
  type TableName,
  type Tables,
  UNIQUE,
  type UsageFilter,
  type UsageIncrement,
  type ValidationFilter,
  type ValidationIncrement,
  type Where,
} from '@eventschema/registry';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { PgColumn, PgDatabase, PgQueryResultHKT, PgTable } from 'drizzle-orm/pg-core';
import { isRetryable, translate } from './errors.js';
import * as t from './tables.js';

export type Database = PgDatabase<PgQueryResultHKT, Record<string, never>>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const TABLES = {
  projects: t.projects,
  namespaces: t.namespaces,
  events: t.events,
  schemas: t.schemas,
  versions: t.schemaVersions,
  checks: t.compatibilityChecks,
  approvals: t.approvals,
  services: t.services,
  environments: t.environments,
  declarations: t.declarations,
  observations: t.observations,
  policies: t.governancePolicies,
  audit: t.auditLog,
  apiKeys: t.apiKeys,
  memberships: t.memberships,
} as const satisfies Record<TableName, PgTable>;

const MAX_ATTEMPTS = 4;
/** Rows per statement, well below the limit of 65535 parameters. */
const CHUNK = 2000;

/** Keeps the registry in PostgreSQL 15 or later. */
export class PostgresStore implements RegistryStore {
  readonly #db: Database;
  readonly #close: () => Promise<void>;

  constructor(db: Database, close: () => Promise<void> = async () => {}) {
    this.#db = db;
    this.#close = close;
  }

  async transaction<T>(organisationId: string, work: (session: StoreSession) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.org_id', ${organisationId}, true)`);
          const [found] = await tx
            .select({ id: t.organisations.id })
            .from(t.organisations)
            .where(eq(t.organisations.id, organisationId));
          if (!found) throw new EventSchemaError('NOT_FOUND', 'The organisation does not exist');
          return work(createSession(tx, organisationId));
        });
      } catch (error) {
        if (!isRetryable(error) || attempt === MAX_ATTEMPTS) throw translate(error);
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 20 * 2 ** attempt));
      }
    }
  }

  readonly system: SystemStore = {
    createOrganisation: (organisation) =>
      this.#system(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.org_id', ${organisation.id}, true)`);
        const [row] = await tx
          .insert(t.organisations)
          .values(organisation)
          .onConflictDoNothing({ target: t.organisations.slug })
          .returning();
        if (!row)
          throw new EventSchemaError(
            'CONFLICT',
            `An organisation with the slug "${organisation.slug}" already exists`,
          );
        return row;
      }),
    findOrganisation: (slugOrId) =>
      this.#system(async (tx) => {
        const [row] = await tx
          .select()
          .from(t.organisations)
          .where(or(eq(t.organisations.id, slugOrId), eq(t.organisations.slug, slugOrId)));
        return row ?? null;
      }),
    listOrganisations: () =>
      this.#system((tx) => tx.select().from(t.organisations).orderBy(asc(t.organisations.id))),
    findOrCreateUser: (user: User) =>
      this.#system(async (tx) => {
        const email = user.email.toLowerCase();
        await tx
          .insert(t.users)
          .values({ ...user, email })
          .onConflictDoNothing({ target: t.users.email });
        const [row] = await tx.select().from(t.users).where(eq(t.users.email, email));
        return row!;
      }),
    findApiKey: (hash) =>
      this.#db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.key_hash', ${hash}, true)`);
        const [row] = await tx.select().from(t.apiKeys).where(eq(t.apiKeys.hash, hash));
        return row ? { organisationId: row.orgId, key: toEntity(row) } : null;
      }),
    touchApiKey: async (organisationId, id, at) => {
      await this.transaction(organisationId, (session) => session.apiKeys.update(id, { lastUsedAt: at }));
    },
  };

  async #system<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    try {
      return await this.#db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.system', 'on', true)`);
        return work(tx);
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /** True when the database role is exempt from row-level security, which weakens tenant isolation. */
  async bypassesRowSecurity(): Promise<boolean> {
    const result = (await this.#db.execute(
      sql`SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`,
    )) as unknown as { rows: Array<{ bypass: boolean }> };
    return result.rows[0]?.bypass ?? false;
  }

  async ping(): Promise<void> {
    await this.#db.execute(sql`SELECT 1`);
  }

  close(): Promise<void> {
    return this.#close();
  }
}

type AnyRow = Record<string, unknown>;

/** Removes the columns that exist only in the database. */
function toEntity<T>(row: object): T {
  const { orgId: _org, hash: _hash, ...entity } = row as AnyRow;
  return entity as T;
}

function createCollection<K extends TableName>(
  tx: Transaction,
  organisationId: string,
  name: K,
): Collection<Tables[K]> {
  type T = Tables[K];
  // Drizzle cannot express "one of these tables", so columns are looked up by the entity's property names.
  const table = TABLES[name] as unknown as PgTable;
  const columns = getTableColumns(table) as Record<string, PgColumn>;
  const { id, orgId } = columns as { id: PgColumn; orgId: PgColumn };

  const filter = (where: Where<T> = {}): SQL | undefined => {
    const conditions: Array<SQL | undefined> = [eq(orgId, organisationId)];
    for (const [property, expected] of Object.entries(where)) {
      const column = columns[property];
      if (!column) throw new Error(`${name} has no column ${property}`);
      if (expected === undefined) continue;
      if (Array.isArray(expected))
        conditions.push(expected.length > 0 ? inArray(column, expected) : sql`false`);
      else conditions.push(expected === null ? isNull(column) : eq(column, expected));
    }
    return and(...conditions);
  };
  const values = (record: T): AnyRow => ({ ...record, orgId: organisationId });

  const collection: Collection<T> = {
    async insert(record) {
      const [row] = await tx.insert(table).values(values(record)).returning();
      return toEntity(row as object);
    },
    async insertIfAbsent(record) {
      const inserted = (await tx
        .insert(table)
        .values(values(record))
        .onConflictDoNothing()
        .returning()) as object[];
      if (inserted[0]) return toEntity(inserted[0]);
      const unique = UNIQUE[name] as ReadonlyArray<keyof T>;
      const existing = await collection.find(
        Object.fromEntries(unique.map((c) => [c, record[c]])) as Where<T>,
      );
      if (!existing) throw new EventSchemaError('CONFLICT', `${name}: ${record.id} already exists`);
      return existing;
    },
    async update(recordId, patch) {
      if (Object.keys(patch).length === 0) return collection.get(recordId);
      const rows = (await tx
        .update(table)
        .set(patch as AnyRow)
        .where(and(eq(orgId, organisationId), eq(id, recordId)))
        .returning()) as object[];
      return rows[0] ? toEntity(rows[0]) : null;
    },
    async delete(recordId) {
      const rows = await tx
        .delete(table)
        .where(and(eq(orgId, organisationId), eq(id, recordId)))
        .returning({ id });
      return rows.length > 0;
    },
    get: (recordId) => collection.find({ id: recordId } as unknown as Where<T>),
    async find(where) {
      const [row] = await tx.select().from(table).where(filter(where)).orderBy(asc(id)).limit(1);
      return row ? toEntity(row) : null;
    },
    async list({ where, order = 'asc', after, limit }: ListQuery<T> = {}) {
      const next = after === undefined ? undefined : order === 'asc' ? gt(id, after) : lt(id, after);
      const query = tx
        .select()
        .from(table)
        .where(and(filter(where), next))
        .orderBy(order === 'asc' ? asc(id) : desc(id))
        .$dynamic();
      const rows = await (limit === undefined ? query : query.limit(limit));
      return rows.map((row) => toEntity<T>(row));
    },
    async count(where, after) {
      const [row] = await tx
        .select({ value: count() })
        .from(table)
        .where(and(filter(where), after === undefined ? undefined : gt(id, after)));
      return row!.value;
    },
  };
  return collection;
}

function createSession(tx: Transaction, organisationId: string): StoreSession {
  const collections = Object.fromEntries(
    (Object.keys(TABLES) as TableName[]).map((name) => [name, createCollection(tx, organisationId, name)]),
  ) as unknown as { [K in TableName]: Collection<Tables[K]> };
  const { schemas, organisations, usageHourly, validationHourly, observations } = t;
  const usageWhere = ({ since, namespace, event, serviceId }: UsageFilter) =>
    and(
      eq(usageHourly.orgId, organisationId),
      gte(usageHourly.bucket, hourOf(since)),
      namespace === undefined ? undefined : eq(usageHourly.namespace, namespace),
      event === undefined ? undefined : eq(usageHourly.event, event),
      serviceId === undefined ? undefined : eq(usageHourly.serviceId, serviceId),
    );
  const validationWhere = ({ since, schemaId }: ValidationFilter) =>
    and(
      eq(validationHourly.orgId, organisationId),
      gte(validationHourly.bucket, hourOf(since)),
      schemaId === undefined ? undefined : eq(validationHourly.schemaId, schemaId),
    );
  const dayOf = (bucket: typeof usageHourly.bucket | typeof validationHourly.bucket) =>
    sql<string>`to_char(${bucket} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const dependencyOf = (table: typeof usageHourly) => [
    table.serviceId,
    table.namespace,
    table.event,
    table.role,
    table.environment,
    table.version,
  ];

  return {
    ...collections,

    async organisation(): Promise<Organisation> {
      const [row] = await tx.select().from(organisations).where(eq(organisations.id, organisationId));
      return row!;
    },
    async updateOrganisation(patch) {
      const [row] = await tx
        .update(organisations)
        .set(patch)
        .where(eq(organisations.id, organisationId))
        .returning();
      return row!;
    },
    async lockSchema(id) {
      const [row] = await tx
        .select()
        .from(schemas)
        .where(and(eq(schemas.orgId, organisationId), eq(schemas.id, id)))
        .for('update');
      return row ? toEntity(row) : null;
    },
    async searchSchemas(query: SchemaSearch) {
      const text = sql`lower(concat_ws(' ', ${schemas.name}, ${schemas.namespace}, ${schemas.description}, ${schemas.owner}, array_to_string(${schemas.tags}, ' ')))`;
      const words = (query.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const { after } = query;
      const rows = await tx
        .select()
        .from(schemas)
        .where(
          and(
            eq(schemas.orgId, organisationId),
            query.status ? eq(schemas.status, query.status) : sql`${schemas.status} <> 'deleted'`,
            query.namespace ? eq(schemas.namespace, query.namespace) : undefined,
            query.format ? eq(schemas.format, query.format) : undefined,
            query.owner ? eq(schemas.owner, query.owner) : undefined,
            query.tag ? sql`${schemas.tags} @> ARRAY[${query.tag}]::text[]` : undefined,
            ...words.map((word) => sql`position(${word} in ${text}) > 0`),
            after ? sql`(${schemas.name}, ${schemas.id}) > (${after.name}, ${after.id})` : undefined,
          ),
        )
        .orderBy(asc(schemas.name), asc(schemas.id))
        .limit(query.limit);
      return rows.map((row) => toEntity(row));
    },

    async recordUsage(increments: readonly UsageIncrement[]) {
      const totals = new Map<string, UsageIncrement & { first: string; last: string }>();
      const hours = new Map<string, Omit<UsageIncrement, 'at'> & { bucket: string }>();
      for (const increment of increments) {
        const { at, messageCount, errorCount, ...dependency } = increment;
        const key = JSON.stringify([
          dependency.serviceId,
          dependency.namespace,
          dependency.event,
          dependency.role,
          dependency.environment,
          dependency.version,
        ]);
        const total = totals.get(key);
        if (total) {
          total.messageCount += messageCount;
          total.errorCount += errorCount;
          if (at < total.first) total.first = at;
          if (at > total.last) total.last = at;
        } else totals.set(key, { ...increment, first: at, last: at });
        const bucket = hourOf(at);
        const hour = hours.get(`${bucket}${key}`);
        if (hour) {
          hour.messageCount += messageCount;
          hour.errorCount += errorCount;
        } else hours.set(`${bucket}${key}`, { ...dependency, messageCount, errorCount, bucket });
      }
      // Rows are always touched in the same order, so that parallel reports wait instead of deadlocking.
      for (const rows of chunks(sortedValues(totals))) {
        await tx
          .insert(observations)
          .values(
            rows.map(({ at: _at, first, last, ...row }) => ({
              ...row,
              orgId: organisationId,
              id: createId('obs'),
              firstSeenAt: first,
              lastSeenAt: last,
            })),
          )
          .onConflictDoUpdate({
            target: [
              observations.orgId,
              observations.serviceId,
              observations.namespace,
              observations.event,
              observations.role,
              observations.environment,
              observations.version,
            ],
            set: {
              messageCount: sql`${observations.messageCount} + excluded.message_count`,
              errorCount: sql`${observations.errorCount} + excluded.error_count`,
              firstSeenAt: sql`least(${observations.firstSeenAt}, excluded.first_seen_at)`,
              lastSeenAt: sql`greatest(${observations.lastSeenAt}, excluded.last_seen_at)`,
            },
          });
      }
      for (const rows of chunks(sortedValues(hours))) {
        await tx
          .insert(usageHourly)
          .values(rows.map((row) => ({ ...row, orgId: organisationId })))
          .onConflictDoUpdate({
            target: [
              usageHourly.orgId,
              usageHourly.bucket,
              usageHourly.serviceId,
              usageHourly.namespace,
              usageHourly.event,
              usageHourly.role,
              usageHourly.environment,
              usageHourly.version,
            ],
            set: {
              messageCount: sql`${usageHourly.messageCount} + excluded.message_count`,
              errorCount: sql`${usageHourly.errorCount} + excluded.error_count`,
            },
          });
      }
    },
    async usageHistory({ limit, ...filter }: UsageFilter & { limit?: number }) {
      const query = tx
        .select()
        .from(usageHourly)
        .where(usageWhere(filter))
        .orderBy(asc(usageHourly.bucket), ...dependencyOf(usageHourly).map((column) => asc(column)));
      return (await (limit === undefined ? query : query.limit(limit))).map((row) => toEntity(row));
    },
    async usageByDay(filter: UsageFilter) {
      return tx
        .select({
          day: dayOf(usageHourly.bucket),
          role: usageHourly.role,
          messageCount: sql`sum(${usageHourly.messageCount})`.mapWith(Number),
          errorCount: sql`sum(${usageHourly.errorCount})`.mapWith(Number),
        })
        .from(usageHourly)
        .where(usageWhere(filter))
        .groupBy(sql`1`, usageHourly.role)
        .orderBy(sql`1`, asc(usageHourly.role));
    },
    async usageTotals(filter: UsageFilter) {
      const { serviceId, namespace, event, role, environment, version } = usageHourly;
      return tx
        .select({
          serviceId,
          namespace,
          event,
          role,
          environment,
          version,
          messageCount: sql`sum(${usageHourly.messageCount})`.mapWith(Number),
          errorCount: sql`sum(${usageHourly.errorCount})`.mapWith(Number),
          lastBucket: sql`max(${usageHourly.bucket})`.mapWith(usageHourly.bucket),
        })
        .from(usageHourly)
        .where(usageWhere(filter))
        .groupBy(...dependencyOf(usageHourly))
        .orderBy(...dependencyOf(usageHourly).map((column) => asc(column)));
    },

    async recordValidation(increments: readonly ValidationIncrement[]) {
      const buckets = new Map<string, ValidationIncrement>();
      for (const increment of increments) {
        const row = { ...increment, bucket: hourOf(increment.bucket) };
        const key = JSON.stringify([row.bucket, row.schemaId, row.version, row.outcome]);
        const known = buckets.get(key);
        if (known) known.count += row.count;
        else buckets.set(key, row);
      }
      for (const rows of chunks(sortedValues(buckets))) {
        await tx
          .insert(validationHourly)
          .values(rows.map((row) => ({ ...row, orgId: organisationId })))
          .onConflictDoUpdate({
            target: [
              validationHourly.orgId,
              validationHourly.bucket,
              validationHourly.schemaId,
              validationHourly.version,
              validationHourly.outcome,
            ],
            set: { count: sql`${validationHourly.count} + excluded.count` },
          });
      }
    },
    async validationHistory({ limit, ...filter }: ValidationFilter & { limit?: number }) {
      const query = tx
        .select()
        .from(validationHourly)
        .where(validationWhere(filter))
        .orderBy(
          asc(validationHourly.bucket),
          asc(validationHourly.schemaId),
          asc(validationHourly.version),
          asc(validationHourly.outcome),
        );
      return (await (limit === undefined ? query : query.limit(limit))).map((row) => toEntity(row));
    },
    async validationByDay(filter: ValidationFilter) {
      return tx
        .select({
          day: dayOf(validationHourly.bucket),
          outcome: validationHourly.outcome,
          count: sql`sum(${validationHourly.count})`.mapWith(Number),
        })
        .from(validationHourly)
        .where(validationWhere(filter))
        .groupBy(sql`1`, validationHourly.outcome)
        .orderBy(sql`1`, asc(validationHourly.outcome));
    },

    async purgeSchema(id) {
      const [schema] = await tx
        .select()
        .from(schemas)
        .where(and(eq(schemas.orgId, organisationId), eq(schemas.id, id)))
        .for('update');
      if (schema?.status !== 'deleted')
        throw new EventSchemaError('INVALID_STATE', 'Only deleted schemas can be purged');
      for (const table of [t.approvals, t.compatibilityChecks, validationHourly, t.schemaVersions]) {
        await tx.delete(table).where(and(eq(table.orgId, organisationId), eq(table.schemaId, id)));
      }
      await tx.delete(schemas).where(and(eq(schemas.orgId, organisationId), eq(schemas.id, id)));
    },
    async users(ids) {
      return ids.length === 0
        ? []
        : tx
            .select()
            .from(t.users)
            .where(inArray(t.users.id, [...ids]))
            .orderBy(asc(t.users.id));
    },
    async insertApiKey(record: ApiKeyRecord, hash: string) {
      const [row] = await tx
        .insert(t.apiKeys)
        .values({ ...record, hash, orgId: organisationId })
        .returning();
      return toEntity(row!);
    },
  };
}

const sortedValues = <V>(map: Map<string, V>): V[] =>
  [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, value]) => value);

function* chunks<T>(rows: T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += CHUNK) yield rows.slice(i, i + CHUNK);
}
