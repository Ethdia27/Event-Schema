import { readFile, stat } from 'node:fs/promises';
import { basename, relative, resolve } from 'node:path';
import { EventSchemaError, type FormatOptions } from '@eventschema/core';
import type { RegisterInput } from '@eventschema/registry';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { glob } from 'tinyglobby';
import type { Config, SourceConfig } from './config.js';

export interface SourceFile {
  /** Relative to the working directory, for messages. */
  file: string;
  input: RegisterInput;
}

/** A file that cannot be read as a schema. */
export interface BrokenFile {
  file: string;
  error: EventSchemaError;
}

export interface SourceFlags {
  event?: string;
  namespace?: string;
  format?: string;
  message?: string;
  all?: boolean;
  owner?: string;
  description?: string;
  tag?: string[];
  policy?: RegisterInput['compatibilityPolicy'];
  changelog?: string;
}

const formats = createFormatRegistry();

export async function readText(path: string, shown = path): Promise<string> {
  try {
    if ((await stat(path)).isDirectory())
      throw new EventSchemaError('INVALID_INPUT', `${shown} is a folder, not a file`);
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new EventSchemaError('INVALID_INPUT', `There is no file ${shown}`);
    throw error;
  }
}

/** `order-created.v2.json` holds the event `order.created`. Names that already have dots stay as they are. */
export function eventNameOf(file: string): string {
  const name = basename(file)
    .replace(/\.(json|ndjson|jsonl|avsc|proto|ya?ml)$/i, '')
    .replace(/\.(schema|event|asyncapi|cloudevents?)$/i, '')
    .replace(/[.-]v\d+$/i, '');
  return name.includes('.') ? name : name.replace(/[-_\s]+/g, '.');
}

/** `OrderCreated`, `orderCreated` and `com.shop.OrderCreated` become `order.created`. */
export function eventNameOfMessage(message: string): string {
  if (/^[a-z0-9]+(\.[a-z0-9]+)+$/.test(message)) return message;
  return message
    .replace(/^.*[./]/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1.$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1.$2')
    .replace(/[-_\s]+/g, '.')
    .toLowerCase();
}

/** The files named on the command line, or everything in the configuration when none is named. */
export async function collectSources(
  cwd: string,
  config: Config,
  files: readonly string[],
  flags: SourceFlags = {},
): Promise<{ sources: SourceFile[]; broken: BrokenFile[] }> {
  const configured: Array<{ path: string; settings: SourceConfig }> = [];
  for (const settings of config.schemas) {
    const paths = await glob([settings.files.replace(/^\.\//, '')], {
      cwd: config.root,
      absolute: true,
      onlyFiles: true,
    });
    if (paths.length === 0 && files.length === 0)
      throw new EventSchemaError(
        'INVALID_INPUT',
        `No file matches "${settings.files}", which is listed in ${config.path}`,
      );
    configured.push(...paths.sort().map((path) => ({ path: resolve(path), settings })));
  }
  const chosen =
    files.length > 0
      ? files.map((file) => {
          const path = resolve(cwd, file);
          return { path, settings: configured.find((c) => c.path === path)?.settings ?? { files: file } };
        })
      : configured;
  if (chosen.length === 0)
    throw new EventSchemaError('INVALID_INPUT', 'No schema files were given', {
      hint: 'Name files, or list them under "schemas" in eventschema.config.json.',
    });
  if (flags.event && chosen.length > 1)
    throw new EventSchemaError('INVALID_INPUT', '--event works with one file at a time');
  const sources: SourceFile[] = [];
  const broken: BrokenFile[] = [];
  for (const { path, settings } of chosen) {
    const file = relative(cwd, path) || path;
    try {
      sources.push(...(await readSource(file, path, settings, flags)));
    } catch (error) {
      // One broken file must not hide the results of the others.
      if (!(error instanceof EventSchemaError) || chosen.length === 1) throw error;
      broken.push({ file, error });
    }
  }
  return { sources, broken };
}

async function readSource(
  file: string,
  path: string,
  settings: SourceConfig,
  flags: SourceFlags,
): Promise<SourceFile[]> {
  const source = await readText(path, file);
  const format = flags.format ?? settings.format ?? formats.detect(source, file)?.id;
  if (!format)
    throw new EventSchemaError('INVALID_INPUT', `The schema format of ${file} could not be recognised`, {
      hint: `Name it with --format. Known formats: ${formats
        .list()
        .map((f) => f.id)
        .join(', ')}.`,
    });
  const base = {
    source,
    format,
    ...pick('namespace', flags.namespace ?? settings.namespace),
    ...pick('owner', flags.owner ?? settings.owner),
    ...pick('tags', flags.tag ?? settings.tags),
    ...pick('description', flags.description),
    ...pick('compatibilityPolicy', flags.policy ?? settings.compatibilityPolicy),
    ...pick('changelog', flags.changelog),
  };
  const make = (event: string, formatOptions?: FormatOptions): SourceFile => ({
    file,
    input: { ...base, event, ...pick('formatOptions', formatOptions) },
  });

  const entries = formats.listEntries(format, source);
  if (flags.message) {
    const entry = entries.find((e) => e.name === flags.message);
    if (!entry)
      throw new EventSchemaError('INVALID_INPUT', `${file} has no message "${flags.message}"`, {
        hint:
          entries.length > 0
            ? `It has ${entries.map((e) => e.name).join(', ')}.`
            : 'This format holds one event per file.',
      });
    return [
      make(flags.event ?? settings.messages?.[entry.name] ?? eventNameOfMessage(entry.name), entry.options),
    ];
  }
  if (settings.messages && flags.event === undefined) {
    return Object.entries(settings.messages).map(([message, event]) => {
      const entry = entries.find((e) => e.name === message);
      if (!entry)
        throw new EventSchemaError(
          'INVALID_INPUT',
          `${file} has no message "${message}", which the configuration mentions`,
        );
      return make(event, entry.options);
    });
  }
  const only = flags.event ?? settings.event;
  if (entries.length <= 1) return [make(only ?? eventNameOf(file), entries[0]?.options)];
  // Messages of an AsyncAPI document are events. In other formats, some may only be parts of others.
  if (!only && (flags.all || format === 'asyncapi'))
    return entries.map((entry) => make(eventNameOfMessage(entry.name), entry.options));
  throw new EventSchemaError(
    'INVALID_INPUT',
    `${file} holds several messages: ${entries.map((e) => e.name).join(', ')}`,
    {
      hint: 'Choose one with --message, take all with --all, or map them under "messages" in eventschema.config.json.',
    },
  );
}

const pick = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  value === undefined ? {} : ({ [key]: value } as { [P in K]: V });
