import type { ValidationOutcome } from '@eventschema/core';
import type { ValidationResult } from './types.js';

const LIMITS_MS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 1000];
const MAX_TRACKED_FIELDS = 1000;

export interface SchemaStatistics {
  schemaId: string;
  event: string;
  version: number;
  outcomes: Partial<Record<ValidationOutcome, number>>;
}

export interface StatisticsSnapshot {
  total: number;
  outcomes: Partial<Record<ValidationOutcome, number>>;
  schemas: SchemaStatistics[];
  /** Fields that failed most often, with the reason. */
  topFailures: Array<{ event: string; path: string; code: string; count: number }>;
  latencyMs: { p50: number; p95: number; p99: number; max: number };
}

/** Counts results in constant memory. Never stores payloads or field values. */
export class ValidationStatistics {
  #total = 0;
  #max = 0;
  #outcomes = new Map<ValidationOutcome, number>();
  #schemas = new Map<string, SchemaStatistics>();
  #failures = new Map<string, { event: string; path: string; code: string; count: number }>();
  #histogram = new Array<number>(LIMITS_MS.length + 1).fill(0);

  record(result: ValidationResult): void {
    this.#total++;
    this.#max = Math.max(this.#max, result.durationMs);
    this.#outcomes.set(result.outcome, (this.#outcomes.get(result.outcome) ?? 0) + 1);
    const slot = LIMITS_MS.findIndex((limit) => result.durationMs <= limit);
    this.#histogram[slot === -1 ? LIMITS_MS.length : slot]!++;
    if (!result.schema) return;
    const { id, event, version } = result.schema;
    const key = `${id}@${version}`;
    let schema = this.#schemas.get(key);
    if (!schema) {
      schema = { schemaId: id, event, version, outcomes: {} };
      this.#schemas.set(key, schema);
    }
    schema.outcomes[result.outcome] = (schema.outcomes[result.outcome] ?? 0) + 1;
    for (const { path: raw, code } of result.errors) {
      const path = raw.replace(/\[\d+\]/g, '[]');
      const failureKey = `${event}|${path}|${code}`;
      const failure = this.#failures.get(failureKey);
      if (failure) failure.count++;
      else if (this.#failures.size < MAX_TRACKED_FIELDS)
        this.#failures.set(failureKey, { event, path, code, count: 1 });
    }
  }

  snapshot(): StatisticsSnapshot {
    return {
      total: this.#total,
      outcomes: Object.fromEntries(this.#outcomes),
      schemas: structuredClone([...this.#schemas.values()]),
      topFailures: [...this.#failures.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 20)
        .map((f) => ({ ...f })),
      latencyMs: {
        p50: this.#quantile(0.5),
        p95: this.#quantile(0.95),
        p99: this.#quantile(0.99),
        max: this.#max,
      },
    };
  }

  /** Returns the current numbers and starts again from zero, for periodic reporting. */
  drain(): StatisticsSnapshot {
    const snapshot = this.snapshot();
    this.#total = 0;
    this.#max = 0;
    this.#outcomes.clear();
    this.#schemas.clear();
    this.#failures.clear();
    this.#histogram.fill(0);
    return snapshot;
  }

  /** Upper limit of the histogram bucket that contains the quantile. */
  #quantile(q: number): number {
    if (this.#total === 0) return 0;
    let seen = 0;
    for (const [i, count] of this.#histogram.entries()) {
      seen += count;
      if (seen >= q * this.#total) return Math.min(LIMITS_MS[i] ?? this.#max, this.#max);
    }
    return this.#max;
  }
}
