import {
  type Constraints,
  canonicalize,
  compareStrings,
  contentHash,
  deepEqual,
  describeType,
  type EnumNode,
  type Field,
  type JsonValue,
  type ObjectNode,
  resolveNode,
  type SchemaNode,
  type UnionNode,
  type UniversalSchema,
  variantLabel,
} from '@eventschema/core';
import { inferRenames } from './renames.js';
import type {
  ChangeDraft,
  CompatibilityDialect,
  CompatibilityOptions,
  ConcreteNode,
  Contexts,
  EnumMember,
  FieldMatch,
  ReadContext,
  Ruling,
  Verdict,
} from './types.js';
import { broken, isProven, ok, unknown, worst } from './verdicts.js';

/** A change with paths relative to the node it was found in. */
export interface Atom extends ChangeDraft {
  origin: number;
  paths: string[];
  omitted: number;
}

const MAX_PATHS = 50;
const ANNOTATIONS = new Set(['description', 'title', 'deprecated']);

/**
 * Compares two versions of a schema. Results for each pair of nodes are cached, so shared definitions
 * are compared once however often they are used, and recursive ones terminate.
 */
export class SchemaDiffer {
  readonly #before: UniversalSchema;
  readonly #after: UniversalSchema;
  readonly #dialect: CompatibilityDialect;
  readonly #options: CompatibilityOptions;
  readonly #contexts: Contexts;
  readonly #cache = new Map<SchemaNode, Map<SchemaNode, Atom[]>>();
  readonly #active = new Map<SchemaNode, Set<SchemaNode>>();
  readonly #hashes = new Map<SchemaNode, string>();
  #mirror: SchemaDiffer | undefined;
  #nextOrigin = 0;

