import type { Registry, ScopedRegistry } from '@eventschema/registry';
import { CachingResolver, EventValidator, LruCache } from '@eventschema/validation';
import type { FastifyBaseLogger } from 'fastify';

/** How long a changed `latest` version or a new deprecation may go unnoticed by validation. */
const RESOLVE_TTL_MS = 5_000;

/** Holds one validator per organisation, so that compiled schemas are reused between requests. */
export class ValidationService {
  readonly #registry: Registry;
  readonly #validators = new LruCache<string, EventValidator>(200);
  readonly #active = new Map<string, EventValidator>();
  readonly #log: FastifyBaseLogger;

  constructor(registry: Registry, log: FastifyBaseLogger) {
    this.#registry = registry;
    this.#log = log;
  }

  for(scope: ScopedRegistry): EventValidator {
    const { organisationId } = scope.context;
    let validator = this.#validators.get(organisationId);
    if (!validator) {
      const { formats, compatibility, regExp } = this.#registry.engines;
      validator = new EventValidator({
        resolver: new CachingResolver(this.#system(organisationId).schemas.resolver(), {
          ttlMs: RESOLVE_TTL_MS,
          staleMs: 60_000,
        }),
        formats,
        compatibility,
        ...(regExp ? { regExp } : {}),
      });
      this.#validators.set(organisationId, validator);
    }
    this.#active.set(organisationId, validator);
    return validator;
  }

  #system(organisationId: string): ScopedRegistry {
    return this.#registry.for({
      organisationId,
      role: 'reporter',
      actor: { type: 'system', id: 'validation', name: 'validation' },
    });
  }

  /** Stores the counts gathered since the last call. */
  async flush(): Promise<void> {
    const active = [...this.#active];
    this.#active.clear();
    for (const [organisationId, validator] of active) {
      const { schemas } = validator.statistics.drain();
      const items = schemas.flatMap(({ schemaId, version, outcomes }) =>
        Object.entries(outcomes).map(([outcome, count]) => ({
          schemaId,
          version,
          outcome: outcome as keyof typeof outcomes,
          count,
        })),
      );
      if (items.length === 0) continue;
      try {
        await this.#system(organisationId).organisation.recordValidations(items);
      } catch (error) {
        this.#log.warn({ err: error, organisationId }, 'validation statistics could not be stored');
      }
    }
  }
}
