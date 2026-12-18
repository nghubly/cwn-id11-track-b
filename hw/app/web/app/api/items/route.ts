// GET /api/items · FR-06 · submitter = own unit · reviewer = all units · newest first · no raw / file_path
import { isAuthError, requireExactRole } from '@/lib/auth';
import { query } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COLS = `id, item_name, unit, urgent, status, original_status, seq::text AS seq, attempts, upstream, request_id,
  category, gender, colour, conf_pct, desc_len, description, width, height, file_bytes, error, created_at, finished_at`;

export async function GET(): Promise<Response> {
  const user = await requireExactRole('submitter', 'reviewer');
  if (isAuthError(user)) return user;
  const { rows } = user.role === 'reviewer'
    ? await query(`SELECT ${COLS} FROM items ORDER BY recv_no DESC`)
    : await query(`SELECT ${COLS} FROM items WHERE unit = $1 ORDER BY recv_no DESC`, [user.unit]);
  return Response.json({ items: rows }, { headers: { 'Cache-Control': 'no-store' } });
}
