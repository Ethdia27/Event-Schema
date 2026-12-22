import { CompatibilityEngine } from '@eventschema/compatibility';
import {
  type Actor,
  assertSlug,
  createId,
  DEFAULT_SETTINGS,
  EventSchemaError,
  type Organisation,
  type OrganisationSettings,
  type RegExpFactory,
  ROLES,
  type Role,
} from '@eventschema/core';
import { GovernanceEngine } from '@eventschema/governance';
import { ImpactAnalyzer } from '@eventschema/impact-analysis';
import { createFormatRegistry, type FormatRegistry } from '@eventschema/schema-engine';
import type { Engines, RequestContext } from './context.js';
import { issueKey, OrganisationUseCases } from './organisation.js';
import { SchemaUseCases } from './schemas.js';
import { hashSecret } from './secrets.js';
import { ServiceUseCases } from './services.js';
import type { RegistryStore } from './store.js';

export interface RegistryOptions {
  store: RegistryStore;
  formats?: FormatRegistry;
  compatibility?: CompatibilityEngine;
  governance?: GovernanceEngine;
  impact?: ImpactAnalyzer;
  /**
   * Pattern engine for expressions that users write in schemas and policies. A server shared by several
   * parties should pass an engine that runs in linear time, such as RE2.
   */
  regExp?: RegExpFactory;
  now?: () => Date;
}

/** The registry as seen by one caller in one organisation. */
export interface ScopedRegistry {
  readonly context: RequestContext;
  readonly schemas: SchemaUseCases;
  readonly services: ServiceUseCases;
  readonly organisation: OrganisationUseCases;
}

/** Combines the engines with a store. Runs inside a server, a CLI or a test alike. */
export class Registry {
  readonly engines: Engines;
  readonly #touched = new Map<string, number>();

  constructor(options: RegistryOptions) {
    const { regExp } = options;
    const now = options.now ?? (() => new Date());
    const compatibility = options.compatibility ?? new CompatibilityEngine();
    this.engines = {
      store: options.store,
      formats: options.formats ?? createFormatRegistry(),
      compatibility,
      governance: options.governance ?? new GovernanceEngine({ now, ...(regExp ? { regExp } : {}) }),
      impact: options.impact ?? new ImpactAnalyzer(compatibility),
      ...(regExp ? { regExp } : {}),
      now,
    };
  }

  /** Every operation of the returned object is limited to the organisation and the role in the context. */
  for(context: RequestContext): ScopedRegistry {
    return {
      context,
      schemas: new SchemaUseCases(this.engines, context),
      services: new ServiceUseCases(this.engines, context),
      organisation: new OrganisationUseCases(this.engines, context),
    };
  }

  async createOrganisation(input: {
    slug: string;
    name?: string;
    settings?: Partial<OrganisationSettings>;
  }): Promise<Organisation> {
    assertSlug(input.slug, 'Organisation');
    const now = this.engines.now().toISOString();
    const organisation = await this.engines.store.system.createOrganisation({
      id: createId('org'),
      slug: input.slug,
      name: input.name ?? input.slug,
      settings: { ...DEFAULT_SETTINGS, ...input.settings },
      createdAt: now,
    });
    await this.engines.store.transaction(organisation.id, async (session) => {
      const project = await session.projects.insert({
        id: createId('prj'),
        slug: 'default',
        name: 'Default',
        description: '',
        createdAt: now,
      });
      await session.namespaces.insert({
        id: createId('ns'),
        projectId: project.id,
        name: 'default',
        description: '',
        owner: null,
        compatibilityPolicy: null,
        createdAt: now,
      });
      for (const kind of ['development', 'staging', 'production'] as const) {
        await session.environments.insert({ id: createId('env'), name: kind, kind, createdAt: now });
      }
    });
    return organisation;
  }

  /** Issues the first key of an organisation. Meant for set-up scripts, not for request handlers. */
  async bootstrapKey(organisationId: string, name = 'bootstrap', role: Role = 'admin'): Promise<string> {
    const now = this.engines.now().toISOString();
    const { secret } = await this.engines.store.transaction(organisationId, (session) =>
      issueKey(session, { name, role, createdBy: 'system', now }),
    );
    return secret;
  }

  /** Turns an API key into a context, or throws `UNAUTHENTICATED` without saying what was wrong. */
  async authenticate(secret: string, requestId?: string): Promise<RequestContext> {
    const { store, now } = this.engines;
    const found = await store.system.findApiKey(hashSecret(secret));
    const time = now().getTime();
    if (!found || found.key.revokedAt || (found.key.expiresAt && Date.parse(found.key.expiresAt) <= time)) {
      throw new EventSchemaError('UNAUTHENTICATED', 'The API key is not valid');
    }
    const { organisationId, key } = found;
    let { role } = key;
    if (key.userId) {
      const { userId } = key;
      const membership = await store.transaction(organisationId, (s) => s.memberships.find({ userId }));
      if (!membership) throw new EventSchemaError('UNAUTHENTICATED', 'The API key is not valid');
      // A personal key never grants more than its owner may do.
      role = ROLES[Math.min(ROLES.indexOf(role), ROLES.indexOf(membership.role))]!;
    }
    if (time - (this.#touched.get(key.id) ?? 0) > 60_000) {
      this.#touched.set(key.id, time);
      await store.system.touchApiKey(organisationId, key.id, new Date(time).toISOString());
    }
    const actor: Actor = { type: 'api_key', id: key.id, name: key.name };
    return { organisationId, actor, role, ...(requestId ? { requestId } : {}) };
  }
}
