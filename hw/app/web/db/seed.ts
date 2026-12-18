// db/seed.ts · test accounts (DESIGN §7 part 2) · only when AI_MODE=mock
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { pool } from '../lib/db';

export const TEST_PASSWORD = 'Hw-test-pass';

export const SEED_USERS = [
  { username: 'staff1', role: 'submitter', unit: 'U1' },
  { username: 'staff2', role: 'submitter', unit: 'U2' },
  { username: 'reviewer1', role: 'reviewer', unit: null },
  { username: 'admin1', role: 'admin', unit: null },
] as const;

const N = 16384, R = 8, P = 1, KEYLEN = 64;

/** Format: scrypt$N$r$p$saltB64$hashB64 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const got = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p),
  });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Insert the 4 test accounts if missing (idempotent). No-op unless AI_MODE=mock. */
export async function seed(): Promise<number> {
  if ((process.env.AI_MODE ?? 'mock') !== 'mock') return 0;
  let created = 0;
  for (const u of SEED_USERS) {
    const r = await pool.query(
      `INSERT INTO users (username, password_hash, role, unit)
       VALUES ($1, $2, $3, $4) ON CONFLICT (username) DO NOTHING`,
      [u.username, hashPassword(TEST_PASSWORD), u.role, u.unit],
    );
    created += r.rowCount ?? 0;
  }
  return created;
}
