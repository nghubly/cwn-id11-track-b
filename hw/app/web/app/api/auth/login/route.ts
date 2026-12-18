// POST /api/auth/login · FR-01 · JSON or form body {username, password}
import { NextResponse } from 'next/server';
import { authenticate, createSessionCookie, homeFor, SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  let username = '';
  let password = '';
  try {
    if ((req.headers.get('content-type') ?? '').includes('application/json')) {
      const b = (await req.json()) as { username?: unknown; password?: unknown };
      username = typeof b.username === 'string' ? b.username.trim() : '';
      password = typeof b.password === 'string' ? b.password : '';
    } else {
      const f = await req.formData();
      username = String(f.get('username') ?? '').trim();
      password = String(f.get('password') ?? '');
    }
  } catch {
    return NextResponse.json({ error: 'คำขอไม่ถูกต้อง' }, { status: 400 });
  }
  const user = await authenticate(username, password);
  if (!user) return NextResponse.json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }, { status: 401 });
  const res = NextResponse.json({ user, redirect: homeFor(user.role) });
  res.cookies.set(SESSION_COOKIE, await createSessionCookie(user.id), sessionCookieOptions());
  return res;
}