  constructor(
    before: UniversalSchema,
    after: UniversalSchema,
    dialect: CompatibilityDialect,
    options: CompatibilityOptions,
    mirror?: SchemaDiffer,
  ) {
    this.#before = before;
    this.#after = after;
    this.#dialect = dialect;
    this.#options = options;
    this.#mirror = mirror;
    const inBefore = (node: SchemaNode): ConcreteNode => resolveNode(before, node);
    const inAfter = (node: SchemaNode): ConcreteNode => resolveNode(after, node);
    this.#contexts = {
      backward: {
        options,
        direction: 'backward',
        resolveReader: inAfter,
        resolveWriter: inBefore,
        canRead: (reader, writer) => this.#readable(writer, reader),
      },
      forward: {
        options,
        direction: 'forward',
        resolveReader: inBefore,
        resolveWriter: inAfter,
        canRead: (reader, writer) => this.#mirrored().#readable(writer, reader),
      },
    };
  }

  compare(before: SchemaNode, after: SchemaNode): Atom[] {
    return this.#compare(before, after);
  }

  #mirrored(): SchemaDiffer {
    this.#mirror ??= new SchemaDiffer(this.#after, this.#before, this.#dialect, this.#options, this);
    return this.#mirror;
  }

  /** Worst backward verdict when `after` reads what `before` writes. */
  #readable(before: SchemaNode, after: SchemaNode): Verdict {
    return worst(...this.#compare(before, after).map((atom) => atom.backward.verdict));
  }

  #rule(judge: (context: ReadContext, side: 'backward' | 'forward') => Ruling): {
    backward: Ruling;
    forward: Ruling;
  } {
    return {
      backward: judge(this.#contexts.backward, 'backward'),
      forward: judge(this.#contexts.forward, 'forward'),
    };
  }

  #atom(draft: ChangeDraft, path = ''): Atom {
    return { ...draft, origin: this.#nextOrigin++, paths: [path], omitted: 0 };
  }

  #compare(before: SchemaNode, after: SchemaNode): Atom[] {
    const known = this.#cache.get(before)?.get(after);
    if (known) return known;
    const active = this.#active.get(before) ?? new Set();
    // A pair already being compared further up is assumed equal. Any difference is reported there.
    if (active.has(after)) return [];
    active.add(after);
    this.#active.set(before, active);
    const atoms = this.#compareResolved(before, after);
    active.delete(after);
    let row = this.#cache.get(before);
    if (!row) {
      row = new Map();
      this.#cache.set(before, row);
    }
    row.set(after, atoms);
    return atoms;
  }

  #compareResolved(before: SchemaNode, after: SchemaNode): Atom[] {
    const old = resolveNode(this.#before, before);
    const next = resolveNode(this.#after, after);
    if (before.kind === 'ref' || after.kind === 'ref') {
      // Compare targets through the cache so that every use of a definition shares one result.
      const target = this.#compareTargets(old, next, before, after);
      return this.#withReferenceChange(before, after, target);
    }
    return this.#compareConcrete(old, next);
  }

  #compareTargets(old: ConcreteNode, next: ConcreteNode, before: SchemaNode, after: SchemaNode): Atom[] {
    const beforeTarget = before.kind === 'ref' ? this.#before.definitions[before.ref] : before;
    const afterTarget = after.kind === 'ref' ? this.#after.definitions[after.ref] : after;
    const sharedNullability =
      beforeTarget?.nullable === old.nullable && afterTarget?.nullable === next.nullable;
    if (beforeTarget && afterTarget && sharedNullability) return this.#compare(beforeTarget, afterTarget);
    // The reference itself is nullable: compare that here and the shared target separately.
    if (beforeTarget && afterTarget && !beforeTarget.nullable && !afterTarget.nullable) {
      return [...this.#nullability(old, next), ...this.#compare(beforeTarget, afterTarget)];
    }
    return this.#compareConcrete(old, next);
  }

  #withReferenceChange(before: SchemaNode, after: SchemaNode, atoms: Atom[]): Atom[] {
    if (before.kind !== 'ref' || after.kind !== 'ref' || before.ref === after.ref) return atoms;
    if (atoms.some((a) => a.category === 'name_changed')) return atoms;
    const structural =
      atoms.length > 0
        ? 'Its structure differs too; those differences are listed separately.'
        : 'Both definitions have the same structure.';
    const ruling = ok('reference-changed', `The field now refers to another definition. ${structural}`);
    return [
      this.#atom({
        category: 'reference_changed',
        summary: `Reference changed from ${before.ref} to ${after.ref}`,
        before: before.ref,
        after: after.ref,
        backward: ruling,
        forward: ruling,
      }),
      ...atoms,
    ];
  }

  #compareConcrete(before: ConcreteNode, after: ConcreteNode): Atom[] {
    if (before === after) return [];
    const atoms: Atom[] = [];
    const special = (n: ConcreteNode) => n.kind === 'any' || n.kind === 'never' || n.kind === 'null';

    if (special(before) || special(after)) {
      if (before.kind !== after.kind)
        return [this.#typeChange(before, after), ...this.#opaque(before, after)];
      return this.#opaque(before, after);
    }
    atoms.push(...this.#nullability(before, after));
    if (before.kind === 'union' || after.kind === 'union') {
      atoms.push(...this.#compareUnions(before, after));
    } else if (before.kind === 'object' && after.kind === 'object') {
      atoms.push(...this.#compareObjects(before, after), ...this.#constraints(before, after));
    } else if (before.kind === 'array' && after.kind === 'array') {
      atoms.push(...this.#compareArrays(before, after), ...this.#constraints(before, after));
    } else if (before.kind === 'map' && after.kind === 'map') {
      atoms.push(
        ...nest(this.#compare(before.keys, after.keys), '{key}'),
        ...nest(this.#compare(before.values, after.values), '{}'),
      );
    } else if (before.kind === 'enum' && after.kind === 'enum') {
      atoms.push(...this.#compareEnums(before, after), ...this.#constraints(before, after));
    } else {
      const sameType =
        before.kind === after.kind &&
        before.native === after.native &&
        before.logicalType === after.logicalType;
      const change = sameType ? undefined : this.#typeChange(before, after);
      if (change) atoms.push(change);
      const isScalar = (n: ConcreteNode) => !['object', 'array', 'map', 'enum'].includes(n.kind);
      const hopeless =
        change?.backward.verdict === 'incompatible' && change.forward.verdict === 'incompatible';
      if (isScalar(before) && isScalar(after) && !hopeless) atoms.push(...this.#constraints(before, after));
    }
    atoms.push(...this.#opaque(before, after));
    for (const draft of this.#dialect.nodeChanges?.(before, after, this.#contexts) ?? [])
      atoms.push(this.#atom(draft));
    return atoms;
  }

  #typeChange(before: ConcreteNode, after: ConcreteNode): Atom {
    const [from, to] = [describeType(before), describeType(after)];
    return this.#atom({
      category: 'type_changed',
      summary: `Type changed from ${from} to ${to}`,
      before: from,
      after: to,
      ...this.#rule((ctx, side) =>
        side === 'backward' ? this.#dialect.type(after, before, ctx) : this.#dialect.type(before, after, ctx),
      ),
    });
  }

  #nullability(before: ConcreteNode, after: ConcreteNode): Atom[] {
    if (Boolean(before.nullable) === Boolean(after.nullable)) return [];
    return [
      this.#atom({
        category: 'nullability_changed',
        summary: after.nullable ? 'Now accepts null' : 'No longer accepts null',
        before: Boolean(before.nullable),
        after: Boolean(after.nullable),
        ...this.#rule((ctx, side) =>
          side === 'backward'
            ? this.#dialect.nullability(after, before, ctx)
            : this.#dialect.nullability(before, after, ctx),
        ),
      }),
    ];
  }

  // --- objects --------------------------------------------------------------------------------------

  #compareObjects(before: ObjectNode, after: ObjectNode): Atom[] {
    const atoms: Atom[] = [];
    const matches = this.#dialect.matchFields(before, after);
    const oldMatched = new Set(matches.map((m) => m.before));
    const newMatched = new Set(matches.map((m) => m.after));
    const removed = before.fields.filter((f) => !oldMatched.has(f));
    const added = after.fields.filter((f) => !newMatched.has(f));
    const inferred = inferRenames(removed, added, (field) => this.#hash(field.schema));
    const renamed = new Set(inferred.flatMap((m) => [m.before, m.after]));

    for (const match of matches) atoms.push(...this.#compareField(match, before, after));
    for (const match of inferred) {
      atoms.push(this.#inferredRename(match, before, after));
      atoms.push(...nest(this.#compare(match.before.schema, match.after.schema), match.after.name));
    }
    for (const field of removed) {
      if (renamed.has(field)) continue;
      atoms.push(
        this.#atom(
          {
            category: 'field_removed',
            summary: `Removed ${field.required ? 'required' : 'optional'} field "${field.name}"`,
            before: describeType(field.schema),
            ...this.#rule((ctx, side) =>
              side === 'backward'
                ? this.#dialect.writerOnlyField(field, after, before, ctx)
                : this.#dialect.readerOnlyField(field, before, after, ctx),
            ),
          },
          field.name,
        ),
      );
    }
    for (const field of added) {
      if (renamed.has(field)) continue;
      atoms.push(
        this.#atom(
          {
            category: 'field_added',
            summary: `Added ${field.required ? 'required' : 'optional'} field "${field.name}"`,
            after: describeType(field.schema),
            ...this.#rule((ctx, side) =>
              side === 'backward'
                ? this.#dialect.readerOnlyField(field, after, before, ctx)
                : this.#dialect.writerOnlyField(field, before, after, ctx),
            ),
          },
          field.name,
        ),
      );
    }
    if (this.#dialect.contentModel && !this.#sameContentModel(before, after)) {
      const label = (o: ObjectNode) =>
        o.additional === true ? 'any' : o.additional === false ? 'none' : describeType(o.additional);
      atoms.push(
        this.#atom({
          category: 'content_model_changed',
          summary: `Undeclared fields: allowed values changed from ${label(before)} to ${label(after)}`,
          before: label(before),
          after: label(after),
          ...this.#rule((ctx, side) =>
            side === 'backward'
              ? this.#dialect.contentModel!(after, before, ctx)
              : this.#dialect.contentModel!(before, after, ctx),
          ),
        }),
      );
    }
    return merge(atoms);
  }

  #sameContentModel(before: ObjectNode, after: ObjectNode): boolean {
    if (typeof before.additional === 'object' && typeof after.additional === 'object') {
      return this.#compare(before.additional, after.additional).length === 0;
    }
    return before.additional === after.additional;
  }

  #compareField(match: FieldMatch, parentBefore: ObjectNode, parentAfter: ObjectNode): Atom[] {
    const { before, after } = match;
    const name = after.name;
    const atoms: Atom[] = [];
    const add = (draft: ChangeDraft): void => {
      atoms.push(this.#atom(draft, name));
    };
    if (match.by === 'id_conflict') {
      add({
        category: 'field_id_changed',
        summary: `Field "${name}" changed number from ${before.id} to ${after.id}`,
        before: before.id ?? null,
        after: after.id ?? null,
        ...this.#rule((ctx, side) =>
          side === 'backward'
            ? this.#dialect.fieldIdChanged!(after, before, ctx)
            : this.#dialect.fieldIdChanged!(before, after, ctx),
        ),
      });
    } else if (before.name !== after.name) {
      add({
        category: 'field_renamed',
        summary: `Renamed field "${before.name}" to "${after.name}"`,
        before: before.name,
        after: after.name,
        ...this.#rule((ctx, side) =>
          side === 'backward'
            ? this.#dialect.renamedField(after, before, ctx)
            : this.#dialect.renamedField(before, after, ctx),
        ),
      });
    }
    if (before.required !== after.required) {
      add({
        category: 'requirement_changed',
        summary: `Field "${name}" is now ${after.required ? 'required' : 'optional'}`,
        before: before.required ? 'required' : 'optional',
        after: after.required ? 'required' : 'optional',
        ...this.#rule((ctx, side) =>
          side === 'backward'
            ? this.#dialect.requirement(after, before, ctx)
            : this.#dialect.requirement(before, after, ctx),
        ),
      });
    }
    if (!deepEqual(before.default, after.default)) {
      const show = (f: Field): string => (f.default ? canonicalize(f.default.value) : 'none');
      add({
        category: 'default_changed',
        summary: `Default of "${name}" changed from ${show(before)} to ${show(after)}`,
        ...(before.default ? { before: before.default.value } : {}),
        ...(after.default ? { after: after.default.value } : {}),
        ...this.#rule((ctx, side) =>
          side === 'backward'
            ? this.#dialect.defaultValue(after, before, ctx)
            : this.#dialect.defaultValue(before, after, ctx),
        ),
      });
    }
    const parents = { before: parentBefore, after: parentAfter };
    for (const draft of this.#dialect.fieldChanges?.(before, after, parents, this.#contexts) ?? [])
      add(draft);
    if (Boolean(before.deprecated) !== Boolean(after.deprecated)) {
      const ruling = ok(
        'annotation',
        'Deprecation is an annotation and does not change which data is accepted.',
      );
      add({
        category: 'deprecation_changed',
        summary: after.deprecated
          ? `Field "${name}" is now deprecated`
          : `Field "${name}" is no longer deprecated`,
        backward: ruling,
        forward: ruling,
      });
    }
    if ((before.description ?? '') !== (after.description ?? '')) {
      const ruling = ok('annotation', 'Descriptions do not change which data is accepted.');
      add({
        category: 'documentation_changed',
        summary: `Description of "${name}" changed`,
        before: before.description ?? '',
        after: after.description ?? '',
        backward: ruling,
        forward: ruling,
      });
    }
    return [...atoms, ...nest(this.#compare(before.schema, after.schema), name)];
  }

  #inferredRename(match: FieldMatch, before: ObjectNode, after: ObjectNode): Atom {
    const judge = (
      reader: Field,
      writer: Field,
      readerParent: ObjectNode,
      writerParent: ObjectNode,
      ctx: ReadContext,
    ): Ruling => {
      const missing = this.#dialect.readerOnlyField(reader, readerParent, writerParent, ctx);
      const extra = this.#dialect.writerOnlyField(writer, readerParent, writerParent, ctx);
      const decisive = worst(missing.verdict, extra.verdict) === missing.verdict ? missing : extra;
      if (!isProven(decisive.verdict)) return decisive;
      return {
        verdict: 'warning',
        rule: 'rename-loses-data',
        reason: `The reader looks for "${reader.name}" and ignores "${writer.name}", so the value is silently lost.`,
      };
    };
    return this.#atom(
      {
        category: 'field_renamed',
        summary: `Field "${match.before.name}" appears to have been renamed to "${match.after.name}"`,
        before: match.before.name,
        after: match.after.name,
        confidence: 'inferred',
        ...this.#rule((ctx, side) =>
          side === 'backward'
            ? judge(match.after, match.before, after, before, ctx)
            : judge(match.before, match.after, before, after, ctx),
        ),
      },
      match.after.name,
    );
  }

  // --- arrays, enums, constraints -----------------------------------------------------------------------

  #compareArrays(
    before: Extract<ConcreteNode, { kind: 'array' }>,
    after: Extract<ConcreteNode, { kind: 'array' }>,
  ): Atom[] {
    const [old, next] = [before.prefix ?? [], after.prefix ?? []];
    if (old.length !== next.length) {
      const ruling = unknown(
        'tuple-length-changed',
        'The number of positional items changed, which is not analysed further.',
      );
      return [
        this.#atom({
          category: 'structure_changed',
          summary: `Positional items changed from ${old.length} to ${next.length}`,
          before: old.length,
          after: next.length,
          backward: ruling,
          forward: ruling,
        }),
      ];
    }
    const positional = old.flatMap((node, i) => nest(this.#compare(node, next[i]!), `[${i}]`));
    return merge([...positional, ...nest(this.#compare(before.items, after.items), '[]')]);
  }

  #compareEnums(before: EnumNode, after: EnumNode): Atom[] {
    const atoms: Atom[] = [];
    const key = (v: EnumMember) => (this.#dialect.enumsByNumber ? `#${v.number}` : canonicalize(v.value));
    const old = new Map(before.values.map((v) => [key(v), v]));
    const next = new Map(after.values.map((v) => [key(v), v]));
    const oldNames = new Map(before.values.map((v) => [v.value, v]));
    const accepted = ok('enum-value-known', 'The reader still lists every value the writer can send.');
    const renumbered = new Set<unknown>();

    const changed = (from: EnumMember, to: EnumMember): void => {
      atoms.push(
        this.#atom({
          category: 'enum_value_changed',
          summary: `Enum value ${show(from)} changed to ${show(to)}`,
          before: show(from),
          after: show(to),
          ...this.#rule((ctx, side) =>
            side === 'backward'
              ? this.#dialect.enumValueChanged!(to, from, ctx)
              : this.#dialect.enumValueChanged!(from, to, ctx),
          ),
        }),
      );
    };
    if (this.#dialect.enumValueChanged) {
      for (const [k, to] of next) {
        const from = old.get(k);
        if (from && from.value !== to.value) changed(from, to);
        const sameName = oldNames.get(to.value);
        if (!from && sameName && sameName.number !== to.number) {
          changed(sameName, to);
          renumbered.add(to.value);
        }
      }
    }
    for (const [k, value] of next) {
      if (old.has(k) || renumbered.has(value.value)) continue;
      atoms.push(
        this.#atom({
          category: 'enum_value_added',
          summary: `Added enum value ${show(value)}`,
          after: value.value,
          backward: accepted,
          forward: this.#dialect.unknownEnumValue(value, before, this.#contexts.forward),
        }),
      );
    }
    for (const [k, value] of old) {
      if (next.has(k) || renumbered.has(value.value)) continue;
      atoms.push(
        this.#atom({
          category: 'enum_value_removed',
          summary: `Removed enum value ${show(value)}`,
          before: value.value,
          backward: this.#dialect.unknownEnumValue(value, after, this.#contexts.backward),
          forward: accepted,
        }),
      );
    }
    return atoms;
  }

  #constraints(before: ConcreteNode, after: ConcreteNode): Atom[] {
    const old = (before.constraints ?? {}) as Record<string, JsonValue>;
    const next = (after.constraints ?? {}) as Record<string, JsonValue>;
    const keys = [...new Set([...Object.keys(old), ...Object.keys(next)])].sort(compareStrings);
    return keys
      .filter((key) => !deepEqual(old[key], next[key]))
      .map((key) =>
        this.#atom({
          category: 'constraint_changed',
          summary: `Constraint ${key} changed from ${constraintLabel(old[key])} to ${constraintLabel(next[key])}`,
          ...(old[key] === undefined ? {} : { before: old[key] }),
          ...(next[key] === undefined ? {} : { after: next[key] }),
          ...this.#rule((ctx, side) =>
            side === 'backward'
              ? this.#dialect.constraint(key as keyof Constraints, after, before, ctx)
              : this.#dialect.constraint(key as keyof Constraints, before, after, ctx),
          ),
        }),
      );
  }

  #opaque(before: ConcreteNode, after: ConcreteNode): Atom[] {
    const old = before.opaque ?? {};
    const next = after.opaque ?? {};
    const keys = [...new Set([...Object.keys(old), ...Object.keys(next)])].sort(compareStrings);
    const fallback = unknown(
      'uninterpreted-rule',
      'This rule is not interpreted, so its effect must be reviewed by hand.',
    );
    return keys
      .filter((key) => !deepEqual(old[key], next[key]))
      .map((key) => {
        const action = old[key] === undefined ? 'added' : next[key] === undefined ? 'removed' : 'changed';
        return this.#atom({
          category: 'rule_changed',
          summary: `Rule "${key}" was ${action}`,
          ...(old[key] === undefined ? {} : { before: old[key] }),
          ...(next[key] === undefined ? {} : { after: next[key] }),
          ...this.#rule((ctx, side) =>
            side === 'backward'
              ? (this.#dialect.opaque?.(key, after, before, ctx) ?? fallback)
              : (this.#dialect.opaque?.(key, before, after, ctx) ?? fallback),
          ),
        });
      });
  }

  // --- unions -------------------------------------------------------------------------------------------

  #compareUnions(before: ConcreteNode, after: ConcreteNode): Atom[] {
    if (before.kind !== 'union' || after.kind !== 'union') return [this.#unionBoundary(before, after)];
    const pairs = this.#matchVariants(before, after);
    const oldMatched = new Set(pairs.map(([o]) => o));
    const newMatched = new Set(pairs.map(([, n]) => n));
    const atoms: Atom[] = [];

    for (const [o, n] of pairs) {
      const label = variantLabel(this.#after, after.variants[n]!, n);
      atoms.push(...nest(this.#compare(before.variants[o]!, after.variants[n]!), `<${label}>`));
    }
    const offered = ok(
      'union-option-offered',
      'Accepting an additional type does not affect data written before.',
    );
    after.variants.forEach((variant, i) => {
      if (newMatched.has(i)) return;
      const label = variantLabel(this.#after, variant, i);
      atoms.push(
        this.#atom(
          {
            category: 'variant_added',
            summary: `Added union variant ${label}`,
            after: describeType(variant),
            backward: offered,
            forward: this.#readByUnion(before, variant, label, this.#contexts.forward),
          },
          `<${label}>`,
        ),
      );
    });
    before.variants.forEach((variant, i) => {
      if (oldMatched.has(i)) return;
      const label = variantLabel(this.#before, variant, i);
      atoms.push(
        this.#atom(
          {
            category: 'variant_removed',
            summary: `Removed union variant ${label}`,
            before: describeType(variant),
            backward: this.#readByUnion(after, variant, label, this.#contexts.backward),
            forward: offered,
          },
          `<${label}>`,
        ),
      );
    });
    atoms.push(...this.#exclusivity(before, after, atoms.length > 0));
    return merge(atoms);
  }

  /** One side is a union and the other is not: `string` became `string | integer`, or the reverse. */
  #unionBoundary(before: ConcreteNode, after: ConcreteNode): Atom {
    const judge = (
      reader: ConcreteNode,
      writer: ConcreteNode,
      ctx: ReadContext,
      readerSchema: UniversalSchema,
    ): Ruling => {
      if (reader.kind === 'union') {
        const ruling = this.#readByUnion(reader, writer, describeType(writer), ctx);
        if (
          ruling.verdict !== 'incompatible' &&
          reader.mode === 'oneOf' &&
          !this.#disjoint(reader, readerSchema)
        ) {
          return unknown('union-overlap', 'Exactly one variant must match, but the variants may overlap.');
        }
        return ruling;
      }
      const variants = (writer as UnionNode).variants;
      const results = variants.map((variant) => ctx.canRead(stripNull(reader), variant));
      const verdict = worst(...results);
      const failing = variants
        .filter((_, i) => results[i] === verdict)
        .map(describeType)
        .join(', ');
      return {
        verdict,
        rule: 'union-to-single-type',
        reason:
          verdict === 'compatible'
            ? 'The reader accepts every variant the writer can send.'
            : `The reader may be unable to read: ${failing}.`,
      };
    };
    const [from, to] = [describeType(before), describeType(after)];
    return this.#atom({
      category: 'type_changed',
      summary: `Type changed from ${from} to ${to}`,
      before: from,
      after: to,
      backward: judge(after, before, this.#contexts.backward, this.#after),
      forward: judge(before, after, this.#contexts.forward, this.#before),
    });
  }

  #readByUnion(reader: UnionNode, writer: SchemaNode, label: string, ctx: ReadContext): Ruling {
    const results = reader.variants.map((variant) => ctx.canRead(variant, stripNull(writer)));
    const order: Verdict[] = ['compatible', 'warning', 'unknown', 'incompatible'];
    const best = order.find((v) => results.includes(v)) ?? 'incompatible';
    if (best === 'compatible')
      return ok('union-variant-readable', `Another variant of the reader accepts ${label}.`);
    if (best === 'incompatible')
      return broken('union-variant-unreadable', `The reader has no variant that accepts ${label}.`);
    return {
      verdict: best,
      rule: 'union-variant-partly-readable',
      reason: `Only a partly matching variant of the reader accepts ${label}.`,
    };
  }

  /** With `oneOf`, a value that matches two variants is rejected, so overlaps matter. */
  #exclusivity(before: UnionNode, after: UnionNode, changed: boolean): Atom[] {
    if (!changed && before.mode === after.mode) return [];
    const risky = (reader: UnionNode, schema: UniversalSchema) =>
      reader.mode === 'oneOf' && !this.#disjoint(reader, schema);
    const [backwardRisk, forwardRisk] = [risky(after, this.#after), risky(before, this.#before)];
    if (!backwardRisk && !forwardRisk) return [];
    const overlap = unknown(
      'union-overlap',
      'Exactly one variant must match, and the variants cannot be shown to be mutually exclusive.',
    );
    const fine = ok(
      'union-exclusive',
      'The reader does not require exactly one variant to match, or its variants never overlap.',
    );
    return [
      this.#atom({
        category: 'structure_changed',
        summary:
          before.mode === after.mode
            ? 'Variants of an exclusive union changed'
            : `Union changed from ${before.mode} to ${after.mode}`,
        before: before.mode,
        after: after.mode,
        backward: backwardRisk ? overlap : fine,
        forward: forwardRisk ? overlap : fine,
      }),
    ];
  }

  #disjoint(union: UnionNode, schema: UniversalSchema): boolean {
    if (union.discriminator) return true;
    const signatures = union.variants.map((v) => {
      const node = resolveNode(schema, v);
      if (node.kind === 'enum') return node.values.map((x) => `=${canonicalize(x.value)}`);
      const type = node.kind === 'integer' ? 'number' : node.kind;
      return type === 'any' || type === 'union' || node.extensions?.implicitType ? ['*'] : [type];
    });
    const flat = signatures.flat();
    if (flat.includes('*') || new Set(flat).size !== flat.length) return false;
    const constants = flat.filter((s) => s.startsWith('=')).map((s) => typeof JSON.parse(s.slice(1)));
    return !constants.some((type) => flat.includes(type));
  }

  #matchVariants(before: UnionNode, after: UnionNode): Array<[number, number]> {
    const pairs: Array<[number, number]> = [];
    const freeOld = new Set(before.variants.keys());
    const freeNew = new Set(after.variants.keys());
    const pairBy = (identify: (node: SchemaNode, side: 'before' | 'after') => string | undefined): void => {
      const count = (indices: Set<number>, union: UnionNode, side: 'before' | 'after') => {
        const seen = new Map<string, number[]>();
        for (const i of indices) {
          const id = identify(union.variants[i]!, side);
          if (id !== undefined) seen.set(id, [...(seen.get(id) ?? []), i]);
        }
        return seen;
      };
      const olds = count(freeOld, before, 'before');
      const news = count(freeNew, after, 'after');
      for (const [id, [o, ...moreOld]] of olds) {
        const [n, ...moreNew] = news.get(id) ?? [];
        if (o === undefined || n === undefined || moreOld.length > 0 || moreNew.length > 0) continue;
        pairs.push([o, n]);
        freeOld.delete(o);
        freeNew.delete(n);
      }
    };
    const schemaOf = (side: 'before' | 'after') => (side === 'before' ? this.#before : this.#after);
    pairBy((node) => this.#hash(node));
    const tag = before.discriminator === after.discriminator ? before.discriminator : undefined;
    if (tag) {
      pairBy((node, side) => {
        const target = resolveNode(schemaOf(side), node);
        const field = target.kind === 'object' ? target.fields.find((f) => f.name === tag) : undefined;
        const constant = field && resolveNode(schemaOf(side), field.schema);
        return constant?.kind === 'enum' ? canonicalize(constant.values[0]?.value) : undefined;
      });
    }
    pairBy((node) => (node.kind === 'ref' ? node.ref : undefined));
    pairBy((node, side) => resolveNode(schemaOf(side), node).name ?? resolveNode(schemaOf(side), node).title);
    pairBy((node, side) => {
      const target = resolveNode(schemaOf(side), node);
      return `${target.kind}:${target.native ?? ''}`;
    });
    return pairs.sort((a, b) => a[1] - b[1]);
  }

  /** Hash of a node's shape. References count by name; their targets are compared separately. */
  #hash(node: SchemaNode): string {
    const known = this.#hashes.get(node);
    if (known) return known;
    const strip = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(strip);
      if (value === null || typeof value !== 'object') return value;
      const isNode = 'kind' in value;
      return Object.fromEntries(
        Object.entries(value)
          .filter(([k]) => !ANNOTATIONS.has(k) && !(isNode && (k === 'name' || k === 'namespace')))
          .map(([k, v]) => [k, strip(v)]),
      );
    };
    const hash = contentHash(strip(node));
    this.#hashes.set(node, hash);
    return hash;
  }
}

