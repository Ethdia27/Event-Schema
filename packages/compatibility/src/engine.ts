import {
  type CompatibilityPolicy,
  compareStrings,
  contentHash,
  EventSchemaError,
  type UniversalSchema,
} from '@eventschema/core';
import { adviseGenerally } from './advice.js';
import type { Atom } from './collector.js';
import { avroDialect } from './dialects/avro.js';
import { jsonSchemaDialect } from './dialects/json-schema.js';
import { protobufDialect } from './dialects/protobuf.js';
import { SchemaDiffer } from './differ.js';
import { Effort } from './effort.js';
import {
  type Change,
  type Comparison,
  type CompatibilityDialect,
  type CompatibilityOptions,
  type CompatibilityReport,
  DEFAULT_OPTIONS,
  type Direction,
  type ReportStatus,
  type VersionCheck,
  type VersionedSchema,
  type Violation,
} from './types.js';
import { broken, isProven, severityOf, unknown, worst, worstOf } from './verdicts.js';

export const BEHAVIOUR_CAVEAT =
  'This result covers the structure of the data only. A compatible schema can still change the meaning of a field, its units, or when the event is emitted. Confirm behaviour with the teams that consume the event.';

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];

export function directionsOf(policy: CompatibilityPolicy): Direction[] {
  if (policy === 'NONE') return [];
  if (policy.startsWith('FULL')) return ['backward', 'forward'];
  return [policy.startsWith('BACKWARD') ? 'backward' : 'forward'];
}

export const isTransitive = (policy: CompatibilityPolicy): boolean => policy.endsWith('_TRANSITIVE');

/** Compares schema versions and evaluates compatibility policies. Holds no state between calls. */
export class CompatibilityEngine {
  readonly #dialects = new Map<string, CompatibilityDialect>();
  readonly options: CompatibilityOptions;

  constructor(options: Partial<CompatibilityOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    for (const dialect of [jsonSchemaDialect, avroDialect, protobufDialect]) this.registerDialect(dialect);
  }

  /** Adds the rules of another schema language, or replaces built-in ones. */
  registerDialect(dialect: CompatibilityDialect): this {
    this.#dialects.set(dialect.id, dialect);
    return this;
  }

  /** Lists the differences between two versions and how each affects both directions. */
  compare(before: UniversalSchema, after: UniversalSchema): Comparison {
    return this.#compare(before, after, new Effort(this.options.maxSteps));
  }

  #compare(before: UniversalSchema, after: UniversalSchema, effort: Effort): Comparison {
    if (before.format !== after.format || before.dialect !== after.dialect) {
      const ruling = broken(
        'format-changed',
        'The two versions use different schema formats, so neither can read the other.',
      );
      return finish([
        {
          category: 'format_changed',
          summary: `Format changed from ${before.format} to ${after.format}`,
          before: before.format,
          after: after.format,
          backward: ruling,
          forward: ruling,
          origin: 0,
          paths: [''],
          omitted: 0,
        },
      ]);
    }
    const dialect = this.#dialect(before.dialect);
    const differ = new SchemaDiffer(before, after, dialect, this.options, effort);
    try {
      const atoms = differ.compare(before.root, after.root);
      return finish([...atoms, ...this.#compareParts(before, after, effort)], dialect);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new EventSchemaError('INVALID_INPUT', 'These versions are nested too deeply to be compared');
    }
  }

  /**
   * Evaluates a candidate against existing versions, given oldest first. Transitive policies check all
   * of them; the others check only the most recent.
   */
  check(input: {
    policy: CompatibilityPolicy;
    candidate: UniversalSchema;
    history: readonly VersionedSchema[];
  }): CompatibilityReport {
    const { policy, candidate } = input;
    const history = [...input.history].sort((a, b) => a.version - b.version);
    const directions = directionsOf(policy);
    const scope = isTransitive(policy) ? history : history.slice(-1);

    const effort = new Effort(this.options.maxSteps);
    const checks: VersionCheck[] = [];
    const violations: Violation[] = [];
    for (const { version, schema } of scope.toReversed()) {
      const { changes, backward, forward } = this.#compare(schema, candidate, effort);
      const verdicts = { backward, forward };
      for (const change of changes) {
        for (const direction of directions) {
          const ruling = change[direction];
          if (isProven(ruling.verdict)) continue;
          const { id: changeId, category, path } = change;
          violations.push({ against: version, direction, changeId, category, path, ...ruling });
        }
      }
      const satisfiesPolicy = directions.every((d) => isProven(verdicts[d]));
      checks.push({ against: version, backward, forward, satisfiesPolicy, changes });
    }
    const overall = worst(...checks.flatMap((c) => directions.map((d) => c[d])));
    const status: ReportStatus =
      directions.length === 0
        ? 'not_enforced'
        : overall === 'incompatible'
          ? 'incompatible'
          : overall === 'unknown'
            ? 'review_required'
            : overall === 'warning'
              ? 'compatible_with_warnings'
              : 'compatible';
    return {
      policy,
      status,
      compatible: status !== 'incompatible' && status !== 'review_required',
      changes: checks[0]?.changes ?? [],
      checks,
      violations,
      summary: summarise(policy, status, checks, violations),
      caveat: BEHAVIOUR_CAVEAT,
    };
  }

  #dialect(id: string): CompatibilityDialect {
    const dialect = this.#dialects.get(id);
    if (!dialect) {
      throw new EventSchemaError('UNSUPPORTED_FORMAT', `No compatibility rules are registered for "${id}"`);
    }
    return dialect;
  }

