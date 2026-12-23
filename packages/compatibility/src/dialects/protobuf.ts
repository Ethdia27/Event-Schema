import type { Field, ObjectNode } from '@eventschema/core';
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
 * Protobuf rules. On the wire a field is a number plus a wire type; names do not appear. Unknown
 * numbers are skipped and missing ones read as the default value.
 */
const isReserved = (object: ObjectNode, id: number | undefined): boolean =>
  id !== undefined && (object.reserved?.ids.some(([from, to]) => id >= from && id <= to) ?? false);

const usesJson = (ctx: ReadContext): boolean => ctx.options.protobufEncoding === 'json';

/** Type changes within a wire family where every value of the first type fits into the second. */
const WIDENING = new Set([
  'bool>int32',
  'bool>int64',
  'bool>uint32',
  'bool>uint64',
  'int32>int64',
  'uint32>uint64',
  'uint32>int64',
  'enum>int32',
  'enum>int64',
  'sint32>sint64',
  'string>bytes',
]);
const FAMILIES: string[][] = [
  ['int32', 'int64', 'uint32', 'uint64', 'bool', 'enum'],
  ['sint32', 'sint64'],
  ['fixed32', 'sfixed32'],
  ['fixed64', 'sfixed64'],
  ['string', 'bytes'],
];
const JSON_SHAPE = (native: string): string =>
  /^(?:s?int|uint|s?fixed)/.test(native)
    ? 'integer'
    : native === 'double' || native === 'float'
      ? 'number'
      : native;

const nativeOf = (node: ConcreteNode): string => node.native ?? node.kind;

