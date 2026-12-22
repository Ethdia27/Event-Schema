import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXED, generate, randomSamples } from './samples.js';

const available =
  spawnSync('python3', ['-c', 'import pydantic; assert pydantic.VERSION >= "2"']).status === 0;

const RUNNER = `
import importlib.util, json, pathlib, sys
from pydantic import BaseModel, TypeAdapter, ValidationError

out = []
for i, (path, name, payloads) in enumerate(json.loads(pathlib.Path(sys.argv[1]).read_text())):
    spec = importlib.util.spec_from_file_location(f"sample_{i}", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[f"sample_{i}"] = module
    spec.loader.exec_module(module)
    adapter = TypeAdapter(getattr(module, name))
    rows = []
    for payload in payloads:
        try:
            value = adapter.validate_json(json.dumps(payload))
            rows.append({"accepted": True, "again": json.loads(adapter.dump_json(value, by_alias=True, exclude_unset=True))})
        except ValidationError as error:
            rows.append({"accepted": False, "error": str(error)})
    out.append(rows)
json.dump(out, sys.stdout)
`;

const canonical = (payload: unknown): unknown =>
  Object.fromEntries(
    Object.entries(payload as object).map(([k, v]) => [k, k === 'totalCents' ? String(v) : v]),
  );

// Continuous integration installs Pydantic, so the check always runs there.
describe.runIf(available)('Python', () => {
  it('accepts and refuses the same payloads, and writes them back unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eventschema-py-'));
    const samples = [...FIXED, ...randomSamples(120)];
    const jobs = samples.map((sample, i) => {
      const { files, rootType } = generate('python', sample);
      const path = join(dir, `s${i}.py`);
      writeFileSync(path, files[0]!.content);
      return [path, rootType, sample.payloads.map((p) => p.payload)];
    });
    writeFileSync(join(dir, 'runner.py'), RUNNER);
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
    const output = execFileSync('python3', ['-W', 'error', join(dir, 'runner.py'), join(dir, 'jobs.json')], {
      encoding: 'utf8',
      maxBuffer: 1e9,
    });
    const results = JSON.parse(output) as Array<
      Array<{ accepted: boolean; again?: unknown; error?: string }>
    >;
    for (const [i, sample] of samples.entries()) {
      const { notes } = generate('python', sample);
      for (const [n, { payload, valid }] of sample.payloads.entries()) {
        const { accepted, again, error } = results[i]![n]!;
        if (valid || notes.length === 0)
          expect({ i, payload, accepted, error }).toEqual({
            i,
            payload,
            accepted: valid,
            error: valid ? undefined : error,
          });
        // Protobuf payloads come back in canonical form, with 64-bit integers as strings.
        if (valid) expect(again).toEqual(sample.format === 'protobuf' ? canonical(payload) : payload);
      }
    }
    rmSync(dir, { recursive: true });
  });
});
