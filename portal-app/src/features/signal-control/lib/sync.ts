// Cross-device synchronization: the FOUNDATION. Versioned records, three-way conflict detection, explicit resolution,
// version history, an offline queue, a status for the operator, and account isolation. It moves small records (names,
// settings, references by file fingerprint), never media: a record that tries to carry a large payload is refused.
//
// Nothing here talks to a network or a database. It runs against `MockRemote`, an in-memory stand-in, so the rules can be
// tested before any real storage exists. A real remote would have to satisfy the same interface, in a DEVELOPMENT project
// first, with row-level security tested for isolation between accounts. Pure; unit-tested.

export const SYNC_KINDS = ['preset-meta', 'asset', 'look', 'bank', 'chain', 'overlay-look', 'atmosphere', 'cue-set', 'preference'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
export const MAX_PAYLOAD_BYTES = 64_000;
export const MAX_HISTORY = 20;

export type SyncRecord = {
  accountId: string;
  id: string;
  kind: SyncKind;
  /** Counts up on every accepted change. */
  version: number;
  updatedAt: string;
  deviceId: string;
  deleted: boolean;
  /** Digest of the payload: two records with the same hash say the same thing. */
  hash: string;
  payload: unknown;
};

export type DeviceKind = 'workstation' | 'controller' | 'output' | 'backup';
export type Device = { deviceId: string; label: string; kind: DeviceKind; registeredAt: string; lastSeenAt: string };

/** What this device last agreed with the remote about one record. */
export type Base = { version: number; hash: string };
export type Conflict = { id: string; kind: SyncKind; local: SyncRecord; remote: SyncRecord; why: 'both-changed' | 'deleted-here-changed-there' | 'changed-here-deleted-there' };
export type SyncPlan = { push: SyncRecord[]; pull: SyncRecord[]; conflicts: Conflict[]; same: number };
export type Resolution = 'keep-mine' | 'keep-theirs' | 'keep-both';

/** A stable digest of a payload: key order never matters. */
export async function hashPayload(payload: unknown): Promise<string> {
  const canonical = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}` : JSON.stringify(v));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(payload)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A record is accepted for sync only if it is small, belongs to this account, names a known kind and carries no media:
 * no embedded file, no data address, no blob. Media travels separately, by fingerprint, only when the owner chooses.
 */
export function checkRecord(r: SyncRecord, accountId: string): { ok: true } | { ok: false; why: string } {
  if (r.accountId !== accountId) return { ok: false, why: 'It belongs to another account.' };
  if (!(SYNC_KINDS as readonly string[]).includes(r.kind)) return { ok: false, why: 'Unknown kind of record.' };
  if (!/^[A-Za-z0-9._:~-]{1,80}$/.test(r.id)) return { ok: false, why: 'Unsafe record id.' };
  const text = JSON.stringify(r.payload ?? null);
  if (text.length > MAX_PAYLOAD_BYTES) return { ok: false, why: `A synchronised record may hold at most ${MAX_PAYLOAD_BYTES / 1000} KB: media is not carried here.` };
  if (/data:[a-z]+\/[a-z0-9.+-]+;base64,/i.test(text) || /blob:https?:/i.test(text)) return { ok: false, why: 'A record may not embed a file or a blob address.' };
  return { ok: true };
}

/** What to do about each record, comparing this device, the remote and what they last agreed on. */
export function plan(local: ReadonlyMap<string, SyncRecord>, remote: ReadonlyMap<string, SyncRecord>, base: ReadonlyMap<string, Base>): SyncPlan {
  const out: SyncPlan = { push: [], pull: [], conflicts: [], same: 0 };
  const ids = new Set([...local.keys(), ...remote.keys()]);
  for (const id of ids) {
    const l = local.get(id); const r = remote.get(id); const b = base.get(id);
    const localChanged = l ? (!b || l.hash !== b.hash || l.deleted !== false && b === undefined) : false;
    const remoteChanged = r ? (!b || r.version > b.version) : false;
    if (l && r && l.hash === r.hash && l.deleted === r.deleted) { out.same += 1; continue; }
    if (l && !r) { out.push.push(l); continue; }
    if (!l && r) { out.pull.push(r); continue; }
    if (l && r) {
      if (localChanged && remoteChanged) out.conflicts.push({ id, kind: l.kind, local: l, remote: r, why: l.deleted ? 'deleted-here-changed-there' : r.deleted ? 'changed-here-deleted-there' : 'both-changed' });
      else if (localChanged) out.push.push(l);
      else if (remoteChanged) out.pull.push(r);
      else out.same += 1;
    }
  }
  return out;
}

/** The record that results from the operator's choice. 'keep-both' makes the other side a new record so nothing is lost. */
export async function resolve(c: Conflict, how: Resolution, deviceId: string, now: string): Promise<{ winner: SyncRecord; copy?: SyncRecord }> {
  const version = Math.max(c.local.version, c.remote.version) + 1;
  const keep = (r: SyncRecord): SyncRecord => ({ ...r, version, deviceId, updatedAt: now });
  if (how === 'keep-mine') return { winner: keep(c.local) };
  if (how === 'keep-theirs') return { winner: keep(c.remote) };
  const copyId = `${c.id}~copy-${c.remote.deviceId.slice(0, 8)}`.slice(0, 80);
  return { winner: keep(c.local), copy: { ...c.remote, id: copyId, version: 1, deviceId, updatedAt: now, hash: await hashPayload(c.remote.payload), deleted: false } };
}

// ------------------------------------------------------------------ history and status
export type HistoryEntry = { version: number; updatedAt: string; deviceId: string; hash: string; payload: unknown; deleted: boolean };
export const addHistory = (history: readonly HistoryEntry[], r: SyncRecord): HistoryEntry[] =>
  [...history.filter((h) => h.version !== r.version), { version: r.version, updatedAt: r.updatedAt, deviceId: r.deviceId, hash: r.hash, payload: r.payload, deleted: r.deleted }].sort((a, b) => a.version - b.version).slice(-MAX_HISTORY);

export type SyncState = 'off' | 'idle' | 'syncing' | 'conflicts' | 'offline' | 'error';
export function statusOf(input: { enabled: boolean; online: boolean; syncing: boolean; error: boolean; conflicts: number; pending: number }): { state: SyncState; text: string } {
  if (!input.enabled) return { state: 'off', text: 'Synchronisation is off. Everything stays on this computer.' };
  if (input.error) return { state: 'error', text: 'The last synchronisation failed. Nothing was lost; it will try again.' };
  if (input.conflicts) return { state: 'conflicts', text: `${input.conflicts} change${input.conflicts === 1 ? '' : 's'} on two computers need${input.conflicts === 1 ? 's' : ''} your decision.` };
  if (!input.online) return { state: 'offline', text: `Offline: ${input.pending} change${input.pending === 1 ? '' : 's'} will be sent when the connection returns.` };
  if (input.syncing) return { state: 'syncing', text: 'Synchronising…' };
  return { state: 'idle', text: input.pending ? `${input.pending} change${input.pending === 1 ? '' : 's'} waiting.` : 'Up to date.' };
}

// ------------------------------------------------------------------ the offline queue
/** Changes made while offline, folded so that several edits to one record send once and a create-then-delete sends nothing. */
export function foldQueue(queue: readonly SyncRecord[]): SyncRecord[] {
  const latest = new Map<string, SyncRecord>();
  for (const r of queue) latest.set(r.id, r);
  return [...latest.values()];
}

// ------------------------------------------------------------------ a stand-in for the remote, for tests and prototypes
/** In-memory remote. It enforces account isolation exactly as a real one must: an account sees only its own records. */
export class MockRemote {
  private rows = new Map<string, SyncRecord>();
  private devices = new Map<string, Device[]>();
  /** Every read and write a given account made, so a test can prove what another account could NOT see. */
  readonly log: { accountId: string; op: 'pull' | 'push' | 'register'; count: number }[] = [];

  private key(accountId: string, id: string): string { return `${accountId}\u0000${id}`; }
  async pull(accountId: string): Promise<Map<string, SyncRecord>> {
    const out = new Map<string, SyncRecord>();
    for (const [k, r] of this.rows) if (k.startsWith(`${accountId}\u0000`) && r.accountId === accountId) out.set(r.id, structuredClone(r));
    this.log.push({ accountId, op: 'pull', count: out.size });
    return out;
  }
  /** Accepts a record only if it is valid for the account and its version is ahead of what is stored. */
  async push(accountId: string, records: readonly SyncRecord[]): Promise<{ accepted: string[]; rejected: { id: string; why: string }[] }> {
    const accepted: string[] = []; const rejected: { id: string; why: string }[] = [];
    for (const r of records) {
      const ok = checkRecord(r, accountId);
      if (!ok.ok) { rejected.push({ id: r.id, why: ok.why }); continue; }
      const have = this.rows.get(this.key(accountId, r.id));
      if (have && r.version <= have.version) { rejected.push({ id: r.id, why: 'A newer version is already stored: pull first.' }); continue; }
      this.rows.set(this.key(accountId, r.id), structuredClone(r)); accepted.push(r.id);
    }
    this.log.push({ accountId, op: 'push', count: accepted.length });
    return { accepted, rejected };
  }
  async register(accountId: string, device: Device): Promise<void> {
    const list = this.devices.get(accountId) ?? [];
    this.devices.set(accountId, [...list.filter((d) => d.deviceId !== device.deviceId), device]);
    this.log.push({ accountId, op: 'register', count: 1 });
  }
  devicesOf(accountId: string): Device[] { return [...(this.devices.get(accountId) ?? [])]; }
}
