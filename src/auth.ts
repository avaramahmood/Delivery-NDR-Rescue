// Ops-console auth with three roles (RBAC): viewer (ops head: read + metrics), agent (desk: take over,
// message, act), admin (agent + override an existing booking + manual poll).
// Stateless HMAC-signed bearer tokens; passwords come from env (published as test logins for the pilot).
// Silent failure: an empty password env var. That role is then disabled instead of accepting an empty password.
import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import type { Role } from './schemas.ts';

const RANK: Record<Role, number> = { viewer: 1, agent: 2, admin: 3 };
const TTL_MS = 12 * 60 * 60 * 1000;

export type Session = { role: Role; user: string; exp: number };

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const sign = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('base64url');

export function issueToken(secret: string, role: Role, user: string, now = Date.now()): string {
  const body = b64(JSON.stringify({ role, user, exp: now + TTL_MS } satisfies Session));
  return `${body}.${sign(secret, body)}`;
}

export function verifyToken(secret: string, token: string | undefined, now = Date.now()): Session | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = sign(secret, body);
  if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
    return s.exp > now && s.role in RANK ? s : null;
  } catch {
    return null;
  }
}

export function checkPassword(configured: string, given: string): boolean {
  if (!configured) return false;
  const a = createHash('sha256').update(configured).digest();
  const b = createHash('sha256').update(given).digest();
  return timingSafeEqual(a, b);
}

export function hasRole(session: Session | null, min: Role): boolean {
  return !!session && RANK[session.role] >= RANK[min];
}