export const protobufDialect: CompatibilityDialect = {
  id: 'protobuf',
  enumsByNumber: true,

  matchFields(before, after): FieldMatch[] {
    const matches: FieldMatch[] = [];
    const taken = new Set<Field>();
    const byId = new Map(after.fields.map((f) => [f.id, f]));
    const byName = new Map(after.fields.map((f) => [f.name, f]));
    const unmatched: Field[] = [];
    for (const old of before.fields) {
      const next = byId.get(old.id);
      if (!next) unmatched.push(old);
      else {
        matches.push({ before: old, after: next, by: 'id' });
        taken.add(next);
      }
    }
    for (const old of unmatched) {
      const next = byName.get(old.name);
      if (next && !taken.has(next)) {
        matches.push({ before: old, after: next, by: 'id_conflict' });
        taken.add(next);
      }
    }
    return matches;
  },

  readerOnlyField(field, reader, writer, ctx): Ruling {
    if (field.required) {
      return broken(
        'protobuf/required-field-missing',
        `"${field.name}" is a proto2 required field that the writer does not send, so parsing fails.`,
      );
    }
    if (ctx.direction === 'backward' && isReserved(writer, field.id) && !isReserved(reader, field.id)) {
      return broken(
        'protobuf/reserved-number-reused',
        `Number ${field.id} was reserved, so older data may carry a different field under it.`,
      );
    }
    return ok(
      'protobuf/field-absent',
      `The writer does not send field ${field.id}; the reader sees the default value.`,
    );
  },

  writerOnlyField(field, reader): Ruling {
    if (isReserved(reader, field.id)) {
      return ok(
        'protobuf/unknown-field-reserved',
        `The reader skips field ${field.id}, and the number is reserved.`,
      );
    }
    return ok('protobuf/unknown-field-skipped', `The reader skips the unknown field ${field.id}.`);
  },

  renamedField(reader, writer, ctx): Ruling {
    return usesJson(ctx)
      ? broken(
          'protobuf/json-name-changed',
          `ProtoJSON identifies fields by name, and the reader does not know "${writer.name}".`,
        )
      : warn(
          'protobuf/field-name-changed',
          `The number ${reader.id} is unchanged, so binary data stays readable. ProtoJSON, text format and generated code are affected.`,
        );
  },

  fieldIdChanged(reader, writer, ctx): Ruling {
    if (usesJson(ctx))
      return broken(
        'protobuf/number-changed',
        `The binary encoding uses numbers: the reader looks for ${reader.id}, the writer sends ${writer.id}.`,
      );
    return broken(
      'protobuf/number-changed',
      `The reader looks for number ${reader.id}, but the writer sends ${writer.id}, so the value is silently dropped.`,
    );
  },

  requirement: (reader, writer) =>
    reader.required && !writer.required
      ? broken(
          'protobuf/became-required',
          `The reader fails to parse messages without "${reader.name}", which the writer may omit.`,
        )
      : ok('protobuf/no-longer-required', `The writer always sends "${reader.name}".`),

  defaultValue: () =>
    warn(
      'protobuf/default-changed',
      'Default values are not transmitted, so both sides see a different value when the field is absent.',
    ),

  nullability: () => ok('protobuf/nullability', 'Presence is encoded the same way.'),

  type(reader, writer, ctx): Ruling {
    const [to, from] = [nativeOf(reader), nativeOf(writer)];
    if (usesJson(ctx) && JSON_SHAPE(from) !== JSON_SHAPE(to)) {
      return broken('protobuf/json-type-changed', `ProtoJSON writes ${from} and ${to} differently.`);
    }
    if (reader.kind === 'array' || writer.kind === 'array') return cardinality(reader, writer, ctx);
    if (from === 'message' && to === 'bytes') {
      return warn('protobuf/message-as-bytes', 'The reader receives the encoded message as raw bytes.');
    }
    if (from === 'bytes' && to === 'message') {
      return unknown(
        'protobuf/bytes-as-message',
        'Parsing succeeds only if the bytes hold an encoded message of the right type.',
      );
    }
    const family = FAMILIES.find((f) => f.includes(from) && f.includes(to));
    if (!family) return broken('protobuf/wire-type-changed', `${from} and ${to} are encoded differently.`);
    if (WIDENING.has(`${from}>${to}`)) return ok('protobuf/widened', `Every ${from} value fits into ${to}.`);
    if (from === 'bytes') {
      return unknown(
        'protobuf/bytes-as-string',
        'Parsing fails when the bytes are not valid UTF-8, which the schema does not rule out.',
      );
    }
    return warn(
      'protobuf/narrowed',
      `Both types share a wire format, but some ${from} values are truncated or change sign when read as ${to}.`,
    );
  },

  unknownEnumValue(value, reader): Ruling {
    const open = reader.kind === 'enum' && reader.open;
    return open
      ? warn(
          'protobuf/open-enum',
          `The reader receives the bare number ${value.number}, which its code may not handle.`,
        )
      : warn(
          'protobuf/closed-enum',
          `The reader treats ${value.number} as an unknown field and sees the default value.`,
        );
  },

  enumValueChanged(reader, writer, ctx): Ruling {
    if (reader.number !== writer.number) {
      return broken(
        'protobuf/enum-number-changed',
        `"${writer.value}" is sent as ${writer.number}, which the reader does not associate with that name.`,
      );
    }
    return usesJson(ctx)
      ? broken(
          'protobuf/enum-json-name-changed',
          `ProtoJSON writes enum values by name, and the reader does not know "${writer.value}".`,
        )
      : warn(
          'protobuf/enum-name-changed',
          'The number is unchanged, so binary data stays readable. ProtoJSON and generated code are affected.',
        );
  },

  constraint: (key) => ok('protobuf/constraint', `"${key}" is not enforced by Protobuf.`),

  nodeChanges(before, after): ChangeDraft[] {
    if (
      before.kind !== 'object' ||
      after.kind !== 'object' ||
      before.native !== 'message' ||
      after.native !== 'message'
    )
      return [];
    const drafts: ChangeDraft[] = [];
    const full = (n: ObjectNode) => (n.namespace ? `${n.namespace}.${n.name}` : (n.name ?? ''));
    if (full(before) !== full(after)) {
      const ruling = warn(
        'protobuf/message-name-changed',
        'Binary data does not contain message names, but google.protobuf.Any, gRPC and generated code do.',
      );
      drafts.push({
        category: 'name_changed',
        summary: `Message renamed from ${full(before)} to ${full(after)}`,
        before: full(before),
        after: full(after),
        backward: ruling,
        forward: ruling,
      });
    }
    const removed = before.fields.filter(
      (f) => !after.fields.some((n) => n.id === f.id || n.name === f.name),
    );
    const exposed = removed.filter((f) => !isReserved(after, f.id));
    if (exposed.length > 0) {
      const numbers = exposed.map((f) => f.id).join(', ');
      drafts.push({
        category: 'structure_changed',
        summary: `Removed field numbers are not reserved: ${numbers}`,
        after: exposed.map((f) => f.id ?? null),
        backward: warn(
          'protobuf/number-not-reserved',
          `Nothing prevents ${numbers} from being reused later with another meaning, which would corrupt old data.`,
        ),
        forward: ok('protobuf/unknown-field-skipped', 'Current readers are unaffected.'),
      });
    }
    return drafts;
  },

  fieldChanges(before, after, parents): ChangeDraft[] {
    const drafts: ChangeDraft[] = [];
    if (before.group !== after.group) {
      const siblings = (field: Field, parent: ObjectNode, other: ObjectNode) =>
        parent.fields.filter(
          (f) =>
            f !== field &&
            f.group === field.group &&
            other.fields.some((o) => o.id === f.id && o.group !== field.group),
        );
      const judge = (reader: Field, readerParent: ObjectNode, writer: ObjectNode): Ruling => {
        const rivals = reader.group ? siblings(reader, readerParent, writer) : [];
        const wide = reader.group
          ? readerParent.fields.filter((f) => f !== reader && f.group === reader.group)
          : [];
        if (rivals.length > 0 || wide.some((f) => writer.fields.some((o) => o.id === f.id))) {
          return warn(
            'protobuf/oneof-joined',
            `The writer may set several fields that the reader groups in "${reader.group}"; only the last one survives.`,
          );
        }
        return ok(
          'protobuf/oneof-single',
          'The writer never sets more than one of the fields the reader groups together.',
        );
      };
      drafts.push({
        category: 'structure_changed',
        summary: after.group
          ? `Field "${after.name}" moved into oneof "${after.group}"`
          : `Field "${after.name}" moved out of oneof "${before.group}"`,
        before: before.group ?? null,
        after: after.group ?? null,
        backward: judge(after, parents.after, parents.before),
        forward: judge(before, parents.before, parents.after),
      });
    }
    const presence = (f: Field) => f.extensions?.presence === 'explicit';
    if (
      presence(before) !== presence(after) &&
      before.group === after.group &&
      before.required === after.required
    ) {
      const judge = (reader: Field): Ruling =>
        presence(reader)
          ? warn(
              'protobuf/presence-ambiguous',
              'The writer omits default values, so the reader cannot tell "unset" from "set to the default".',
            )
          : ok('protobuf/presence-ignored', 'The reader does not distinguish unset fields.');
      drafts.push({
        category: 'structure_changed',
        summary: `Field "${after.name}" ${presence(after) ? 'now tracks' : 'no longer tracks'} presence`,
        backward: judge(after),
        forward: judge(before),
      });
    }
    return drafts;
  },

  recommend(change): string | undefined {
    if (change.backward.rule === 'protobuf/number-not-reserved')
      return 'Add the removed numbers and names to a "reserved" statement.';
    if (change.category === 'field_id_changed')
      return 'Restore the original number. To replace a field, add a new one and deprecate the old one.';
    if (change.backward.rule === 'protobuf/reserved-number-reused')
      return 'Choose a number that has never been used in this message.';
    if (change.category === 'type_changed')
      return 'Add a new field with the new type and a new number, and deprecate the old field.';
    if (change.category === 'enum_value_added')
      return 'Check that consumers handle unrecognised enum values before producers send the new one.';
    return undefined;
  },
};

