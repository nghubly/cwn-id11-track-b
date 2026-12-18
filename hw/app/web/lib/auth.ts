// Authentication helpers for the ShopSnap web app.
// Sessions are stateless, signed cookies; user records remain authoritative in PostgreSQL.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { forbidden, redirect } from 'next/navigation';
import { query } from './db';

export const SESSION_COOKIE = 'shopsnap_session';
const SESSION_SECONDS = 60 * 60 * 12;
const ROLE_ORDER = { submitter: 1, reviewer: 2, admin: 3 } as const;
export type Role = keyof typeof ROLE_ORDER;
export type AuthUser = { id: number; username: string; role: Role; unit: string | null };
type SessionPayload = { uid: number; exp: number };

// Generate once per server process when no secret is configured. This invalidates
// sessions on restart, which is safer than falling back to a predictable secret.
const globalAuth = globalThis as typeof globalThis & { __shopsnapSessionSecret?: string };
function sessionSecret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured) return configured;
  return (globalAuth.__shopsnapSessionSecret ??= randomBytes(32).toString('base64url'));
}

function sign(value: string): string {
  return createHmac('sha256', sessionSecret()).update(value).digest('base64url');
}

function makeToken(payload: SessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

function readToken(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(body));
  const supplied = Buffer.from(signature);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (!Number.isSafeInteger(value.uid) || (value.uid ?? 0) < 1 ||
        !Number.isSafeInteger(value.exp) || (value.exp ?? 0) <= Math.floor(Date.now() / 1000)) return null;
    return { uid: value.uid!, exp: value.exp! };
  } catch {
    return null;
  }
}

export async function createSessionCookie(userId: number): Promise<string> {
  return makeToken({ uid: userId, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS });
}

/** Current user based on the signed cookie and a fresh DB lookup. */
export async function getCurrentUser(): Promise<AuthUser | null> {
  const jar = await cookies();
  const payload = readToken(jar.get(SESSION_COOKIE)?.value);
  if (!payload) return null;
  const result = await query<AuthUser>(
    'SELECT id, username, role, unit FROM users WHERE id = $1', [payload.uid],
  );
  const user = result.rows[0];
  if (!user || !(user.role in ROLE_ORDER)) return null;
  return user;
}

/** Validate login credentials and return the public user fields. */
export async function authenticate(username: string, password: string): Promise<AuthUser | null> {
  if (!username || !password) return null;
  const result = await query<AuthUser & { password_hash: string }>(
    'SELECT id, username, role, unit, password_hash FROM users WHERE username = $1', [username],
  );
  const user = result.rows[0];
  if (!user) return null;
  const { verifyPassword } = await import('../db/seed');
  try {
    if (!verifyPassword(password, user.password_hash)) return null;
  } catch {
    return null;
  }
  const { password_hash: _passwordHash, ...publicUser } = user;
  return publicUser;
}

/** Cookie attributes shared by POST login and logout route handlers. */
export function sessionCookieOptions(maxAge = SESSION_SECONDS) {
  return {
    httpOnly: true,
    // The mock stack is served over plain http (127.0.0.1:3430), so Secure is opt-in.
    secure: process.env.COOKIE_SECURE === '1',
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

/** Role check for APIs. Returns the user or a ready-to-return 401/403 response. */
export async function requireRole(
  allowed?: Role | readonly Role[],
): Promise<AuthUser | Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (allowed) {
    const roles: readonly Role[] = typeof allowed === 'string' ? [allowed] : allowed;
    if (!roles.some((role) => ROLE_ORDER[user.role] >= ROLE_ORDER[role])) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }
  }
  return user;
}

/** Exact-role check for APIs (G12 is not a ladder: admin may only use /telemetry). */
export async function requireExactRole(...allowed: Role[]): Promise<AuthUser | Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (!allowed.includes(user.role)) return Response.json({ error: 'Forbidden' }, { status: 403 });
  return user;
}

/** Page guard: not logged in → /login · wrong role → HTTP 403 (forbidden()). */
export async function requirePageRole(...allowed: Role[]): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!allowed.includes(user.role)) forbidden();
  return user;
}

/** Landing page per role after login (FR-01). */
export function homeFor(role: Role): string {
  return role === 'submitter' ? '/submit' : role === 'reviewer' ? '/results' : '/telemetry';
}

export function isAuthError(value: AuthUser | Response): value is Response {
  return value instanceof Response;
}

/** Values displayed in the shared page header's build-stamp. */
export function getBuildStamp() {
  const commit = (process.env.GIT_COMMIT ?? process.env.VERCEL_GIT_COMMIT_SHA ?? 'unknown').slice(0, 7);
  return {
    studentTag: process.env.STUDENT_TAG ?? '',
    aiMode: process.env.AI_MODE ?? 'mock',
    commit,
    utc: new Date().toISOString(),
    vastInstanceId: process.env.VAST_INSTANCE_ID ?? '',
  };
}
