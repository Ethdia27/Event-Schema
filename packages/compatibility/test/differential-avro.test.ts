import { CompatibilityEngine } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';
import avro from 'avsc';
import { describe, expect, it } from 'vitest';
import { claimsReadable, type Json, PAIRS, Random, type Schema } from './random.js';

/**
 * Checks the engine against avsc, an independent implementation. For random schema pairs, whenever the
 * engine says that a reader can read a writer's data, data accepted by the writer's schema must be
 * readable with the reader's schema.
 */
const formats = createFormatRegistry();

describe('Avro against avsc', () => {
  const engine = new CompatibilityEngine();
  type Ctx = { r: Random; named: number };

  function type(ctx: Ctx, depth: number, inUnion = false): Json {
    const { r } = ctx;
    const kind = r.pick(
      depth > 0 ? ['prim', 'prim', 'prim', 'enum', 'record', 'array', 'map', 'union', 'fixed'] : ['prim'],
    );
    switch (kind) {
      case 'enum': {
        const symbols = ['A', ...r.sample(['B', 'C', 'D'])];
        return { type: 'enum', name: `E${ctx.named++}`, symbols, ...(r.chance(0.4) ? { default: 'A' } : {}) };
      }
      case 'fixed':
        return { type: 'fixed', name: `F${ctx.named++}`, size: r.int(1, 2) };
      case 'record':
        return record(ctx, depth - 1);
      case 'array':
        return { type: 'array', items: type(ctx, depth - 1) };
      case 'map':
        return { type: 'map', values: type(ctx, depth - 1) };
      case 'union':
        if (inUnion) return 'string';
        return [
          ...new Set([
            ...r.sample(['null', 'int', 'long', 'float', 'double', 'string', 'boolean'], 0.35),
            'bytes',
          ]),
        ];
      default:
        return r.pick(['int', 'long', 'float', 'double', 'string', 'bytes', 'boolean']);
    }
  }

  function record(ctx: Ctx, depth: number): Json {
    const fields = ctx.r.sample(['a', 'b', 'c', 'd'], 0.6).map((name): Json => {
      if (ctx.r.chance(0.35)) {
        const [t, d] = ctx.r.pick([
          ['int', 1],
          ['string', 's'],
          ['double', 0.5],
          [['null', 'string'], null],
          ['long', 2],
        ] as Array<[Json, Json]>);
        return { name, type: t, default: d };
      }
      return { name, type: type(ctx, depth) };
    });
    return { type: 'record', name: `R${ctx.named++}`, fields };
  }

  function mutate(r: Random, value: Json, ctx: Ctx): Json {
    if (
      typeof value === 'string' &&
      ['int', 'long', 'float', 'double', 'string', 'bytes', 'boolean'].includes(value)
    ) {
      return r.chance(0.2) ? r.pick(['int', 'long', 'float', 'double', 'string', 'bytes']) : value;
    }
    if (Array.isArray(value)) return r.chance(0.3) && value.length > 1 ? value.slice(1) : value;
    if (value === null || typeof value !== 'object') return value;
    if (value.type === 'record') {
      const fields = (value.fields as Schema[])
        .filter(() => !r.chance(0.12))
        .map((f): Json => {
          if (r.chance(0.08)) return { ...f, name: `${f.name}2`, aliases: [f.name!] };
          if ('default' in f) {
            if (r.chance(0.15)) return { name: f.name!, type: f.type! };
            return f;
          }
          return { ...f, type: mutate(r, f.type!, ctx) };
        });
      if (r.chance(0.3)) fields.push({ name: 'z', type: 'int', ...(r.chance(0.6) ? { default: 0 } : {}) });
      return { ...value, fields };
    }
    if (value.type === 'enum')
      return r.chance(0.4) ? { ...value, symbols: ['A', ...r.sample(['B', 'C', 'D'])] } : value;
    if (value.type === 'array') return { ...value, items: mutate(r, value.items!, ctx) };
    if (value.type === 'map') return { ...value, values: mutate(r, value.values!, ctx) };
    return value;
  }

  // avsc keeps its type registry in the options object, so each schema needs a new one.
  const compile = (s: Json) =>
    avro.Type.forSchema(structuredClone(s) as avro.Schema, { wrapUnions: 'always' });

  it(`agrees on ${PAIRS} schema pairs`, () => {
    const tally = { claimed: 0, denied: 0, overcautious: 0 };
    for (let seed = 0; seed < PAIRS; seed++) {
      const r = new Random(seed + 1_000_000);
      const ctx = { r, named: 0 };
      const before = record(ctx, 2);
      const after = mutate(r, before, ctx);
      const [old, next] = [before, after].map((s) => formats.parse('avro', JSON.stringify(s)).schema);
      const verdict = engine.compare(old!, next!);
      for (const [writer, reader, claim] of [
        [before, after, verdict.backward],
        [after, before, verdict.forward],
      ] as const) {
        const [writerType, readerType] = [compile(writer), compile(reader)];
        let failure: unknown;
        try {
          const resolver = readerType.createResolver(writerType);
          for (let i = 0; i < 25; i++)
            readerType.fromBuffer(writerType.toBuffer(writerType.random()), resolver);
        } catch (error) {
          failure = error;
        }
        if (claimsReadable(claim)) {
          tally.claimed++;
          if (failure)
            expect.fail(
              `claimed readable, but avsc says ${failure}: ${JSON.stringify({ seed, writer, reader }, null, 1)}`,
            );
        } else {
          tally.denied++;
          if (!failure) tally.overcautious++;
        }
      }
    }
    expect(tally.claimed).toBeGreaterThan(PAIRS / 5);
    // A denial that random data does not confirm is possible (a rare union branch), but must stay rare.
    expect(tally.overcautious / tally.denied).toBeLessThan(0.05);
  });
});
