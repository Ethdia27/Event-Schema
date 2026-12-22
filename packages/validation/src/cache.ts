import type { ResolvedSchema, SchemaRef, SchemaResolver } from './types.js';

/** Map with a size limit that drops the least recently used entry. */
export class LruCache<K, V> {
  readonly #entries = new Map<K, V>();
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = Math.max(1, limit);
  }

  get(key: K): V | undefined {
    const value = this.#entries.get(key);
    if (value !== undefined) {
      this.#entries.delete(key);
      this.#entries.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);
    if (this.#entries.size > this.#limit) this.#entries.delete(this.#entries.keys().next().value as K);
  }

  clear(): void {
    this.#entries.clear();
  }
}

export interface CachingOptions {
  /** How long a result may be reused before it is refreshed. */
  ttlMs?: number;
  /** How long an expired result may still be used while the registry is unreachable. */
  staleMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Keeps resolved schemas in memory. Concurrent requests for one reference share a single lookup, and an
 * unreachable registry does not stop a service that has already seen the schema.
 */
export class CachingResolver implements SchemaResolver {
  readonly #inner: SchemaResolver;
  readonly #cache: LruCache<string, { value: ResolvedSchema | null; at: number }>;
  readonly #pending = new Map<string, Promise<ResolvedSchema | null>>();
  readonly #ttl: number;
  readonly #stale: number;
  readonly #now: () => number;

  constructor(inner: SchemaResolver, options: CachingOptions = {}) {
    this.#inner = inner;
    this.#cache = new LruCache(options.maxEntries ?? 1000);
    this.#ttl = options.ttlMs ?? 60_000;
    this.#stale = options.staleMs ?? 86_400_000;
    this.#now = options.now ?? Date.now;
  }

  async resolve(ref: SchemaRef): Promise<ResolvedSchema | null> {
    const key = `${ref.id ?? ''}|${ref.event ?? ''}|${ref.version ?? 'latest'}`;
    const cached = this.#cache.get(key);
    const age = cached ? this.#now() - cached.at : Number.POSITIVE_INFINITY;
    if (cached && age <= this.#ttl) return cached.value;
    try {
      let pending = this.#pending.get(key);
      if (!pending) {
        pending = this.#inner.resolve(ref).finally(() => this.#pending.delete(key));
        this.#pending.set(key, pending);
      }
      const value = await pending;
      this.#cache.set(key, { value, at: this.#now() });
      return value;
    } catch (error) {
      if (cached?.value && age <= this.#ttl + this.#stale) return cached.value;
      throw error;
    }
  }

  clear(): void {
    this.#cache.clear();
  }
}
