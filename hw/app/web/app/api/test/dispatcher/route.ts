// POST /api/test/dispatcher {"paused": true|false} · DESIGN 7 part 3 · needs ENABLE_TEST_API=1 + X-Test-Key
import { handleTestDispatcher } from '../../../../lib/dispatcher';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleTestDispatcher(req);
}
