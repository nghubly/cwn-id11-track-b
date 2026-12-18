// GET /api/telemetry · FR-09 · admin only
import { isAuthError, requireExactRole } from '@/lib/auth';
import { getTelemetry } from '@/lib/telemetry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const user = await requireExactRole('admin');
  if (isAuthError(user)) return user;
  return Response.json(await getTelemetry(), { headers: { 'Cache-Control': 'no-store' } });
}