function stripNull(node: SchemaNode): SchemaNode {
  if (!node.nullable) return node;
  const { nullable: _n, ...rest } = node;
  return rest as SchemaNode;
}

function show(value: EnumMember): string {
  const label = typeof value.value === 'string' ? value.value : canonicalize(value.value);
  return value.number === undefined ? label : `${label} = ${value.number}`;
}

function constraintLabel(value: JsonValue | undefined): string {
  if (value === undefined) return 'none';
  if (typeof value === 'object' && value !== null && 'value' in value) {
    const bound = value as { value: number; exclusive: boolean };
    return bound.exclusive ? `${bound.value} (exclusive)` : String(bound.value);
  }
  return typeof value === 'string' ? value : canonicalize(value);
}

/** Moves changes found in a child under the child's path. */
function nest(atoms: Atom[], segment: string): Atom[] {
  if (atoms.length === 0) return atoms;
  const join = (path: string) =>
    path === '' || /^[[{<]/.test(path) ? `${segment}${path}` : `${segment}.${path}`;
  return atoms.map((atom) => ({ ...atom, paths: atom.paths.map(join) }));
}

/** Combines occurrences of one underlying change that was reached along several paths. */
export function merge(atoms: Atom[]): Atom[] {
  const byOrigin = new Map<number, Atom>();
  for (const atom of atoms) {
    const existing = byOrigin.get(atom.origin);
    if (!existing) {
      byOrigin.set(atom.origin, atom);
      continue;
    }
    const paths = [...new Set([...existing.paths, ...atom.paths])];
    byOrigin.set(atom.origin, {
      ...existing,
      paths: paths.slice(0, MAX_PATHS),
      omitted: existing.omitted + atom.omitted + Math.max(0, paths.length - MAX_PATHS),
    });
  }
  return [...byOrigin.values()];
}
