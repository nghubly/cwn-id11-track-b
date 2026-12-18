// lib/db.ts · PostgreSQL pool + transaction helper + idempotent migration runner
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const g = globalThis as unknown as { __shopsnapPool?: Pool };

// one pool per process (survives Next.js dev hot-reload)
export const pool: Pool =
  g.__shopsnapPool ??
  (g.__shopsnapPool = new Pool({
    connectionString:
      process.env.DATABASE_URL ?? 'postgres://shopsnap:shopsnap@localhost:5432/shopsnap',
    max: Number(process.env.PG_POOL_MAX ?? 20),
  }));

export async function query<T extends QueryResultRow = any>(text: string, params: unknown[] = []) {
  return pool.query<T>(text, params);
}

/** Run fn inside BEGIN/COMMIT; ROLLBACK on any thrown error (e.g. G6 → 429). */
export async function withTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Apply every db/migrations/*.sql in name order. Files are idempotent, so re-running is safe.
 *  An advisory lock keeps concurrent starters from racing. */
export async function migrate(dir = path.join(process.cwd(), 'db', 'migrations')): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const c = await pool.connect();
  try {
    await c.query('SELECT pg_advisory_lock(424242)');
    for (const f of files) await c.query(await readFile(path.join(dir, f), 'utf8'));
  } finally {
    await c.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    c.release();
  }
  return files;
}
