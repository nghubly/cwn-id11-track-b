// POST /api/test/reset · DESIGN 7 part 3 · needs ENABLE_TEST_API=1 + X-Test-Key (logic in lib/dispatcher.ts)
import { handleTestReset } from '../../../../lib/dispatcher';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleTestReset(req);
}
