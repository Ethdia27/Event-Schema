import type { Effort } from './effort.js';
import type { ChangeDraft } from './types.js';

/** A change with paths relative to the node it was found in. */
export interface Atom extends ChangeDraft {
  origin: number;
  paths: string[];
  omitted: number;
}

const MAX_PATHS = 50;

/** Combines occurrences of one underlying change that was reached along several paths. */
export class Collector {
  readonly #byOrigin = new Map<number, { atom: Atom; paths: Set<string>; omitted: number }>();
  readonly #uses = new Map<readonly Atom[], number>();
  readonly #effort: Effort;

  constructor(effort: Effort) {
    this.#effort = effort;
  }

  /** Adds changes found in a child, under the child's path if it has one. */
  add(atoms: readonly Atom[], segment?: string): void {
    if (atoms.length === 0) return;
    // Every use of a shared definition yields the same list. Once paths are left out, counting is enough.
    const uses = (this.#uses.get(atoms) ?? 0) + 1;
    this.#uses.set(atoms, uses);
    if (uses > MAX_PATHS) return;
    this.#effort.spend(atoms.length);
    for (const atom of atoms) {
      let entry = this.#byOrigin.get(atom.origin);
      if (!entry) {
        entry = { atom, paths: new Set(), omitted: 0 };
        this.#byOrigin.set(atom.origin, entry);
      }
      entry.omitted += atom.omitted;
      for (const path of atom.paths) {
        const full = segment === undefined ? path : join(segment, path);
        if (entry.paths.size < MAX_PATHS) entry.paths.add(full);
        else if (!entry.paths.has(full)) entry.omitted++;
      }
    }
  }

  get isEmpty(): boolean {
    return this.#byOrigin.size === 0;
  }

  result(): Atom[] {
    for (const [atoms, uses] of this.#uses) {
      if (uses <= MAX_PATHS) continue;
      for (const atom of atoms)
        this.#byOrigin.get(atom.origin)!.omitted += (uses - MAX_PATHS) * (atom.paths.length + atom.omitted);
    }
    return [...this.#byOrigin.values()].map(({ atom, paths, omitted }) => ({
      ...atom,
      paths: [...paths],
      omitted,
    }));
  }
}

const join = (segment: string, path: string): string =>
  path === '' || /^[[{<]/.test(path) ? `${segment}${path}` : `${segment}.${path}`;
