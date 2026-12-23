import {
  type ApiKeyRecord,
  type AuditRecord,
  assertSlug,
  COMPATIBILITY_POLICIES,
  createId,
  type Enforcement,
  EventSchemaError,
  type GovernancePolicyRecord,
  idBefore,
  type JsonObject,
  type Member,
  type Organisation,
  type OrganisationSettings,
  type Page,
  type Project,
  ROLES,
  type Role,
  type ValidationBucket,
  type ValidationOutcome,
} from '@eventschema/core';
import { decodeCursor, notFound, type PageQuery, pageSize, toPage, UseCases } from './context.js';
import { createSecret, hashSecret } from './secrets.js';
import { assertHistorySize, MAX_HISTORY_ROWS } from './services.js';
import type { StoreSession, ValidationByDay, ValidationFilter } from './store.js';

const DAY = 86_400_000;

export interface PolicyInput {
  name: string;
  type: string;
  description?: string;
  config?: JsonObject;
  enforcement?: Enforcement;
  namespaces?: string[];
}

export interface OverviewReport {
  schemas: { total: number; active: number; deprecated: number };
  events: { total: number; withoutSchema: number };
  services: { total: number; registered: number; observedOnly: number };
  versions: { deprecated: number };
  pendingApprovals: number;
  /** Incompatible changes that were submitted or checked during the period, published or not. */
  compatibilityViolations: number;
  periodDays: number;
  recentChanges: AuditRecord[];
}

/** Everything that concerns the organisation as a whole. */
export class OrganisationUseCases extends UseCases {
  async get(): Promise<Organisation> {
    this.require('read');
    return this.transaction((session) => session.organisation());
  }

  async updateSettings(input: Partial<OrganisationSettings> & { name?: string }): Promise<Organisation> {
    this.require('settings:write');
    const { name, ...settings } = input;
    if (
      settings.defaultCompatibilityPolicy &&
      !COMPATIBILITY_POLICIES.includes(settings.defaultCompatibilityPolicy)
    ) {
      throw new EventSchemaError(
        'INVALID_INPUT',
        `Unknown compatibility policy "${settings.defaultCompatibilityPolicy}"`,
      );
    }
    return this.transaction(async (session) => {
      const current = await session.organisation();
      const changes = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
      const updated = await session.updateOrganisation({
        ...(name ? { name } : {}),
        settings: { ...current.settings, ...changes },
      });
      await this.audit(
        session,
        'settings.updated',
        { type: 'organisation', id: current.id, name: updated.name },
        changes,
      );
      return updated;
    });
  }

  async projects(): Promise<Project[]> {
    this.require('read');
    return this.transaction((session) => session.projects.list());
  }

  async createProject(input: { slug: string; name: string; description?: string }): Promise<Project> {
    this.require('namespace:write');
    assertSlug(input.slug, 'Project');
    return this.transaction(async (session) => {
      const project = await session.projects.insert({
        id: createId('prj'),
        slug: input.slug,
        name: input.name,
        description: input.description ?? '',
        createdAt: this.now(),
      });
      await this.audit(session, 'project.created', { type: 'project', id: project.id, name: project.slug });
      return project;
    });
  }

  // --- governance policies ----------------------------------------------------------------------------

  async policies(): Promise<GovernancePolicyRecord[]> {
    this.require('read');
    return this.transaction((session) => session.policies.list());
  }

  policyTypes() {
    return this.engines.governance.listPolicyTypes();
  }

  /** Creates the policy with this name, or replaces it. */
  async savePolicy(input: PolicyInput): Promise<GovernancePolicyRecord> {
    this.require('policy:write');
    const { name, type, description = '', config = {}, enforcement = 'block', namespaces = [] } = input;
    this.engines.governance.assertValid({ type, config });
    return this.transaction(async (session) => {
      const now = this.now();
      const draft = {
        id: createId('pol'),
        name,
        type,
        description,
        config,
        enforcement,
        namespaces,
        createdAt: now,
        updatedAt: now,
      };
      const stored = await session.policies.insertIfAbsent(draft);
      const created = stored.id === draft.id;
      const policy = created
        ? stored
        : (await session.policies.update(stored.id, {
            type,
            description,
            config,
            enforcement,
            namespaces,
            updatedAt: now,
          }))!;
      await this.audit(
        session,
        created ? 'policy.created' : 'policy.updated',
        { type: 'policy', id: policy.id, name },
        { type, enforcement, config },
      );
      return policy;
    });
  }

