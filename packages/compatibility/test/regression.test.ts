import { readFileSync } from 'node:fs';
import { CompatibilityEngine, type Verdict } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Case {
  name: string;
  before: unknown;
  after: unknown;
  backward: string;
  forward: string;
  json?: string;
  /** `category path[,path]`, in any order. */
  changes: string[];
}
const VERDICTS: Record<string, Verdict> = {
  ok: 'compatible',
  warning: 'warning',
  unknown: 'unknown',
  broken: 'incompatible',
};
const formats = createFormatRegistry();
const engine = new CompatibilityEngine();
const load = (name: string): Case[] =>
  parse(readFileSync(new URL(`./fixtures/${name}.yaml`, import.meta.url), 'utf8'), { maxAliasCount: 0 });

const toSource = (format: string, value: unknown): string => {
  if (format !== 'protobuf') return JSON.stringify(value);
  const text = String(value);
  return text.includes('syntax') ? text : `syntax = "proto3"; message M { ${text} }`;
};

describe.each(['json-schema', 'avro', 'protobuf'])('%s compatibility rules', (format) => {
  it.each(load(format))('$name', (testCase) => {
    const before = formats.parse(format, toSource(format, testCase.before)).schema;
    const after = formats.parse(format, toSource(format, testCase.after)).schema;
    const result = engine.compare(before, after);
    const changes = result.changes.map((c) => `${c.category} ${c.affectedFields.join(',')}`.trim());
    expect({ backward: result.backward, forward: result.forward, changes: changes.sort() }).toEqual({
      backward: VERDICTS[testCase.backward],
      forward: VERDICTS[testCase.forward],
      changes: [...testCase.changes].sort(),
    });
    for (const change of result.changes) {
      expect(change.explanation.length).toBeGreaterThan(20);
      expect(change.recommendation).not.toBe('');
      expect(change.backward.rule).toMatch(/^[a-z0-9-]+(\/[a-z0-9-]+)?$/);
    }
    // Reversing the comparison must mirror the verdicts, apart from Protobuf rules about past use of numbers.
    const reverse = engine.compare(after, before);
    const historical = ['protobuf/number-not-reserved', 'protobuf/reserved-number-reused'];
    if (![...result.changes, ...reverse.changes].some((c) => historical.includes(c.backward.rule))) {
      expect({ backward: reverse.backward, forward: reverse.forward }).toEqual({
        backward: result.forward,
        forward: result.backward,
      });
    }
    if (testCase.json) {
      const json = new CompatibilityEngine({ protobufEncoding: 'json' }).compare(before, after);
      expect(json.backward).toBe(VERDICTS[testCase.json]);
    }
  });
});
