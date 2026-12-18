// GET /api/report?date=YYYY-MM-DD · FR-08 · reviewer only
import { isAuthError, requireExactRole } from '@/lib/auth';
import { buildReport, parseDate, todayBangkok } from '@/lib/report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const user = await requireExactRole('reviewer');
  if (isAuthError(user)) return user;
  const raw = new URL(req.url).searchParams.get('date');
  const date = raw ? parseDate(raw) : todayBangkok();
  if (!date) return Response.json({ error: 'date ต้องเป็น YYYY-MM-DD' }, { status: 400 });
  return Response.json({ date, rows: await buildReport(date) }, { headers: { 'Cache-Control': 'no-store' } });
}