  async deletePolicy(name: string): Promise<void> {
    this.require('policy:write');
    await this.transaction(async (session) => {
      const policy = await session.policies.find(name.startsWith('pol_') ? { id: name } : { name });
      if (!policy) throw notFound(`Policy "${name}"`);
      await session.policies.delete(policy.id);
      await this.audit(session, 'policy.deleted', { type: 'policy', id: policy.id, name: policy.name });
    });
  }

  // --- members and keys -------------------------------------------------------------------------------

  async members(): Promise<Member[]> {
    this.require('read');
    return this.transaction(async (session) => {
      const memberships = await session.memberships.list();
      const users = new Map((await session.users.list()).map((user) => [user.id, user]));
      return memberships.flatMap((m) =>
        users.has(m.userId) ? [{ ...users.get(m.userId)!, role: m.role }] : [],
      );
    });
  }

  async saveMember(input: { email: string; name?: string; role: Role }): Promise<Member> {
    this.require('member:write');
    if (!/^[^\s@]+@[^\s@]+$/.test(input.email))
      throw new EventSchemaError('INVALID_INPUT', 'The email address is not valid');
    return this.transaction(async (session) => {
      let user = await session.users.insertIfAbsent({
        id: createId('usr'),
        email: input.email.toLowerCase(),
        name: input.name ?? input.email,
        createdAt: this.now(),
      });
      if (input.name !== undefined && input.name !== user.name)
        user = (await session.users.update(user.id, { name: input.name }))!;
      const stored = await session.memberships.insertIfAbsent({
        id: createId('mem'),
        userId: user.id,
        role: input.role,
        createdAt: this.now(),
      });
      if (stored.role !== input.role) await session.memberships.update(stored.id, { role: input.role });
      await this.audit(
        session,
        'member.saved',
        { type: 'user', id: user.id, name: user.name },
        { role: input.role },
      );
      return { ...user, role: input.role };
    });
  }

  /** Ends a membership and revokes every key issued to the person. */
  async removeMember(userId: string): Promise<void> {
    this.require('member:write');
    await this.transaction(async (session) => {
      const membership = await session.memberships.find({ userId });
      if (!membership) throw notFound(`Member ${userId}`);
      await session.memberships.delete(membership.id);
      for (const key of await session.apiKeys.list({ where: { userId } })) {
        if (!key.revokedAt) await session.apiKeys.update(key.id, { revokedAt: this.now() });
      }
      const user = await session.users.get(userId);
      await this.audit(session, 'member.removed', { type: 'user', id: userId, name: user?.name ?? userId });
    });
  }

  async apiKeys(): Promise<ApiKeyRecord[]> {
    this.require('key:write');
    return this.transaction((session) => session.apiKeys.list({ order: 'desc' }));
  }

  /** The secret is returned once and cannot be recovered afterwards. */
  async createApiKey(input: {
    name: string;
    role: Role;
    userId?: string;
    expiresAt?: string;
  }): Promise<{ key: ApiKeyRecord; secret: string }> {
    this.require('key:write');
    if (input.expiresAt !== undefined && !(Date.parse(input.expiresAt) > this.engines.now().getTime())) {
      throw new EventSchemaError('INVALID_INPUT', 'The expiry date must lie in the future');
    }
    return this.transaction(async (session) => {
      if (input.userId && !(await session.memberships.find({ userId: input.userId })))
        throw notFound(`Member ${input.userId}`);
      return issueKey(session, { ...input, createdBy: this.context.actor.name, now: this.now() }, (key) =>
        this.audit(
          session,
          'api_key.created',
          { type: 'api_key', id: key.id, name: key.name },
          { role: key.role },
        ),
      );
    });
  }

  async revokeApiKey(id: string): Promise<void> {
    this.require('key:write');
    if (this.context.actor.type === 'api_key' && this.context.actor.id === id) {
      throw new EventSchemaError('INVALID_STATE', 'A key cannot revoke itself', {
        hint: 'Use another administrator key.',
      });
    }
    await this.transaction(async (session) => {
      const key = await session.apiKeys.get(id);
      if (!key) throw notFound(`API key ${id}`);
      if (!key.revokedAt) await session.apiKeys.update(id, { revokedAt: this.now() });
      await this.audit(session, 'api_key.revoked', { type: 'api_key', id, name: key.name });
    });
  }

  // --- reports ----------------------------------------------------------------------------------------

