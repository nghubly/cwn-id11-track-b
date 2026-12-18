// POST /api/items/{id}/override · FR-07 · G8 · reviewer only · append-only history, original_status unchanged
import { isAuthError, requireExactRole } from '@/lib/auth';
import { withTx } from '@/lib/db';
import { validateOverride } from '@/lib/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINAL = ['OK', 'WARN', 'ALERT', 'INVALID', 'ERROR'];

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireExactRole('reviewer');
  if (isAuthError(user)) return user;
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return Response.json({ error: 'ไม่พบรายการ' }, { status: 404 });

  let body: { status?: unknown; reason?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'ต้องส่ง JSON {"status","reason"}' }, { status: 400 });
  }
  const check = validateOverride(body.status, body.reason);
  if (!check.ok) return Response.json({ error: check.error, rule: 'G8' }, { status: 400 });

  const out = await withTx(async (c) => {
    const { rows } = await c.query<{ status: string }>('SELECT status FROM items WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) return { code: 404, body: { error: 'ไม่พบรายการ' } };
    if (!FINAL.includes(rows[0].status)) return { code: 409, body: { error: 'รายการยังไม่ได้สถานะสุดท้าย' } };
    await c.query(
      'INSERT INTO overrides (item_id, reviewer_id, old_status, new_status, reason) VALUES ($1, $2, $3, $4, $5)',
      [id, user.id, rows[0].status, check.status, check.reason],
    );
    await c.query('UPDATE items SET status = $2 WHERE id = $1', [id, check.status]);
    return { code: 200, body: { id, old_status: rows[0].status, status: check.status } };
  });
  return Response.json(out.body, { status: out.code });
}
