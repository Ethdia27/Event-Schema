import { type ErrorCode, EventSchemaError, errorMessage } from '@eventschema/core';
import { Command, CommanderError } from 'commander';
import { governanceCommands } from './commands/governance.js';
import { schemaCommands } from './commands/schemas.js';
import { serviceCommands } from './commands/services.js';
import { validateCommand } from './commands/validate.js';
import { CheckFailed, type Environment } from './context.js';
import { Output, style } from './output.js';

export const VERSION = '0.1.0';

/** Exit codes: a check that failed is something else than a mistake in the command or a registry that is away. */
export const EXIT = { ok: 0, failed: 1, usage: 2, unavailable: 3 } as const;

const UNAVAILABLE = new Set<ErrorCode>([
  'UNAVAILABLE',
  'INTERNAL',
  'RATE_LIMITED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
]);
const REFUSED = new Set<ErrorCode>(['COMPATIBILITY_VIOLATION', 'GOVERNANCE_VIOLATION']);

/** Runs one command and returns its exit code. Touches nothing but the given environment. */
export async function run(args: readonly string[], environment: Environment): Promise<number> {
  const { stdout, stderr, env } = environment;
  const program = new Command('eventschema')
    .description('Register, validate and compare event schemas, and find out whom a change affects.')
    .version(VERSION)
    .exitOverride()
    .enablePositionalOptions()
    .showSuggestionAfterError()
    .configureOutput({ writeOut: (text) => stdout.write(text), writeErr: (text) => stderr.write(text) })
    .addHelpText(
      'after',
      '\nEnvironment:\n  EVENTSCHEMA_URL      server to use instead of the registry in the configuration\n  EVENTSCHEMA_API_KEY  API key for a server\n\nExit codes: 0 success, 1 a check failed, 2 wrong use, 3 the registry is not available.',
    );
  schemaCommands(program, environment);
  validateCommand(program, environment);
  serviceCommands(program, environment);
  governanceCommands(program, environment);
  inheritSettings(program);
  try {
    await program.parseAsync([...args], { from: 'user' });
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CheckFailed) return EXIT.failed;
    // Commander has printed its message already.
    if (error instanceof CommanderError) return error.exitCode === 0 ? EXIT.ok : EXIT.usage;
    const isJson = args.includes('--json');
    const { code, message, details, hint } =
      error instanceof EventSchemaError
        ? error
        : { code: 'INTERNAL' as const, message: errorMessage(error), details: undefined, hint: undefined };
    new Output({ stdout, env, json: isJson }).data({
      error: { code, message, details: details ?? null, hint: hint ?? null },
    });
    const text = new Output({ stdout: stderr, env, json: false });
    text.line(`${style('Error:', 'red')} ${message}`);
    if (hint) text.line(hint);
    if (env.EVENTSCHEMA_DEBUG && error instanceof Error && error.stack) text.line(error.stack);
    if (REFUSED.has(code)) return EXIT.failed;
    return UNAVAILABLE.has(code) ? EXIT.unavailable : EXIT.usage;
  }
}

/** Subcommands do not take over these settings by themselves when they are created before them. */
function inheritSettings(command: Command): void {
  for (const child of command.commands) {
    child.copyInheritedSettings(command);
    inheritSettings(child);
  }
}
