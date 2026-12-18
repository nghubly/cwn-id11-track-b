// GET /api/auth/me · FR-01 · 401 when not logged in
import { getCurrentUser, homeFor } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return Response.json({ user, home: homeFor(user.role) }, { headers: { 'Cache-Control': 'no-store' } });
}
