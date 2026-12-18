// GET /api/report.csv?date=YYYY-MM-DD · G11 · reviewer only · attachment download
import { isAuthError, requireExactRole } from '@/lib/auth';
import { buildReport, parseDate, toCsv, todayBangkok } from '@/lib/report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const user = await requireExactRole('reviewer');
  if (isAuthError(user)) return user;
  const raw = new URL(req.url).searchParams.get('date');
  const date = raw ? parseDate(raw) : todayBangkok();
  if (!date) return Response.json({ error: 'date ต้องเป็น YYYY-MM-DD' }, { status: 400 });
  return new Response(toCsv(await buildReport(date)), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="report-${date}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