  /** Compares the parts that accompany a payload, such as headers, and its media type. */
  #compareParts(before: UniversalSchema, after: UniversalSchema, effort: Effort): Atom[] {
    const atoms: Atom[] = [];
    let origin = -1;
    const add = (atom: Omit<Atom, 'origin' | 'omitted'>): void => {
      atoms.push({ ...atom, origin: origin--, omitted: 0 });
    };
    if (before.contentType !== after.contentType) {
      const ruling = unknown(
        'content-type-changed',
        'The declared media type differs. Whether both sides can decode it depends on their configuration.',
      );
      add({
        category: 'structure_changed',
        summary: `Content type changed from ${before.contentType ?? 'unspecified'} to ${after.contentType ?? 'unspecified'}`,
        before: before.contentType ?? null,
        after: after.contentType ?? null,
        backward: ruling,
        forward: ruling,
        paths: ['@contentType'],
      });
    }
    const names = [...new Set([...Object.keys(before.parts ?? {}), ...Object.keys(after.parts ?? {})])].sort(
      compareStrings,
    );
    for (const name of names) {
      const [old, next] = [before.parts?.[name], after.parts?.[name]];
      if (old && next && old.dialect === next.dialect) {
        const differ = new SchemaDiffer(before, after, this.#dialect(old.dialect), this.options, effort);
        for (const atom of differ.compare(old.root, next.root)) {
          atoms.push({
            ...atom,
            origin: origin--,
            paths: atom.paths.map((p) => (p ? `@${name}.${p}` : `@${name}`)),
          });
        }
        continue;
      }
      // A schema for a part that had none before tightens it; dropping one loosens it.
      const tightened = unknown(
        'part-added',
        `Only the reader describes the ${name}, so the writer may not meet its rules.`,
      );
      const loosened = {
        verdict: 'compatible' as const,
        rule: 'part-absent',
        reason: `The reader does not check the ${name}.`,
      };
      add({
        category: 'structure_changed',
        summary: `${next ? (old ? 'Changed' : 'Added') : 'Removed'} the schema for the message ${name}`,
        backward: next ? tightened : loosened,
        forward: old ? tightened : loosened,
        paths: [`@${name}`],
      });
    }
    return atoms;
  }
}

function finish(atoms: Atom[], dialect?: CompatibilityDialect): Comparison {
  const changes = atoms.map((atom): Change => {
    const { origin: _origin, paths, omitted, confidence = 'certain', ...draft } = atom;
    const affected = [...paths].sort(compareStrings);
    const path = affected[0] ?? '';
    return {
      id: contentHash([draft.category, affected, draft.summary]).slice(0, 12),
      ...draft,
      severity: severityOf(draft.category, draft.backward.verdict, draft.forward.verdict),
      path,
      affectedFields: affected,
      affectedFieldsOmitted: omitted,
      explanation: `New consumers reading existing data: ${draft.backward.reason} Existing consumers reading new data: ${draft.forward.reason}`,
      recommendation: dialect?.recommend?.({ ...draft, path }) ?? adviseGenerally(draft),
      confidence,
    };
  });
  changes.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      compareStrings(a.path, b.path) ||
      compareStrings(a.category, b.category) ||
      compareStrings(a.summary, b.summary),
  );
  return {
    changes,
    backward: worstOf(changes.map((c) => c.backward.verdict)),
    forward: worstOf(changes.map((c) => c.forward.verdict)),
  };
}

function summarise(
  policy: CompatibilityPolicy,
  status: ReportStatus,
  checks: VersionCheck[],
  violations: Violation[],
): string {
  if (checks.length === 0 && status !== 'not_enforced') return 'There is no earlier version to compare with.';
  const versions = checks.map((c) => `version ${c.against}`).join(', ');
  const changes = checks[0]?.changes.length ?? 0;
  const counted = `${changes} ${changes === 1 ? 'change' : 'changes'}`;
  switch (status) {
    case 'not_enforced':
      return `Compatibility is not enforced (policy NONE). ${counted} found.`;
    case 'compatible':
      return `Structurally compatible with ${versions} under ${policy}. ${counted} found.`;
    case 'compatible_with_warnings':
      return `Readable under ${policy} compared with ${versions}, but values may be lost or misread. ${counted} found.`;
    case 'review_required':
      return `Compatibility with ${versions} under ${policy} cannot be proven. ${new Set(violations.map((v) => v.changeId)).size} of ${counted} need review.`;
    case 'incompatible': {
      const breaking = new Set(violations.filter((v) => v.verdict === 'incompatible').map((v) => v.changeId))
        .size;
      const against = [...new Set(violations.map((v) => v.against))].map((v) => `version ${v}`).join(', ');
      return `Not compatible with ${against} under ${policy}: ${breaking} breaking ${breaking === 1 ? 'change' : 'changes'}.`;
    }
  }
}