  async auditLog(query: PageQuery & { action?: string; targetId?: string } = {}): Promise<Page<AuditRecord>> {
    this.require('audit:read');
    const limit = pageSize(query.limit);
    return this.transaction(async (session) => {
      const rows = await session.audit.list({
        where: {
          ...(query.action ? { action: query.action } : {}),
          ...(query.targetId ? { targetId: query.targetId } : {}),
        },
        order: 'desc',
        limit: limit + 1,
        ...(query.cursor ? { after: decodeCursor(query.cursor) as string } : {}),
      });
      return toPage(rows, limit, (row) => row.id);
    });
  }

  async overview(periodDays = 30): Promise<OverviewReport> {
    this.require('read');
    return this.transaction(async (session) => {
      const active = await session.schemas.count({ status: 'active' });
      const deprecated = await session.schemas.count({ status: 'deprecated' });
      const events = await session.events.count();
      const deleted = await session.schemas.count({ status: 'deleted' });
      const services = await session.services.count();
      const observedOnly = await session.services.count({ origin: 'observed' });
      const since = idBefore('chk', this.engines.now().getTime() - periodDays * DAY);
      return {
        schemas: { total: active + deprecated, active, deprecated },
        events: {
          total: events - deleted,
          withoutSchema: Math.max(0, events - active - deprecated - deleted),
        },
        services: { total: services, registered: services - observedOnly, observedOnly },
        versions: { deprecated: await session.versions.count({ state: 'deprecated' }) },
        pendingApprovals: await session.approvals.count({ state: 'pending' }),
        compatibilityViolations: await session.checks.count({ compatible: false }, since),
        periodDays,
        recentChanges: await session.audit.list({
          where: { targetType: 'schema' },
          order: 'desc',
          limit: 10,
        }),
      };
    });
  }

  /** Adds results of validations that ran here or in a client. Holds counts only, never payloads. */
  async recordValidations(
    items: ReadonlyArray<{
      schemaId: string;
      version: number;
      outcome: ValidationOutcome;
      count: number;
      at?: string;
    }>,
  ): Promise<void> {
    this.require('usage:report');
    await this.transaction(async (session) => {
      const known = new Set(
        (await session.schemas.list({ where: { id: [...new Set(items.map((i) => i.schemaId))] } })).map(
          (s) => s.id,
        ),
      );
      await session.recordValidation(
        items
          .filter((item) => known.has(item.schemaId) && item.count > 0)
          .map(({ at, ...item }) => ({ ...item, bucket: at ?? this.now() })),
      );
    });
  }

  /** Hourly counts for the last 7 days unless `since` is given. For charts, prefer the sums per day. */
  async validationHistory(query: Partial<ValidationFilter> = {}): Promise<ValidationBucket[]> {
    this.require('read');
    const rows = await this.transaction((session) =>
      session.validationHistory({ ...this.#lastWeek(query), limit: MAX_HISTORY_ROWS + 1 }),
    );
    assertHistorySize(rows.length, 'one schema');
    return rows;
  }
  /** Validations per UTC day and outcome. */
  async validationByDay(query: Partial<ValidationFilter> = {}): Promise<ValidationByDay[]> {
    this.require('read');
    return this.transaction((session) => session.validationByDay(this.#lastWeek(query)));
  }
  #lastWeek({ since, schemaId }: Partial<ValidationFilter>): ValidationFilter {
    return {
      since: since ?? new Date(this.engines.now().getTime() - 7 * DAY).toISOString(),
      ...(schemaId ? { schemaId } : {}),
    };
  }
}

/** Creates a key inside a running transaction. */
export async function issueKey(
  session: StoreSession,
  input: { name: string; role: Role; userId?: string; expiresAt?: string; createdBy: string; now: string },
  afterwards: (key: ApiKeyRecord) => Promise<void> = async () => {},
): Promise<{ key: ApiKeyRecord; secret: string }> {
  if (!ROLES.includes(input.role))
    throw new EventSchemaError('INVALID_INPUT', `Unknown role "${input.role}"`);
  const { secret, prefix } = createSecret();
  const key = await session.insertApiKey(
    {
      id: createId('key'),
      name: input.name,
      prefix,
      role: input.role,
      userId: input.userId ?? null,
      createdBy: input.createdBy,
      createdAt: input.now,
      expiresAt: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
      lastUsedAt: null,
      revokedAt: null,
    },
    hashSecret(secret),
  );
  await afterwards(key);
  return { key, secret };
}
