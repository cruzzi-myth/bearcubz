// Pure policy logic for the administrator-triggered invitation send
// (Invitation Phase 01). No Deno/Supabase APIs, so it is unit-tested
// directly (portal-app/tests/security/invitationPolicy.test.mjs).

// The approved recipients are personal data. They are NEVER written in this repository: they come from the
// function secret named below. This repository is public.

export interface Phase01Recipient {
  /** Stable handle the Command Center sends back to choose a recipient. */
  key: string;
  email: string;
  collaborationId: string;
  artistName: string;
  collaborationTitle: string;
  /** SHA-256 of a proposal that must have been replaced (by a clean, approved one) before this invitation
   * may be sent; null when there is no such condition. */
  supersededProposalSha256: string | null;
}

export const ALLOWLIST_ENV = 'PORTAL_INVITATION_ALLOWLIST';
export const MAX_RECIPIENTS = 20;
const MAX_ALLOWLIST_CHARS = 16_000;

export type AllowlistResult = { ok: true; recipients: Phase01Recipient[] } | { ok: false; reason: 'NOT_SET' | 'INVALID' };

const KEY = /^[a-z0-9-]{1,32}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const label = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null);

function parseRecipient(raw: unknown): Phase01Recipient | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const key = typeof r.key === 'string' && KEY.test(r.key) ? r.key : null;
  const email = typeof r.email === 'string' && r.email.length <= 254 && EMAIL.test(r.email.trim()) ? r.email.trim().toLowerCase() : null;
  const collaborationId = typeof r.collaborationId === 'string' && UUID.test(r.collaborationId) ? r.collaborationId : null;
  const artistName = label(r.artistName, 80);
  const collaborationTitle = label(r.collaborationTitle, 120);
  // A condition that is present but unreadable must not turn into "no condition".
  const hash = r.supersededProposalSha256 ?? null;
  if (hash !== null && !(typeof hash === 'string' && SHA256.test(hash))) return null;
  if (!key || !email || !collaborationId || !artistName || !collaborationTitle) return null;
  return { key, email, collaborationId, artistName, collaborationTitle, supersededProposalSha256: hash as string | null };
}

/** Reads the secret. Fails closed: if anything at all is wrong, nobody is approved. Never echoes a value. */
export function parseRecipientAllowlist(raw: string | null | undefined): AllowlistResult {
  if (!raw || !raw.trim()) return { ok: false, reason: 'NOT_SET' };
  const invalid = { ok: false, reason: 'INVALID' } as const;
  if (raw.length > MAX_ALLOWLIST_CHARS) return invalid;
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return invalid; }
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_RECIPIENTS) return invalid;
  const recipients: Phase01Recipient[] = [];
  for (const entry of list) {
    const recipient = parseRecipient(entry);
    if (!recipient || recipients.some((x) => x.key === recipient.key)) return invalid;
    recipients.push(recipient);
  }
  return { ok: true, recipients };
}

export const BYPASS_ENV = 'PORTAL_INVITATION_POLICY_DISABLED';
const BYPASS_HOSTS = ['gcbonlvbgyhsgfayvlvz.supabase.co', 'localhost', '127.0.0.1'];

/** The test-only bypass (mail any address) is honoured only on the development project or a local stack. Anywhere
 * else — production, or any address this code does not recognise — it is ignored even when the setting is on. */
export function testBypassAllowed(setting: string | undefined, supabaseUrl: string): boolean {
  if (setting !== 'true') return false;
  try {
    return BYPASS_HOSTS.includes(new URL(supabaseUrl).hostname);
  } catch {
    return false;
  }
}

/** Exact (email, collaboration) pairs, never a pattern. */
export function findPhase01Recipient(recipients: readonly Phase01Recipient[], email: string, collaborationId: string): Phase01Recipient | null {
  const e = email.trim().toLowerCase();
  return recipients.find((r) => r.email === e && r.collaborationId === collaborationId) ?? null;
}

export function findPhase01RecipientByKey(recipients: readonly Phase01Recipient[], key: string): Phase01Recipient | null {
  return recipients.find((r) => r.key === key) ?? null;
}

export interface ProposalAssetRow {
  asset_type: string;
  is_active: boolean;
  upload_status: string;
  security_status: string;
  security_review_status: string | null;
  file_sha256: string | null;
}

/** True only when the collaboration has a ready, clean, security-
 * approved, active proposal PDF whose hash differs from the superseded
 * one, and the superseded file is no longer an active proposal. */
export function revisedProposalReady(superseded: string | null, assets: ProposalAssetRow[]): boolean {
  if (!superseded) return true;
  const proposals = assets.filter((a) => a.asset_type === 'proposal_pdf' && a.is_active);
  if (proposals.some((a) => a.file_sha256 === superseded)) return false;
  return proposals.some(
    (a) =>
      a.file_sha256 !== null &&
      a.file_sha256 !== superseded &&
      a.upload_status === 'ready' &&
      a.security_status === 'clean' &&
      a.security_review_status === 'approved',
  );
}

export type EmailFailureCode = 'EMAIL_RATE_LIMITED' | 'SMTP_NOT_CONFIGURED' | 'SMTP_REJECTED' | 'EMAIL_SEND_FAILED';

/** Maps a Supabase Auth error to an actionable, non-leaky category. */
export function classifyEmailError(error: { message?: string; code?: string; status?: number } | null | undefined): {
  code: EmailFailureCode;
  message: string;
} {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`.toLowerCase();
  if (text.includes('over_email_send_rate_limit') || text.includes('rate limit')) {
    return {
      code: 'EMAIL_RATE_LIMITED',
      message:
        "Supabase's email rate limit was reached. Configure custom SMTP (Authentication → Emails → SMTP Settings) and raise 'Emails sent per hour' (Authentication → Rate Limits), then retry. The limit was not bypassed.",
    };
  }
  if (text.includes('not authorized') || (text.includes('smtp') && text.includes('not'))) {
    return {
      code: 'SMTP_NOT_CONFIGURED',
      message:
        "Custom SMTP is not configured: Supabase's built-in mail service only sends to project team members. Enable custom SMTP in Authentication → Emails → SMTP Settings, then retry.",
    };
  }
  if (text.includes('error sending') || text.includes('smtp') || text.includes('unexpected_failure')) {
    return {
      code: 'SMTP_REJECTED',
      message: 'The configured mail provider rejected or failed to send the message. Check the SMTP credentials and sender domain in Authentication → Emails → SMTP Settings.',
    };
  }
  return { code: 'EMAIL_SEND_FAILED', message: 'The email could not be sent. See the project Auth logs for detail.' };
}

export type SendGate = 'allow' | 'in-flight' | 'recently-sent';
const IN_FLIGHT_MS = 2 * 60_000;
const RECENT_SENT_MS = 15 * 60_000;

/** Duplicate-send prevention based on the most recent audited attempt. */
export function sendCooldownDecision(last: { status: string; atMs: number } | null, nowMs: number): SendGate {
  if (!last) return 'allow';
  const age = nowMs - last.atMs;
  if (last.status === 'requested' && age < IN_FLIGHT_MS) return 'in-flight';
  if (last.status === 'sent' && age < RECENT_SENT_MS) return 'recently-sent';
  return 'allow';
}
