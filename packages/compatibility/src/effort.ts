import { EventSchemaError } from '@eventschema/core';
import { MAX_PAIRS } from './renames.js';

/**
 * Bounds the work of one comparison. A schema that uses large definitions in many places can describe
 * far more fields than its source suggests, and a shared server must not get stuck on one.
 */
export class Effort {
  #left: number;
  /** Pairs of fields that may still be examined for a likely rename. That only improves explanations. */
  #guesses = 100_000;

  constructor(limit: number) {
    this.#left = limit;
  }

  allowsGuess(pairs: number): boolean {
    // Objects with too many candidates are skipped anyway, and should not use up the allowance.
    if (pairs > MAX_PAIRS) return false;
    this.#guesses -= pairs;
    return this.#guesses >= 0;
  }

  spend(steps: number): void {
    this.#left -= steps;
    if (this.#left >= 0) return;
    throw new EventSchemaError('INVALID_INPUT', 'These versions are too large to be compared', {
      hint: 'Split the event into smaller ones, or give the variants of large unions a common tag field.',
    });
  }
}