function cardinality(reader: ConcreteNode, writer: ConcreteNode, ctx: ReadContext): Ruling {
  const list = reader.kind === 'array' ? reader : writer.kind === 'array' ? writer : null;
  const single = reader.kind === 'array' ? writer : reader;
  if (!list || single.kind === 'array' || single.kind === 'map') {
    return broken('protobuf/wire-type-changed', 'The two sides encode the field differently.');
  }
  if (usesJson(ctx))
    return broken('protobuf/json-type-changed', 'ProtoJSON writes repeated fields as arrays.');
  const element = reader.kind === 'array' ? ctx.resolveReader(list.items) : ctx.resolveWriter(list.items);
  if (nativeOf(element) !== nativeOf(single) || element.name !== single.name) {
    return broken('protobuf/wire-type-changed', 'Both the type and the number of values changed.');
  }
  if (reader.kind === 'array')
    return ok('protobuf/singular-to-repeated', 'The reader sees a list with at most one element.');
  const packed =
    list.extensions?.packed === true && !['string', 'bytes', 'message'].includes(nativeOf(element));
  return packed
    ? broken('protobuf/packed-to-singular', 'Packed numeric lists use another wire type than single values.')
    : warn(
        'protobuf/repeated-to-singular',
        'The reader keeps only the last element, or merges the elements of a message list.',
      );
}
