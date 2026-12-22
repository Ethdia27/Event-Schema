import { createHash, randomBytes } from 'node:crypto';

/** API keys look like `es_live_<43 characters>`. The fixed start lets secret scanners find leaked keys. */
export function createSecret(): { secret: string; prefix: string } {
  const secret = `es_live_${randomBytes(32).toString('base64url')}`;
  return { secret, prefix: secret.slice(0, 14) };
}

/**
 * Keys carry 256 random bits, so one round of SHA-256 is enough: there is nothing to guess, and the
 * lookup by hash does not reveal through timing how much of a key was right.
 */
export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');
