import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXED, formats, generate, randomSamples, withoutNulls } from './samples.js';

/** Folder with the jars of jackson-databind, jackson-core and jackson-annotations. */
const JACKSON = process.env.JACKSON_JARS;
const available = JACKSON !== undefined && spawnSync('javac', ['-version']).status === 0;

describe.runIf(available)('Java', () => {
  it('compiles, and reads and writes every valid payload', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eventschema-java-'));
    const samples = [...FIXED, ...randomSamples(60)];
    const files: string[] = [];
    const jobs = samples.map((sample, i) => {
      const generated = generate('java', sample, { package: `s${i}` });
      mkdirSync(join(dir, `s${i}`));
      const path = join(dir, `s${i}`, generated.files[0]!.path);
      writeFileSync(path, generated.files[0]!.content);
      files.push(path);
      return {
        type: `s${i}.${generated.rootType}`,
        payloads: sample.payloads.filter((p) => p.valid).map((p) => p.payload),
      };
    });
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
    writeFileSync(
      join(dir, 'Main.java'),
      `import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.io.File;

public class Main {
  public static void main(String[] args) throws Exception {
    ObjectMapper mapper = new ObjectMapper();
    ArrayNode out = mapper.createArrayNode();
    for (JsonNode job : mapper.readTree(new File(args[0]))) {
      ArrayNode rows = out.addArray();
      Class<?> type = Class.forName(job.get("type").asText());
      for (JsonNode payload : job.get("payloads")) {
        try {
          rows.add(mapper.readTree(mapper.writeValueAsString(mapper.readValue(payload.toString(), type))));
        } catch (Exception error) {
          throw new RuntimeException(type + ": " + payload, error);
        }
      }
    }
    System.out.println(mapper.writeValueAsString(out));
  }
}
`,
    );
    const classpath = `${JACKSON}/*:${dir}`;
    const env = { ...process.env, JAVA_TOOL_OPTIONS: '' };
    execFileSync(
      'javac',
      ['-Xlint:-options', '-Werror', '-cp', classpath, '-d', dir, ...files, join(dir, 'Main.java')],
      { env, stdio: 'pipe' },
    );
    const output = execFileSync(
      'java',
      ['-Dstdout.encoding=UTF-8', '-cp', classpath, 'Main', join(dir, 'jobs.json')],
      {
        encoding: 'utf8',
        maxBuffer: 1e9,
        env,
      },
    );
    const results = JSON.parse(output) as unknown[][];
    for (const [i, sample] of samples.entries()) {
      const { notes } = generate('java', sample);
      const validator = formats.compile(formats.parse(sample.format, sample.source), {
        assertFormats: false,
      });
      for (const [n, { payload, described }] of sample.payloads.filter((p) => p.valid).entries()) {
        const again = results[i]![n];
        expect({ i, payload, again, issues: validator.validate(again) }).toEqual({
          i,
          payload,
          again,
          issues: [],
        });
        // The notes say when typed further properties are not represented.
        const complete = described && !notes.some((n) => n.includes('further properties'));
        if (complete && sample.format === 'json-schema')
          expect(withoutNulls(again)).toEqual(withoutNulls(payload));
      }
    }
    rmSync(dir, { recursive: true });
  });
});
