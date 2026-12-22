import { CompatibilityEngine } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';
import protobuf from 'protobufjs';
import { describe, expect, it } from 'vitest';
import { claimsReadable, PAIRS, Random } from './random.js';

/**
 * Checks the engine against protobufjs, an independent implementation. For random schema pairs, whenever the
 * engine says that a reader can read a writer's data, data accepted by the writer's schema must be
 * readable with the reader's schema.
 */
const formats = createFormatRegistry();

describe('Protobuf against protobufjs', () => {
  const engine = new CompatibilityEngine();
  const SCALARS = [
    'int32',
    'int64',
    'uint32',
    'uint64',
    'sint32',
    'sint64',
    'bool',
    'string',
    'bytes',
    'fixed32',
    'sfixed32',
    'double',
    'float',
    'E',
    'N',
  ];
  interface Field {
    name: string;
    id: number;
    type: string;
    repeated: boolean;
  }

  const render = (fields: Field[], reserved: number[]) =>
    `syntax = "proto3";\nmessage M {\n${reserved.length ? `  reserved ${reserved.join(', ')};\n` : ''}${fields
      .map((f) => `  ${f.repeated ? 'repeated ' : ''}${f.type} ${f.name} = ${f.id};`)
      .join('\n')}\n}\nmessage N { int32 x = 1; string y = 2; }\nenum E { ZERO = 0; ONE = 1; TWO = 2; }\n`;

  function value(r: Random, type: string): unknown {
    switch (type) {
      case 'bool':
        return true;
      case 'string':
        return r.pick(['a', 'bcd', 'é']);
      case 'bytes':
        return Buffer.from(r.pick(['a', 'zz']));
      case 'double':
      case 'float':
        return r.pick([0.5, 2, -1]);
      case 'E':
        return r.int(1, 2);
      case 'N':
        return { x: r.int(1, 9), y: 'n' };
      case 'uint32':
      case 'uint64':
      case 'fixed32':
        return r.pick([1, 7, 4_000_000_000]);
      case 'int64':
      case 'sint64':
        return r.pick([1, -3, 5_000_000_000]);
      default:
        return r.pick([1, 200, -5]);
    }
  }
  const plain = (v: unknown): unknown => {
    if (v instanceof Uint8Array) return Buffer.from(v).toString('utf8');
    if (Array.isArray(v)) return v.map(plain);
    if (typeof v === 'object' && v !== null) {
      if ('low' in v && 'high' in v) return String(v);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
    }
    return typeof v === 'number' || typeof v === 'boolean' ? String(Number(v)) : v;
  };

  it(`agrees on ${PAIRS} schema pairs`, () => {
    let compared = 0;
    for (let seed = 0; seed < PAIRS; seed++) {
      const r = new Random(seed + 2_000_000);
      const before: Field[] = Array.from({ length: r.int(1, 4) }, (_, i) => ({
        name: `f${i + 1}`,
        id: i + 1,
        type: r.pick(SCALARS),
        repeated: r.chance(0.25),
      }));
      const kept = before.filter(() => !r.chance(0.1));
      const after = kept.map((f) => ({
        ...f,
        ...(r.chance(0.1) ? { name: `${f.name}_new` } : {}),
        ...(r.chance(0.35) ? { type: r.pick(SCALARS) } : {}),
        ...(r.chance(0.12) ? { repeated: !f.repeated } : {}),
      }));
      if (r.chance(0.3)) after.push({ name: 'f9', id: 9, type: r.pick(SCALARS), repeated: false });
      const removed = before.filter((f) => !kept.includes(f)).map((f) => f.id);
      const sources = [render(before, []), render(after, removed)];
      const [old, next] = sources.map((s) => formats.parse('protobuf', s, { messageType: 'M' }).schema);
      const { changes } = engine.compare(old!, next!);
      const types = sources.map((s) => protobuf.parse(s, { keepCase: true }).root.lookupType('M'));

      for (const direction of ['backward', 'forward'] as const) {
        const [w, d] = direction === 'backward' ? [0, 1] : [1, 0];
        const [writerFields, readerFields] = direction === 'backward' ? [before, after] : [after, before];
        const payload = Object.fromEntries(
          writerFields.map((f) => [
            f.name,
            f.repeated ? [value(r, f.type), value(r, f.type)] : value(r, f.type),
          ]),
        );
        const bytes = types[w]!.encode(types[w]!.fromObject(payload)).finish();
        const rulings = (field: Field) =>
          changes.filter((c) => c.affectedFields.some((p) => p.split(/[.[]/)[0] === field.name));
        // Fields not claimed to be readable may fail to parse altogether, so leave those messages out.
        const fatal = writerFields.some((f) => {
          const target = after.find((a) => a.id === f.id) ?? f;
          return rulings(target).some((c) => !claimsReadable(c[direction].verdict));
        });
        if (fatal) continue;
        const context = () =>
          JSON.stringify({ seed, direction, writer: sources[w], reader: sources[d], payload }, null, 1);
        let decoded: Record<string, unknown> = {};
        try {
          decoded = types[d]!.decode(bytes) as unknown as Record<string, unknown>;
        } catch (error) {
          expect.fail(`claimed readable, but decoding failed with ${error}: ${context()}`);
        }
        for (const field of writerFields) {
          const readerField = readerFields.find((f) => f.id === field.id);
          const target = after.find((a) => a.id === field.id);
          if (!readerField || !target) continue;
          const typeRulings = rulings(target).filter((c) => c.category === 'type_changed');
          if (typeRulings.some((c) => c[direction].verdict === 'warning')) {
            // A warning may be lossy, but the reader must still receive something.
            expect(Object.hasOwn(decoded, readerField.name), context()).toBe(true);
            continue;
          }
          const sent = plain(payload[field.name]);
          const expected = readerField.repeated && !field.repeated ? [sent] : sent;
          expect(plain(decoded[readerField.name]), context()).toEqual(expected);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(PAIRS);
  });
});
