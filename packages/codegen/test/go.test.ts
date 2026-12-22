import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXED, formats, generate, randomSamples, withoutNulls } from './samples.js';

const available = spawnSync('go', ['version']).status === 0;

describe.runIf(available)('Go', () => {
  it('compiles, is formatted, and reads and writes every valid payload', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eventschema-go-'));
    writeFileSync(join(dir, 'go.mod'), 'module sample\n\ngo 1.24\n');
    const samples = [...FIXED, ...randomSamples(60)];
    const cases: string[] = [];
    for (const [i, sample] of samples.entries()) {
      const { files, rootType } = generate('go', sample, { package: `s${i}` });
      mkdirSync(join(dir, `s${i}`));
      writeFileSync(join(dir, `s${i}`, files[0]!.path), files[0]!.content);
      const payloads = JSON.stringify(
        JSON.stringify(sample.payloads.filter((p) => p.valid).map((p) => p.payload)),
      );
      cases.push(`\trun[s${i}.${rootType}](${payloads}),`);
    }
    const imports = samples.map((_, i) => `\t"sample/s${i}"`).join('\n');
    writeFileSync(
      join(dir, 'main.go'),
      `package main

import (
	"encoding/json"
	"fmt"
	"os"
${imports}
)

func run[T any](input string) []json.RawMessage {
	var payloads, out []json.RawMessage
	if err := json.Unmarshal([]byte(input), &payloads); err != nil {
		panic(err)
	}
	for _, payload := range payloads {
		var value T
		if err := json.Unmarshal(payload, &value); err != nil {
			panic(fmt.Sprintf("%T: %s: %v", value, payload, err))
		}
		data, err := json.Marshal(value)
		if err != nil {
			panic(err)
		}
		out = append(out, data)
	}
	return out
}

func main() {
	json.NewEncoder(os.Stdout).Encode([][]json.RawMessage{
${cases.join('\n')}
	})
}
`,
    );
    const run = (command: string, args: string[]): string =>
      execFileSync(command, args, { cwd: dir, encoding: 'utf8', maxBuffer: 1e9 });
    expect(run('gofmt', ['-l', ...samples.map((_, i) => `s${i}`)])).toBe('');
    run('go', ['vet', ...samples.map((_, i) => `./s${i}`)]);
    const results = JSON.parse(run('go', ['run', '.'])) as unknown[][];
    for (const [i, sample] of samples.entries()) {
      const { notes } = generate('go', sample);
      const validator = formats.compile(formats.parse(sample.format, sample.source), {
        assertFormats: false,
      });
      const valid = sample.payloads.filter((p) => p.valid);
      for (const [n, { payload, described }] of valid.entries()) {
        const again = (results[i] ?? [])[n];
        // Undescribed properties are dropped, so the result is compared through the schema.
        expect({ payload, again, issues: validator.validate(again) }).toEqual({ payload, again, issues: [] });
        // The notes say when typed further properties are not represented.
        const complete = described && !notes.some((n) => n.includes('further properties'));
        if (complete && sample.format === 'json-schema')
          expect(withoutNulls(again)).toEqual(withoutNulls(payload));
      }
    }
    rmSync(dir, { recursive: true });
  });
});
