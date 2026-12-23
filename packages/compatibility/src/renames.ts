import { compareStrings, type Field } from '@eventschema/core';
import type { FieldMatch } from './types.js';

const THRESHOLD = 0.5;
/** Beyond this many pairs of a removed and an added field, guesses are neither useful nor cheap. */
export const MAX_PAIRS = 2500;

/**
 * Recognises likely renames among fields that were removed and added in one step: same structure, same
 * requirement and similar names. The result only improves the explanation. The verdict is still that of
 * a removal plus an addition, or worse.
 */
export function inferRenames(removed: Field[], added: Field[], hash: (field: Field) => string): FieldMatch[] {
  if (removed.length === 0 || added.length === 0 || removed.length * added.length > MAX_PAIRS) return [];
  const candidates: Array<{ before: Field; after: Field; score: number }> = [];
  for (const before of removed) {
    for (const after of added) {
      if (before.required !== after.required) continue;
      const score = similarity(before.name, after.name);
      if (score >= THRESHOLD && hash(before) === hash(after)) candidates.push({ before, after, score });
    }
  }
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      compareStrings(a.before.name, b.before.name) ||
      compareStrings(a.after.name, b.after.name),
  );
  const used = new Set<Field>();
  const matches: FieldMatch[] = [];
  for (const { before, after } of candidates) {
    if (used.has(before) || used.has(after)) continue;
    used.add(before).add(after);
    matches.push({ before, after, by: 'similarity' });
  }
  return matches;
}

function tokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Dice coefficient over words, or over character pairs, whichever is higher. */
export function similarity(a: string, b: string): number {
  const [wordsA, wordsB] = [tokens(a), tokens(b)];
  const [flatA, flatB] = [wordsA.join(''), wordsB.join('')];
  if (flatA === flatB) return 1;
  return Math.max(dice(wordsA, wordsB), dice(pairs(flatA), pairs(flatB)));
}

function pairs(text: string): string[] {
  return Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => text.slice(i, i + 2));
}

function dice(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const remaining = [...b];
  let shared = 0;
  for (const item of a) {
    const index = remaining.indexOf(item);
    if (index === -1) continue;
    remaining.splice(index, 1);
    shared++;
  }
  return (2 * shared) / (a.length + b.length);
}
