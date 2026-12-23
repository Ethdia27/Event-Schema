import type { Field } from '@eventschema/core';
import type { ChangeDraft, CompatibilityDialect, ConcreteNode, FieldMatch, Ruling } from '../types.js';
import { broken, ok, warn } from '../verdicts.js';

/**
 * Avro rules, following the "Schema Resolution" section of the specification: a reader decodes data
 * with the writer's schema and then resolves it against its own.
 */
const PROMOTIONS: Record<string, string[]> = {
  int: ['long', 'float', 'double'],
  long: ['float', 'double'],
  float: ['double'],
  string: ['bytes'],
  bytes: ['string'],
};
const LOSSY = new Set(['int>float', 'long>float', 'long>double']);

const shortName = (name: string): string => name.slice(name.lastIndexOf('.') + 1);
const nativeOf = (node: ConcreteNode): string => node.native ?? node.kind;

export const avroDialect: CompatibilityDialect = {
  id: 'avro',

  matchFields(before, after): FieldMatch[] {
    const matches: FieldMatch[] = [];
    const taken = new Set<Field>();
    const byName = new Map(after.fields.map((f) => [f.name, f]));
    const byAlias = new Map<string, Field[]>();
    const position = new Map(after.fields.map((f, i) => [f, i]));
    for (const field of after.fields) {
      for (const alias of field.aliases ?? []) {
        const known = byAlias.get(alias);
        if (known) known.push(field);
        else byAlias.set(alias, [field]);
      }
    }
    const unmatched: Field[] = [];
    for (const old of before.fields) {
      const next = byName.get(old.name);
      if (!next) unmatched.push(old);
      else {
        matches.push({ before: old, after: next, by: 'name' });
        taken.add(next);
      }
    }
    for (const old of unmatched) {
      const candidates = [
        ...(byAlias.get(old.name) ?? []),
        ...(old.aliases ?? []).flatMap((alias) => byName.get(alias) ?? []),
      ];
      const [next] = candidates
        .filter((f) => !taken.has(f))
        .sort((a, b) => position.get(a)! - position.get(b)!);
      if (next) {
        matches.push({ before: old, after: next, by: 'alias' });
        taken.add(next);
      }
    }
    return matches;
  },

  readerOnlyField(field): Ruling {
    if (field.default)
      return ok(
        'avro/reader-field-default',
        `The writer does not send "${field.name}"; the reader uses its default.`,
      );
    const hint = field.schema.nullable
      ? ' Allowing null is not enough; the field also needs "default": null.'
      : '';
    return broken(
      'avro/reader-field-without-default',
      `The writer does not send "${field.name}", and the reader has no default for it.${hint}`,
    );
  },

  writerOnlyField: (field) =>
    ok('avro/writer-field-ignored', `The reader does not know "${field.name}" and skips it.`),

  renamedField(reader, writer): Ruling {
    if (reader.aliases?.includes(writer.name)) {
      return ok('avro/alias', `The reader lists "${writer.name}" as an alias of "${reader.name}".`);
    }
    if (reader.default) {
      return warn(
        'avro/rename-uses-default',
        `The reader has no alias for "${writer.name}", so it uses its default and the value is lost.`,
      );
    }
    return broken(
      'avro/rename-without-alias',
      `The reader has no alias for "${writer.name}" and no default for "${reader.name}".`,
    );
  },

  requirement: () => ok('avro/always-present', 'Avro fields are always present.'),

  defaultValue(reader): Ruling {
    return ok(
      'avro/default-not-used',
      reader.default
        ? 'Both versions contain the field, so the default is not used. It matters for data that lacks the field.'
        : 'Both versions contain the field, so the missing default is not needed here. Later versions can no longer drop the field safely.',
    );
  },

  nullability: (reader, writer) =>
    writer.nullable && !reader.nullable
      ? broken(
          'avro/null-branch-missing',
          "The writer may send null, which the reader's type does not include.",
        )
      : ok('avro/null-branch-added', 'The reader accepts null as well as the type the writer sends.'),

  type(reader, writer): Ruling {
    const [to, from] = [nativeOf(reader), nativeOf(writer)];
    if (writer.kind === 'null' && reader.nullable)
      return ok('avro/null-accepted', 'The reader accepts null.');
    if (from === to) {
      const [r, w] = [reader.logicalType, writer.logicalType];
      if (r && w) {
        return broken(
          'avro/logical-type-changed',
          `Both types are stored as ${to}, so decoding succeeds, but a ${w} would be read as a ${r}.`,
        );
      }
      return warn(
        'avro/logical-type-added-or-removed',
        `The bytes stay readable, but only one side interprets the ${to} as ${r ?? w}.`,
      );
    }
    if (PROMOTIONS[from]?.includes(to)) {
      if (LOSSY.has(`${from}>${to}`)) {
        return warn(
          'avro/promotion-lossy',
          `Avro promotes ${from} to ${to}, but large values lose precision.`,
        );
      }
      return ok('avro/promotion', `Avro promotes ${from} to ${to} while reading.`);
    }
    return broken('avro/type-mismatch', `Avro cannot resolve ${from} data to ${to}.`);
  },

  unknownEnumValue(value, reader): Ruling {
    if (reader.kind === 'enum' && reader.default) {
      return warn(
        'avro/enum-default',
        `The reader does not know "${value.value}" and substitutes its default "${reader.default.value}".`,
      );
    }
    return broken(
      'avro/enum-symbol-unknown',
      `The reader does not know "${value.value}" and has no enum default.`,
    );
  },

  constraint(key, reader, writer): Ruling {
    if (key === 'size')
      return broken('avro/fixed-size', 'Fixed types resolve only when their sizes are equal.');
    if (key === 'scale')
      return broken(
        'avro/decimal-scale',
        'The scale is not stored with the data, so values would be off by a power of ten.',
      );
    if (key === 'precision') {
      const [r, w] = [reader.constraints?.precision ?? 0, writer.constraints?.precision ?? 0];
      return r >= w
        ? ok('avro/decimal-precision-wider', 'The reader allows at least as many digits as the writer.')
        : warn(
            'avro/decimal-precision-narrower',
            'The writer may send more digits than the reader declares.',
          );
    }
    return broken('avro/constraint', `"${key}" differs.`);
  },

  nodeChanges(before, after): ChangeDraft[] {
    if (!before.name || !after.name || before.kind !== after.kind) return [];
    const full = (n: ConcreteNode) => (n.namespace ? `${n.namespace}.${n.name}` : n.name!);
    if (full(before) === full(after)) return [];
    const judge = (reader: ConcreteNode, writer: ConcreteNode): Ruling => {
      if (reader.name === writer.name) {
        return ok(
          'avro/unqualified-name-equal',
          'Only the namespace differs. The specification matches unqualified names, but some libraries compare full names.',
        );
      }
      if (reader.aliases?.some((a) => a === full(writer) || shortName(a) === writer.name)) {
        return ok('avro/type-alias', `The reader lists ${full(writer)} as an alias.`);
      }
      return broken(
        'avro/type-name-mismatch',
        `Named types resolve by name, and ${full(reader)} has no alias for ${full(writer)}.`,
      );
    };
    return [
      {
        category: 'name_changed',
        summary: `Type renamed from ${full(before)} to ${full(after)}`,
        before: full(before),
        after: full(after),
        backward: judge(after, before),
        forward: judge(before, after),
      },
    ];
  },

  recommend(change): string | undefined {
    if (change.backward.rule === 'avro/reader-field-without-default')
      return 'Give the new field a default value.';
    if (change.category === 'field_removed' && change.forward.verdict === 'incompatible') {
      return 'Publish a version that gives the field a default. Remove the field once every consumer uses that version.';
    }
    if (change.category === 'field_renamed') {
      return 'Add the old name to "aliases" of the new field. Consumers must upgrade before producers, because old readers cannot know the new name.';
    }
    if (change.category === 'enum_value_added')
      return 'Give the enum a default symbol so that older consumers can handle values they do not know.';
    if (change.category === 'name_changed') return 'Add the old full name to "aliases" of the renamed type.';
    return undefined;
  },
};
