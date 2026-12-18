// GET /api/health · FR-11 · 200 {"status":"ok"} when web + DB are ready (migrations applied)
import { query } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    await query('SELECT 1 FROM dispatch_state WHERE id = 1');
    return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'error' }, { status: 503 });
  }
}
