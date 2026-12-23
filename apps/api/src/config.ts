import { readFileSync } from 'node:fs';
import { z } from 'zod';

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true');
const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

/** Every setting of the server. The configuration reference is generated from the descriptions. */
export const Environment = z.object({
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'must start with postgres://')
    .describe(
      'Address of the PostgreSQL database. Use a role that is not a superuser: row-level security does not apply to those.',
    ),
  DATABASE_POOL_SIZE: integer(10, 1, 500).describe('Most connections that one process opens.'),
  DATABASE_SSL: flag(false).describe('Connect with TLS and check the certificate of the server.'),
  MIGRATE_ON_START: flag(false).describe(
    'Bring the database up to date before listening. Several processes may start at once.',
  ),
  REDIS_URL: z
    .string()
    .regex(/^rediss?:\/\//, 'must start with redis://')
    .optional()
    .describe('Shares rate limits between processes. Without it, every process counts for itself.'),
  HOST: z.string().default('0.0.0.0').describe('Address to listen on.'),
  PORT: integer(8080, 0, 65535).describe('Port to listen on.'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info')
    .describe('Least severe messages to log. Logs are JSON, one object per line, on standard output.'),
  RATE_LIMIT_PER_MINUTE: integer(1200, 1, 10_000_000).describe('Requests per minute and API key.'),
  FAILED_AUTH_PER_MINUTE: integer(30, 1, 1_000_000).describe(
    'Failed sign-ins per minute and client address before further ones are refused.',
  ),
  BODY_LIMIT_BYTES: integer(2_097_152, 1024, 104_857_600).describe(
    'Largest request body. Streams of payloads are not affected.',
  ),
  TRUSTED_PROXIES: integer(0, 0, 10).describe(
    'Number of proxies in front of the API, so that client addresses are read from X-Forwarded-For.',
  ),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .describe('Origins of web pages that may call the API, separated by commas. None by default.'),
  DASHBOARD_DIR: z
    .string()
    .optional()
    .describe(
      'Folder with the built dashboard. The Docker image sets it. Without it, only the API is served.',
    ),
  SHUTDOWN_TIMEOUT_MS: integer(15_000, 0, 600_000).describe(
    'How long running requests may take to finish after SIGTERM.',
  ),
});
export type Config = z.infer<typeof Environment>;

/**
 * Reads the configuration from environment variables. `NAME_FILE` names a file that holds the value of
 * `NAME`, which is how container platforms hand over secrets.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const values: Record<string, string> = {};
  for (const name of Object.keys(Environment.shape)) {
    const file = env[`${name}_FILE`];
    const value = file ? readFileSync(file, 'utf8').trim() : env[name];
    if (value !== undefined && value !== '') values[name] = value;
  }
  const result = Environment.safeParse(values);
  if (result.success) return result.data;
  // Values are left out on purpose: they may be secrets.
  const problems = result.error.issues.map(
    (issue) =>
      `  ${issue.path.join('.')}: ${values[String(issue.path[0])] === undefined ? 'is required' : issue.message}`,
  );
  throw new Error(`The configuration is not valid:\n${problems.join('\n')}`);
}
