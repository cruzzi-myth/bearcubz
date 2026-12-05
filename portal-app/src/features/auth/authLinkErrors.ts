// Pure helpers for the sign-in link round trip. No React, no network: unit-tested directly
// (tests/security/authLinkErrors.test.mjs).
//
// Supabase returns to the portal in one of three shapes:
//   success   #access_token=…&refresh_token=…&type=magiclink      (implicit flow, this app)
//   failure   #error=access_denied&error_code=otp_expired&error_description=…
//   PKCE      ?code=…  /  ?error=…&error_code=…                   (not used today; handled so a config change never dead-ends)
// Nothing here ever returns, logs or stores a token — only a classification and a safe message.

export type AuthLinkFailure =
  | { kind: 'expired'; message: string }       // link used, superseded, or older than its lifetime
  | { kind: 'denied'; message: string }        // provider refused (e.g. signups disabled / not allowed)
  | { kind: 'rate-limited'; message: string }  // too many requests
  | { kind: 'server'; message: string }        // temporary provider failure — a retry is safe
  | { kind: 'unknown'; message: string };

const MESSAGES = {
  expired: 'This sign-in link has expired or has already been used. Each link works once, and only the newest link you were sent is valid. Enter your email below to receive a fresh one.',
  denied: 'This sign-in link could not be accepted. Enter the email address you were invited with to receive a fresh link.',
  'rate-limited': 'Too many sign-in attempts. Please wait a minute, then request one new link and use only the newest email.',
  server: 'Sign-in is temporarily unavailable. Nothing was lost — please try again in a moment.',
  unknown: 'We could not complete sign-in from that link. Enter your email below to receive a fresh one.',
} as const;

function paramsFrom(hash: string, search: string): URLSearchParams {
  const merged = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const fromHash = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  fromHash.forEach((value, key) => merged.set(key, value));
  return merged;
}

/** Returns a classification when the URL carries a sign-in failure, otherwise null. Never echoes provider text. */
export function parseAuthLinkFailure(hash: string, search = ''): AuthLinkFailure | null {
  const params = paramsFrom(hash, search);
  const code = (params.get('error_code') ?? '').toLowerCase();
  const error = (params.get('error') ?? '').toLowerCase();
  if (!code && !error && !params.get('error_description')) return null;
  const description = (params.get('error_description') ?? '').toLowerCase();
  let kind: AuthLinkFailure['kind'] = 'unknown';
  if (code === 'otp_expired' || /expired|invalid|already|used|superseded/.test(description)) kind = 'expired';
  else if (code.includes('rate_limit') || error === 'too_many_requests') kind = 'rate-limited';
  else if (error === 'server_error' || code === 'unexpected_failure') kind = 'server';
  else if (error === 'access_denied' || code.startsWith('signup') || code === 'user_banned') kind = 'denied';
  return { kind, message: MESSAGES[kind] };
}

/** True when this URL is the return leg of a sign-in link (so the page should route onward once authorized). */
export function isSignInReturn(hash: string, search = ''): boolean {
  const params = paramsFrom(hash, search);
  return params.has('access_token') || params.has('code') || params.has('token_hash') || params.get('type') === 'magiclink';
}

// ---- click-through sign-in (token_hash) ---------------------------------------------------------------------------
// A one-time link that Supabase verifies on a plain GET (/auth/v1/verify?token=…) can be spent by anything that fetches the
// URL before the artist does: mail-security scanners, link previews, "safe links" rewriters. The artist then arrives at an
// already-dead link. Pointing the e-mail at THIS page instead (…/portal/?token_hash=…&type=magiclink) fixes that: a GET does
// not consume anything, and the token is verified only when the person presses a button (a scanner never presses it).
export type TokenHashReturn = { tokenHash: string; type: 'magiclink' | 'email' };

/** Reads a click-through return from the URL, or null. The token is validated for shape only here; Supabase verifies it. */
export function parseTokenHashReturn(hash: string, search = ''): TokenHashReturn | null {
  const params = paramsFrom(hash, search);
  const tokenHash = params.get('token_hash') ?? '';
  const type = params.get('type') ?? '';
  if (!/^[0-9A-Za-z_-]{16,200}$/.test(tokenHash)) return null;
  if (type !== 'magiclink' && type !== 'email') return null;
  return { tokenHash, type };
}

// ---- intended-destination preservation -------------------------------------------------------------------------
// Only same-app, known portal paths can be remembered. Anything else (absolute URLs, protocol-relative //host, javascript:,
// backslashes, encoded tricks, the entrance itself) is dropped, so a crafted value can never become an open redirect.
const ALLOWED_RETURN_PATTERNS: RegExp[] = [
  /^\/artist$/,
  /^\/dashboard$/,
  /^\/admin$/,
  /^\/signal-control(\/(library|sets|engine))?$/,
  /^\/chambers\/(listening|proposals|visuals|transmission)$/,
  /^\/collaboration\/[0-9a-f-]{36}\/(listen|proposal|visuals|respond)$/i,
];

export function safeReturnTo(candidate: unknown): string | null {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 200) return null;
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\') || [...candidate].some((ch) => ch.charCodeAt(0) < 32)) return null;
  let decoded = candidate;
  try { decoded = decodeURIComponent(candidate); } catch { return null; }
  if (decoded !== candidate && !decoded.startsWith('/')) return null;
  const path = candidate.split(/[?#]/)[0];
  return ALLOWED_RETURN_PATTERNS.some((p) => p.test(path)) ? path : null;
}

const RETURN_KEY = 'sp.returnTo';
/** A remembered destination is only meaningful for the person who just bounced off the wall, a few minutes ago. */
export const RETURN_TTL_MS = 30 * 60_000;

export function rememberReturnTo(path: string, nowMs: number = Date.now()): void {
  const safe = safeReturnTo(path);
  if (!safe) return;
  try { window.sessionStorage.setItem(RETURN_KEY, `${nowMs}|${safe}`); } catch { /* storage may be blocked; the default landing still works */ }
}

/** Forgets any remembered destination (explicit sign-out must never hand the next person the last person's page). */
export function clearReturnTo(): void {
  try { window.sessionStorage.removeItem(RETURN_KEY); } catch { /* nothing to clear */ }
}

/** Reads and clears the remembered destination. Stale or tampered values are dropped; authorization is still enforced at the destination. */
export function consumeReturnTo(nowMs: number = Date.now()): string | null {
  try {
    const value = window.sessionStorage.getItem(RETURN_KEY);
    window.sessionStorage.removeItem(RETURN_KEY);
    if (!value) return null;
    const cut = value.indexOf('|');
    if (cut < 1) return null;
    const at = Number(value.slice(0, cut));
    if (!Number.isFinite(at) || nowMs - at > RETURN_TTL_MS || at - nowMs > 60_000) return null;
    return safeReturnTo(value.slice(cut + 1));
  } catch {
    return null;
  }
}

/** Embedded e-mail-app browsers and private modes can block storage, in which case no session could ever persist. */
export function storageUsable(): boolean {
  try {
    const probe = '__sp_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}
