import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  COMPATIBILITY_POLICIES,
  type CompatibilityPolicy,
  EventSchemaError,
  errorMessage,
  isPlainObject,
} from '@eventschema/core';

export const CONFIG_FILE = 'eventschema.config.json';
export const DEFAULT_REGISTRY = '.eventschema/registry.json';

export interface SourceConfig {
  /** Path or pattern, relative to the configuration file. */
  files: string;
  namespace?: string;
  /** Name of the event, for a single file. Taken from the file name if left out. */
  event?: string;
  /** Events in files that hold several, by message name: `{ "OrderCreated": "order.created" }`. */
  messages?: Record<string, string>;
  format?: string;
  owner?: string;
  tags?: string[];
  compatibilityPolicy?: CompatibilityPolicy;
}

export interface Config {
  /** Path of a registry file, or address of a server. */
  registry: string;
  schemas: SourceConfig[];
  /** Folder that relative paths start from. */
  root: string;
  /** Null when there is no configuration file. */
  path: string | null;
}

const problem = (path: string, message: string): EventSchemaError =>
  new EventSchemaError('INVALID_INPUT', `${path}: ${message}`, {
    hint: 'See the configuration reference for the format of this file.',
  });

/** Finds the configuration in this folder or the nearest one above it. */
export async function loadConfig(cwd: string): Promise<Config> {
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    const path = join(folder, CONFIG_FILE);
    let text: string | undefined;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (text !== undefined) return { ...parseConfig(text, path), root: folder, path };
    if (dirname(folder) === folder)
      return { registry: DEFAULT_REGISTRY, schemas: [], root: resolve(cwd), path: null };
  }
}

function parseConfig(text: string, path: string): Pick<Config, 'registry' | 'schemas'> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw problem(path, `this is not valid JSON (${errorMessage(error)})`);
  }
  if (!isPlainObject(value)) throw problem(path, 'expected an object');
  const { registry = DEFAULT_REGISTRY, schemas = [], ...rest } = value;
  const unknown = Object.keys(rest).filter((key) => key !== '$schema');
  if (unknown.length > 0) throw problem(path, `unknown setting "${unknown[0]}"`);
  if (typeof registry !== 'string' || registry === '')
    throw problem(path, '"registry" must be a path or an address');
  if (!Array.isArray(schemas)) throw problem(path, '"schemas" must be a list');
  return { registry, schemas: schemas.map((entry, index) => parseSource(entry, `schemas[${index}]`, path)) };
}

const TEXT_FIELDS = ['files', 'namespace', 'event', 'format', 'owner', 'compatibilityPolicy'];

function parseSource(entry: unknown, at: string, path: string): SourceConfig {
  if (typeof entry === 'string') return { files: entry };
  if (!isPlainObject(entry)) throw problem(path, `${at} must be a path or an object`);
  if (typeof entry.files !== 'string') throw problem(path, `${at}.files is required`);
  for (const [key, value] of Object.entries(entry)) {
    if (TEXT_FIELDS.includes(key)) {
      if (typeof value !== 'string') throw problem(path, `${at}.${key} must be text`);
    } else if (key === 'tags') {
      if (!Array.isArray(value) || value.some((tag) => typeof tag !== 'string'))
        throw problem(path, `${at}.tags must be a list of texts`);
    } else if (key === 'messages') {
      if (!isPlainObject(value) || Object.values(value).some((name) => typeof name !== 'string'))
        throw problem(path, `${at}.messages must map message names to event names`);
    } else throw problem(path, `unknown setting "${at}.${key}"`);
  }
  const policy = entry.compatibilityPolicy as CompatibilityPolicy | undefined;
  if (policy !== undefined && !COMPATIBILITY_POLICIES.includes(policy))
    throw problem(path, `${at}.compatibilityPolicy must be one of ${COMPATIBILITY_POLICIES.join(', ')}`);
  return entry as unknown as SourceConfig;
}

export const isAddress = (registry: string): boolean => /^https?:\/\//.test(registry);
export const absolute = (root: string, path: string): string => (isAbsolute(path) ? path : join(root, path));
