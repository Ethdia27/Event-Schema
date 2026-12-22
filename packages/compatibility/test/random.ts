import type { Verdict } from '@eventschema/compatibility';

/** Schema pairs per suite. Raise it for a longer search: `DIFFERENTIAL_PAIRS=20000 pnpm test`. */
export const PAIRS = Number(process.env.DIFFERENTIAL_PAIRS ?? 1500);
export const claimsReadable = (verdict: Verdict): boolean =>
  verdict === 'compatible' || verdict === 'warning';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Schema = { [key: string]: Json };

/** Small seeded generator, so that every failure can be reproduced from its seed. */
export class Random {
  #state: number;

  constructor(seed: number) {
    this.#state = (seed * 0x9e3779b1) >>> 0;
  }

  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }

  sample<T>(items: readonly T[], probability = 0.5): T[] {
    return items.filter(() => this.chance(probability));
  }
}
