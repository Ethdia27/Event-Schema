import type { Readable, Writable } from 'node:stream';
import { COMPATIBILITY_POLICIES } from '@eventschema/core';
import { type Command, InvalidArgumentError, Option } from 'commander';
import { type Backend, openBackend } from './backend.js';
import { type Config, loadConfig } from './config.js';
import { Output } from './output.js';

export interface Environment {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: Readable;
  stdout: Pick<Writable, 'write'> & { isTTY?: boolean };
  stderr: Pick<Writable, 'write'> & { isTTY?: boolean };
}

export interface CommonFlags {
  json?: boolean;
  registry?: string;
  base?: string;
}

/** What a command works with. */
export interface Context {
  environment: Environment;
  config: Config;
  out: Output;
  open(): Promise<Backend>;
}

/** Ends the command with exit code 1. The command has already said why. */
export class CheckFailed extends Error {}

export async function createContext(environment: Environment, flags: CommonFlags): Promise<Context> {
  const config = await loadConfig(environment.cwd);
  const { stdout, env } = environment;
  return {
    environment,
    config,
    out: new Output({ stdout, env, json: flags.json === true }),
    open: () => openBackend({ config, registry: flags.registry, base: flags.base, env }),
  };
}

/** Options that every command understands. */
export function common(command: Command): Command {
  return command
    .option('--json', 'print the result as JSON')
    .option('--registry <path|url>', 'registry file or server to use');
}

export function wholeNumber(value: string): number {
  const number = Number(value.replace(/^v/, ''));
  if (!Number.isInteger(number) || number < 1)
    throw new InvalidArgumentError('Expected a version number such as 3.');
  return number;
}
export const collect = (value: string, previous: string[] = []): string[] => [
  ...previous,
  ...value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean),
];
export const policyOption = (): Option =>
  new Option('--policy <policy>', 'compatibility policy').choices([...COMPATIBILITY_POLICIES]);
