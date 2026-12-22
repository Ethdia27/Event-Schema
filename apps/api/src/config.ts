import { readFileSync } from 'node:fs';
import { z } from 'zod';

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true');
const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const Environment = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must start with postgres://'),
  DATABASE_POOL_SIZE: integer(10, 1, 500),
  /** Enables TLS and checks the certificate of the server. */
  DATABASE_SSL: flag(false),
  MIGRATE_ON_START: flag(false),
  REDIS_URL: z
    .string()
    .regex(/^rediss?:\/\//, 'must start with redis://')
    .optional(),
  HOST: z.string().default('0.0.0.0'),
  PORT: integer(8080, 0, 65535),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  RATE_LIMIT_PER_MINUTE: integer(1200, 1, 10_000_000),
  FAILED_AUTH_PER_MINUTE: integer(30, 1, 1_000_000),
  BODY_LIMIT_BYTES: integer(2_097_152, 1024, 104_857_600),
  /** Number of proxies in front of the API, so that client addresses are read from X-Forwarded-For. */
  TRUSTED_PROXIES: integer(0, 0, 10),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  DASHBOARD_DIR: z.string().optional(),
  SHUTDOWN_TIMEOUT_MS: integer(15_000, 0, 600_000),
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
