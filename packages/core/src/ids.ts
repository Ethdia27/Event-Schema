import { randomFillSync } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
let lastTime = 0;
const entropy = new Uint8Array(16);

/**
 * Creates a prefixed ULID-style identifier: 10 characters of time and 16 of randomness. Identifiers
 * created by one process sort in creation order, which keyset pagination relies on.
 */
export function createId(prefix: string, now = Date.now()): string {
  if (now > lastTime) {
    lastTime = now;
    randomFillSync(entropy);
    for (let i = 0; i < 16; i++) entropy[i]! &= 31;
  } else {
    let i = 15;
    while (i >= 0 && entropy[i] === 31) entropy[i--] = 0;
    if (i >= 0) entropy[i]!++;
  }
  let time = lastTime;
  let head = '';
  for (let i = 0; i < 10; i++) {
    head = ALPHABET[time % 32] + head;
    time = Math.floor(time / 32);
  }
  let tail = '';
  for (const byte of entropy) tail += ALPHABET[byte];
  return `${prefix}_${head}${tail}`;
}
