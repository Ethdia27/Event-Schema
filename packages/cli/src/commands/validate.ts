import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { cloudEventsConvention, EventSchemaError, errorMessage, isPlainObject } from '@eventschema/core';
import { readNdjson, type SchemaRef, type Strictness, type ValidationResult } from '@eventschema/validation';
import { type Command, Option } from 'commander';
import {
  CheckFailed,
  type CommonFlags,
  common,
  createContext,
  type Environment,
  wholeNumber,
} from '../context.js';
import { style } from '../output.js';
import { bad, good, printValidation } from '../report.js';
import { eventNameOf, readText } from '../sources.js';

interface ValidateFlags extends CommonFlags {
  event?: string;
  version?: number;
  lines?: boolean;
  raw?: boolean;
  strictness?: Strictness;
}
interface Entry {
  file: string;
  line?: number;
  result: ValidationResult | null;
  error?: string;
}

const MAX_LISTED = 1000;

export function validateCommand(program: Command, environment: Environment): void {
  const { cwd, stdin } = environment;
  common(
    program
      .command('validate')
      .description('validate event payloads')
      .argument('<files...>', 'JSON files, .ndjson files with one event per line, or - for standard input'),
  )
    .option('--event <name>', 'event of the payloads; by default the type of a CloudEvent, or the file name')
    .option('--version <number>', 'schema version; the latest by default', wholeNumber)
    .option('--lines', 'read one event per line, whatever the file is called')
    .option('--raw', 'validate CloudEvents as they are, instead of their data')
    .addOption(
      new Option('--strictness <level>', 'how unknown fields are treated').choices([
        'lenient',
        'standard',
        'strict',
      ]),
    )
    .action(async (files: string[], flags: ValidateFlags) => {
      const { out, open } = await createContext(environment, flags);
      const { validator } = await open();
      const settings = flags.strictness ? { strictness: flags.strictness } : {};
      const problems: Entry[] = [];
      const listed: Entry[] = [];
      let [total, valid] = [0, 0];

      const check = async (file: string, value: unknown, line?: number): Promise<void> => {
        const isEnvelope =
          !flags.raw &&
          isPlainObject(value) &&
          typeof value.specversion === 'string' &&
          typeof value.type === 'string';
        const { metadata, payload } = isEnvelope
          ? cloudEventsConvention.extract(value)
          : { metadata: { type: undefined }, payload: value };
        const event = flags.event ?? metadata.type ?? (file === '-' ? undefined : eventNameOf(file));
        if (!event)
          throw new EventSchemaError('INVALID_INPUT', 'The name of the event is not known', {
            hint: 'Name it with --event.',
          });
        const ref: SchemaRef = { event, ...(flags.version ? { version: flags.version } : {}) };
        const result = await validator.validate(ref, payload, settings);
        report({ file, ...(line ? { line } : {}), result });
      };
      const report = (entry: Entry): void => {
        total++;
        const isValid = entry.result?.valid === true;
        if (isValid) valid++;
        else if (problems.length < MAX_LISTED) problems.push(entry);
        if (listed.length < MAX_LISTED) listed.push(entry);
        const label = entry.line ? `${entry.file}:${entry.line}` : entry.file;
        // For streams, only the problems are worth a line each.
        if (!entry.result) out.line(bad(`${label}  ${entry.error}`));
        else if (!isValid || !entry.line) printValidation(out, label, entry.result);
      };

      for (const file of files) {
        const isStream = flags.lines || /\.(ndjson|jsonl)$/i.test(file);
        if (isStream) {
          if (file !== '-') await readTextHead(cwd, file);
          for await (const line of readNdjson(file === '-' ? stdin : createReadStream(resolve(cwd, file)))) {
            if ('error' in line)
              report({ file, line: line.line, result: null, error: `not valid JSON: ${line.error}` });
            else await check(file, line.value, line.line);
          }
          continue;
        }
        const text = file === '-' ? await readAll(stdin) : await readText(resolve(cwd, file), file);
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch (error) {
          report({ file, result: null, error: `not valid JSON: ${errorMessage(error)}` });
          continue;
        }
        await check(file, value);
      }
      out.data({
        valid: valid === total,
        summary: { total, valid, invalid: total - valid },
        results: listed,
        truncated: total > listed.length,
      });
      if (total > 1 || problems.length > 0)
        out.line(
          `\n${valid === total ? good(`${total} valid`) : bad(`${total - valid} of ${total} not valid`)}`,
        );
      if (problems.length === MAX_LISTED) out.line(style('Only the first problems are listed.', 'dim'));
      if (valid < total) throw new CheckFailed();
    });
}

/** Fails early, with a clear message, if the file cannot be read. */
async function readTextHead(cwd: string, file: string): Promise<void> {
  const { stat } = await import('node:fs/promises');
  await stat(resolve(cwd, file)).catch(() => {
    throw new EventSchemaError('INVALID_INPUT', `There is no file ${file}`);
  });
}

async function readAll(stream: AsyncIterable<Uint8Array | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}
