import type { Bound, Constraints, EnumNode, Field, ObjectNode, SchemaNode } from '@eventschema/core';
import type {
  ChangeDraft,
  CompatibilityDialect,
  ConcreteNode,
  FieldMatch,
  ReadContext,
  Ruling,
} from '../types.js';
import { broken, ok, unknown, warn } from '../verdicts.js';

/**
 * JSON Schema rules. Validation is set membership, so "the reader can read the writer's data" means
 * that every instance valid under the writer's schema is also valid under the reader's.
 */
const isImplicit = (node: SchemaNode): boolean => node.extensions?.implicitType === true;

function matchesPattern(object: ObjectNode, name: string): boolean {
  const patterns = object.opaque?.patternProperties as
    | { patternProperties?: Record<string, unknown> }
    | undefined;
  return Object.keys(patterns?.patternProperties ?? {}).some((pattern) => {
    try {
      return new RegExp(pattern, 'u').test(name);
    } catch {
      return true;
    }
  });
}

export const jsonSchemaDialect: CompatibilityDialect = {
  id: 'json-schema',

  matchFields(before, after): FieldMatch[] {
    const byName = new Map(after.fields.map((f) => [f.name, f]));
    return before.fields.flatMap((f) => {
      const match = byName.get(f.name);
      return match ? [{ before: f, after: match, by: 'name' as const }] : [];
    });
  },

  readerOnlyField(field: Field, _reader, writer: ObjectNode, ctx: ReadContext): Ruling {
    if (field.required) {
      const hint = field.default
        ? ' JSON Schema validators do not fill in defaults, so the default does not help.'
        : '';
      return broken(
        'json-schema/required-field-missing',
        `The reader requires "${field.name}", which the writer may omit.${hint}`,
      );
    }
    if (writer.additional === false && !matchesPattern(writer, field.name)) {
      return ok(
        'json-schema/optional-field-absent',
        `"${field.name}" is optional, and the writer never sends it.`,
      );
    }
    if (matchesPattern(writer, field.name)) {
      return unknown(
        'json-schema/field-matches-pattern',
        `The writer may already send "${field.name}" through patternProperties, with another type.`,
      );
    }
    if (typeof writer.additional === 'object') {
      const verdict = ctx.canRead(field.schema, writer.additional);
      return {
        verdict,
        rule: 'json-schema/field-covers-additional',
        reason: `The writer may already send "${field.name}" as an additional property; its type there is ${verdict === 'compatible' ? '' : 'not '}covered by the reader.`,
      };
    }
    const target = ctx.resolveReader(field.schema);
    if (target.kind === 'any' && !target.opaque) {
      return ok(
        'json-schema/optional-field-unconstrained',
        `"${field.name}" is optional and accepts any value.`,
      );
    }
    const caveat = `The writer's schema allows undeclared properties, so data that already uses the name "${field.name}" with another type would be rejected.`;
    return ctx.options.openContentModel === 'strict'
      ? broken('json-schema/field-narrows-open-content', caveat)
      : ok(
          'json-schema/optional-field-added',
          `"${field.name}" is optional, so data without it stays valid. ${caveat} This is assumed not to occur.`,
        );
  },

  writerOnlyField(field: Field, reader: ObjectNode, _writer, ctx: ReadContext): Ruling {
    if (reader.additional === true) {
      if (matchesPattern(reader, field.name)) {
        return unknown(
          'json-schema/field-matches-pattern',
          `"${field.name}" falls under the reader's patternProperties.`,
        );
      }
      return ok(
        'json-schema/additional-field-accepted',
        `The reader does not declare "${field.name}" but accepts additional properties.`,
      );
    }
    if (reader.additional === false) {
      if (ctx.resolveWriter(field.schema).kind === 'never')
        return ok('json-schema/field-never-sent', `"${field.name}" can never be present.`);
      return broken(
        'json-schema/additional-field-rejected',
        `The reader sets additionalProperties to false and rejects "${field.name}".`,
      );
    }
    const verdict = ctx.canRead(reader.additional, field.schema);
    return {
      verdict,
      rule: 'json-schema/field-checked-as-additional',
      reason: `The reader checks "${field.name}" against its additionalProperties schema, which ${verdict === 'compatible' ? 'accepts' : 'may reject'} it.`,
    };
  },

  renamedField: () => broken('json-schema/no-aliases', 'JSON Schema has no aliases.'),

  requirement(reader, writer): Ruling {
    return reader.required && !writer.required
      ? broken(
          'json-schema/field-became-required',
          `The reader requires "${reader.name}", which the writer may omit.`,
        )
      : ok(
          'json-schema/field-always-sent',
          `The writer always sends "${reader.name}", which the reader treats as optional.`,
        );
  },

  defaultValue: () =>
    ok(
      'json-schema/default-is-annotation',
      'Defaults are annotations. Validation is unaffected, but applications that apply the default will behave differently.',
    ),

  nullability: (reader, writer) =>
    writer.nullable && !reader.nullable
      ? broken('json-schema/null-rejected', 'The writer may send null, which the reader rejects.')
      : ok('json-schema/null-not-sent', 'The reader accepts null, and the writer never sends it.'),

  type(reader, writer): Ruling {
    const accepted = (reason: string) => ok('json-schema/type-widened', reason);
    const rejected = (reason: string) => broken('json-schema/type-not-accepted', reason);
    if (writer.kind === 'never') return accepted('The writer never sends a value here.');
    if (reader.kind === 'any') {
      return reader.opaque
        ? unknown('json-schema/uninterpreted-reader', 'The reader applies rules that are not interpreted.')
        : accepted('The reader accepts any value.');
    }
    if (writer.kind === 'any')
      return rejected('The writer may send any value, but the reader accepts only some.');
    if (writer.kind === 'null')
      return reader.nullable ? accepted('The reader accepts null.') : rejected('The reader rejects null.');
    if (reader.kind === 'number' && writer.kind === 'integer')
      return accepted('Every integer is also a number.');
    if (writer.kind === 'enum') return enumAsType(reader, writer);
    if (reader.kind === 'enum') return rejected('The writer may send values outside the listed ones.');
    return rejected(`The reader expects ${reader.kind}, but the writer sends ${writer.kind}.`);
  },

  unknownEnumValue: (value) =>
    broken(
      'json-schema/enum-value-rejected',
      `The reader rejects ${JSON.stringify(value.value)}, which the writer may send.`,
    ),

  constraint(key, reader, writer): Ruling {
    const r = reader.constraints ?? {};
    const w = writer.constraints ?? {};
    const looser = ok(
      'json-schema/constraint-not-tighter',
      `The reader's ${key} accepts every value the writer may send.`,
    );
    const tighter = broken(
      'json-schema/constraint-tighter',
      `The reader's ${key} rejects some values the writer may send.`,
    );
    const readerValue = r[key as keyof Constraints];
    const writerValue = w[key as keyof Constraints];
    if (readerValue === undefined) return looser;
    if (key === 'format') {
      return writerValue === undefined
        ? broken(
            'json-schema/format-required',
            `The reader requires the format "${r.format}", which the writer does not guarantee.`,
          )
        : unknown(
            'json-schema/format-changed',
            `Whether every "${w.format}" value is also a valid "${r.format}" is not analysed.`,
          );
    }
    if (writerValue === undefined) return tighter;
    switch (key) {
      case 'lower':
        return within(w.lower!, r.lower!, 1) ? looser : tighter;
      case 'upper':
        return within(w.upper!, r.upper!, -1) ? looser : tighter;
      case 'minLength':
      case 'minItems':
      case 'minProperties':
        return (writerValue as number) >= (readerValue as number) ? looser : tighter;
      case 'maxLength':
      case 'maxItems':
      case 'maxProperties':
        return (writerValue as number) <= (readerValue as number) ? looser : tighter;
      case 'multipleOf':
        return Number.isInteger((writerValue as number) / (readerValue as number)) ? looser : tighter;
      case 'pattern':
        return unknown(
          'json-schema/pattern-changed',
          'Whether the new pattern accepts everything the old one did cannot be decided here.',
        );
      default:
        return tighter;
    }
  },

  contentModel(reader, writer, ctx): Ruling {
    if (reader.additional === true)
      return ok('json-schema/open-content', 'The reader accepts additional properties.');
    if (writer.additional === false)
      return ok('json-schema/no-additional-sent', 'The writer never sends additional properties.');
    if (reader.additional === false) {
      return broken(
        'json-schema/content-model-closed',
        'The writer may send undeclared properties, which the reader rejects.',
      );
    }
    if (writer.additional === true) {
      return broken(
        'json-schema/content-model-narrowed',
        'The writer may send undeclared properties of any type, but the reader restricts their type.',
      );
    }
    return {
      verdict: ctx.canRead(reader.additional, writer.additional),
      rule: 'json-schema/additional-schema-changed',
      reason: 'The schema for undeclared properties changed; it was compared like a field.',
    };
  },

  opaque(key, reader, writer): Ruling {
    const readerValue = reader.opaque?.[key];
    if (readerValue === undefined) {
      const closed = reader.kind === 'object' && reader.additional !== true;
      if (key === 'patternProperties' && closed) {
        return broken(
          'json-schema/pattern-properties-rejected',
          'The reader no longer declares these patterns and restricts additional properties.',
        );
      }
      return ok('json-schema/rule-absent', `The reader does not apply the rule "${key}".`);
    }
    const state =
      writer.opaque?.[key] === undefined
        ? 'only the reader applies it'
        : 'both sides apply different versions of it';
    return unknown(
      'json-schema/uninterpreted-rule',
      `The keyword "${key}" is not interpreted, and ${state}.`,
    );
  },

  nodeChanges(before, after, contexts): ChangeDraft[] {
    if (isImplicit(before) === isImplicit(after) || before.kind !== after.kind) return [];
    const judge = (reader: ConcreteNode, ctx: ReadContext): Ruling => {
      if (isImplicit(reader)) return ok('json-schema/type-unchecked', 'The reader does not check the type.');
      const reason =
        'The writer\'s schema has no "type" keyword, so it formally also allows values of other types.';
      return ctx.options.openContentModel === 'strict'
        ? broken('json-schema/type-made-explicit', reason)
        : warn('json-schema/type-made-explicit', reason);
    };
    return [
      {
        category: 'type_changed',
        summary: isImplicit(after)
          ? `The "type" keyword was removed`
          : `The type ${after.kind} is now stated explicitly`,
        backward: judge(after, contexts.backward),
        forward: judge(before, contexts.forward),
      },
    ];
  },

  recommend(change): string | undefined {
    const [backward, forward] = [change.backward.rule, change.forward.rule];
    if (backward === 'json-schema/required-field-missing') {
      return 'Add the field as optional first. Make it required in a later version, once every producer sends it.';
    }
    if ([backward, forward].includes('json-schema/additional-field-rejected')) {
      return 'Allow additional properties on this object in every consumer before producers send new fields.';
    }
    if (change.category === 'default_changed')
      return 'Tell consumers that apply the default themselves about the new value.';
    return undefined;
  },
};

