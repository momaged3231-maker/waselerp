import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing (scrypt — no native dependency, salted per user).
 *
 * Lives in its own module so both the tenant registry (platform users) and the
 * security guard can use it without an import cycle.
 */
export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

/**
 * F7 — passwords that have been published in this repository (README, seed
 * data, docs) or are trivially guessable. They are refused when a user picks
 * a password for themselves, and the seed no longer sets one of them.
 */
export const PUBLISHED_PASSWORDS = new Set([
  'admin123', 'admin', 'password', '12345678', 'wasel123', 'changeme',
]);

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const expected = Buffer.from(hash, 'hex');
  const actual = scryptSync(password, salt, 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
