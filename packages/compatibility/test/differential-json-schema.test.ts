import { CompatibilityEngine } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { claimsReadable, type Json, PAIRS, Random, type Schema } from './random.js';

/**
 * Checks the engine against Ajv, an independent implementation. For random schema pairs, whenever the
 * engine says that a reader can read a writer's data, data accepted by the writer's schema must be
 * readable with the reader's schema.
 */
const formats = createFormatRegistry();

describe('JSON Schema against Ajv', () => {
  const NAMES = ['a', 'b', 'c'];
  const engine = new CompatibilityEngine({ openContentModel: 'strict' });

  function schema(r: Random, depth: number): Schema {
    const kind = r.pick(
      depth > 0
        ? ['scalar', 'scalar', 'enum', 'object', 'object', 'array', 'union', 'ref', 'allOf']
        : ['scalar', 'enum'],
    );
    switch (kind) {
      case 'enum':
        return { enum: r.sample(['x', 'xy', 1, 2, null, true], 0.6).concat('z') };
      case 'object': {
        const properties = Object.fromEntries(r.sample(NAMES, 0.6).map((n) => [n, schema(r, depth - 1)]));
        const out: Schema = { type: 'object', properties, required: r.sample(NAMES, 0.25) };
        if (r.chance(0.5)) out.additionalProperties = r.chance(0.6) ? false : schema(r, depth - 1);
        if (r.chance(0.1)) out.patternProperties = { '^[bc]': schema(r, 0) };
        if (r.chance(0.1)) out.maxProperties = r.int(0, 2);
        if (r.chance(0.05)) out.not = { required: ['a'] };
        return out;
      }
      case 'array': {
        const out: Schema = { type: 'array', items: schema(r, depth - 1) };
        if (r.chance(0.3)) out.minItems = r.int(0, 2);
        if (r.chance(0.3)) out.maxItems = r.int(1, 3);
        if (r.chance(0.2)) out.uniqueItems = true;
        if (r.chance(0.1)) out.prefixItems = [schema(r, 0)];
        return out;
      }
      case 'union':
        return {
          [r.pick(['anyOf', 'oneOf'])]: Array.from({ length: r.int(1, 3) }, () => schema(r, depth - 1)),
        };
      case 'allOf':
        return { allOf: Array.from({ length: 2 }, () => schema(r, depth - 1)) };
      case 'ref':
        return { $ref: `#/$defs/${r.pick(['P', 'Q'])}` };
      default: {
        const type = r.pick(['string', 'integer', 'number', 'boolean', 'null']);
        const out: Schema = {
          type: r.chance(0.2)
            ? [type, r.pick(['string', 'null', 'integer'])].filter((v, i, l) => l.indexOf(v) === i)
            : type,
        };
        if (r.chance(0.3)) out[r.pick(['minimum', 'exclusiveMinimum'])] = r.int(0, 2);
        if (r.chance(0.3)) out[r.pick(['maximum', 'exclusiveMaximum'])] = r.int(1, 4);
        if (r.chance(0.2)) out.multipleOf = r.pick([1, 2, 4, 0.5]);
        if (r.chance(0.2)) out.minLength = r.int(0, 2);
        if (r.chance(0.2)) out.maxLength = r.int(1, 2);
        if (r.chance(0.1)) out.pattern = r.pick(['^x', 'y$']);
        return out;
      }
    }
  }

  /** Replaces random parts, so that the two versions of a pair are related. */
  function mutate(r: Random, value: Json, depth: number): Json {
    if (Array.isArray(value)) return value.map((v) => mutate(r, v, depth));
    if (value === null || typeof value !== 'object')
      return typeof value === 'number' && r.chance(0.2) ? value + r.pick([-1, 1]) : value;
    const isSchema = ['type', 'enum', 'anyOf', 'oneOf', 'allOf', '$ref'].some((k) => k in value);
    if (isSchema && r.chance(0.12)) return schema(r, Math.max(0, depth - 1));
    const out: Schema = {};
    for (const [key, child] of Object.entries(value)) {
      const removable = ![
        'type',
        'enum',
        'P',
        'Q',
        '$defs',
        'items',
        '$ref',
        'anyOf',
        'oneOf',
        'allOf',
        'properties',
      ].includes(key);
      if (removable && r.chance(0.12)) continue;
      out[key] =
        key === 'type' || key === '$ref' || key === 'required' || key === 'enum'
          ? child
          : mutate(r, child, depth - 1);
    }
    if (Array.isArray(out.enum) && r.chance(0.3)) out.enum = out.enum.slice(1).concat(r.pick(['x', 3]));
    if ('minLength' in out) out.minLength = Math.max(0, out.minLength as number);
    for (const key of ['minItems', 'maxItems', 'maxLength', 'maxProperties'])
      if (key in out) out[key] = Math.max(0, out[key] as number);
    if ('multipleOf' in out) out.multipleOf = Math.max(0.5, out.multipleOf as number);
    if (Array.isArray(out.enum)) out.enum = [...new Set(out.enum)];
    if (out.type === 'object' && r.chance(0.1)) out.additionalProperties = false;
    return out;
  }

  function instance(r: Random, depth: number): Json {
    const kind = r.pick(depth > 0 ? ['leaf', 'object', 'object', 'array'] : ['leaf']);
    if (kind === 'leaf')
      return r.pick(['x', 'xy', 'z', '', 'zzz', 0, 1, 2, 3, 0.5, 1.5, -1, true, false, null]);
    if (kind === 'array') return Array.from({ length: r.int(0, 3) }, () => instance(r, depth - 1));
    return Object.fromEntries(r.sample([...NAMES, 'd'], 0.45).map((n) => [n, instance(r, depth - 1)]));
  }

  const complete = (r: Random, root: Schema): Schema => ({
    ...root,
    $defs: { P: schema(r, 1), Q: schema(r, 0) },
  });
  const refsInDefs = (s: Schema) => JSON.stringify(s.$defs).includes('$ref');

  // In parts, so that a slow machine does not reach the time limit of a test.
  it.each([0, 1, 2, 3])(`agrees on ${PAIRS} schema pairs (%i)`, (part) => {
    let claims = 0;
    let witnesses = 0;
    for (let seed = PAIRS * part; seed < PAIRS * (part + 1); seed++) {
      const r = new Random(seed);
      const before = complete(r, schema(r, 2));
      const { $defs, ...root } = before;
      const after: Schema = r.chance(0.85)
        ? { ...(mutate(r, root, 2) as Schema), $defs: mutate(r, $defs!, 1) }
        : complete(r, schema(r, 2));
      if (refsInDefs(before) || refsInDefs(after)) continue;
      const parsed = [before, after].map((s) => formats.parse('json-schema', JSON.stringify(s)).schema);
      const verdict = engine.compare(parsed[0]!, parsed[1]!);
      // Skipping the meta-schema keeps this fast; the engine has validated both schemas already.
      const ajv = () => new Ajv2020({ strict: false, logger: false, meta: false, validateSchema: false });
      const [acceptsOld, acceptsNew] = [ajv().compile(before), ajv().compile(after)];
      for (let i = 0; i < 60; i++) {
        const value = instance(r, 3);
        const [old, next] = [acceptsOld(value), acceptsNew(value)];
        if (old) witnesses++;
        const context = () =>
          JSON.stringify(
            { seed, before, after, value, changes: verdict.changes.map((c) => c.summary) },
            null,
            1,
          );
        if (claimsReadable(verdict.backward) && old && !next)
          expect.fail(`backward claimed but refuted: ${context()}`);
        if (claimsReadable(verdict.forward) && next && !old)
          expect.fail(`forward claimed but refuted: ${context()}`);
      }
      if (claimsReadable(verdict.backward)) claims++;
      if (claimsReadable(verdict.forward)) claims++;
    }
    // Guards against a test that passes because nothing is ever claimed or generated.
    expect(claims).toBeGreaterThan(PAIRS / 8);
    expect(witnesses).toBeGreaterThan(PAIRS * 2.5);
  });
});