/** True when the writer's bound is at least as tight as the reader's. */
function within(writer: Bound, reader: Bound, sign: 1 | -1): boolean {
  const difference = (writer.value - reader.value) * sign;
  return difference > 0 || (difference === 0 && (writer.exclusive || !reader.exclusive));
}

function enumAsType(reader: ConcreteNode, writer: EnumNode): Ruling {
  const typeOf = (value: unknown): string =>
    typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;
  const fits = writer.values.every((v) => {
    const type = typeOf(v.value);
    return type === reader.kind || (type === 'integer' && reader.kind === 'number');
  });
  if (!fits)
    return broken('json-schema/type-not-accepted', `Some enum values are not of type ${reader.kind}.`);
  if (reader.opaque)
    return unknown('json-schema/uninterpreted-reader', 'The reader applies rules that are not interpreted.');
  const { pattern, format, ...simple } = reader.constraints ?? {};
  const satisfied = writer.values.every(({ value }) => satisfies(value, simple));
  if (!satisfied)
    return broken(
      'json-schema/enum-value-out-of-range',
      'Some enum values violate the constraints of the reader.',
    );
  if (pattern !== undefined || format !== undefined) {
    return unknown(
      'json-schema/enum-against-pattern',
      'Whether every enum value matches the pattern or format of the reader is not analysed.',
    );
  }
  return ok('json-schema/enum-relaxed', `Every enum value is a valid ${reader.kind}.`);
}

function satisfies(value: unknown, c: Constraints): boolean {
  if (typeof value === 'string') {
    const length = [...value].length;
    return length >= (c.minLength ?? 0) && length <= (c.maxLength ?? Number.POSITIVE_INFINITY);
  }
  if (typeof value !== 'number') return true;
  const above = !c.lower || value > c.lower.value || (value === c.lower.value && !c.lower.exclusive);
  const below = !c.upper || value < c.upper.value || (value === c.upper.value && !c.upper.exclusive);
  return above && below && (c.multipleOf === undefined || Number.isInteger(value / c.multipleOf));
}
