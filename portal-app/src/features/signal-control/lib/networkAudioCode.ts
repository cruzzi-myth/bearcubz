// Network audio pairing, the pure part (Stage L prototype). Two computers on the same local network are paired by hand: Signal Control makes a one-time
// CODE (a WebRTC offer), the operator pastes it into the sender page on the other computer, and pastes the sender's ANSWER code back. No server, no account,
// no internet and no router setting is involved. The code is checked before it is believed: right kind, not expired, small, audio only (no video, no data
// channel), local-network candidates only (no relay or server-reflexive addresses), and a stereo, loss-resilient Opus setting is written into it.
// Everything here is a string function: it opens no connection.
export const CODE_VERSION = 1;
export const CODE_LIFETIME_MS = 10 * 60_000;
export const MAX_CODE_BYTES = 24 * 1024;
export type CodeKind = 'offer' | 'answer';
export type Pairing = { v: number; kind: CodeKind; sdp: string; at: number; id: string };

// btoa and atob exist in browsers and in Node 16 and later.
const b64 = (s: string): string => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string): string => { const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4); return decodeURIComponent(escape(atob(p))); };
const randomId = (): string => Array.from({ length: 12 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

/** A code to hand across: the description, when it was made and a random id, as one line of text. */
export function makeCode(kind: CodeKind, sdp: string, nowMs: number, id: string = randomId()): string { return b64(JSON.stringify({ v: CODE_VERSION, kind, sdp, at: nowMs, id } satisfies Pairing)); }

/** Private, link-local and loopback IPv4/IPv6 and mDNS (.local) names: what a computer on the same network would offer. */
export function isLocalAddress(addr: string): boolean {
  const a = addr.trim().toLowerCase();
  if (a.endsWith('.local')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (m) { const [x, y] = [Number(m[1]), Number(m[2])]; return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254); }
  if (a.includes(':')) return a === '::1' || a.startsWith('fe80:') || a.startsWith('fc') || a.startsWith('fd');
  return false;
}

export type Checked = { ok: true; pairing: Pairing; localOnly: boolean } | { ok: false; error: string };
/** Reads and checks a pasted code. `expect` is the kind wanted; `nowMs` is now. Nothing is trusted: every refusal says why. */
export function readCode(text: string, expect: CodeKind, nowMs: number): Checked {
  const raw = String(text ?? '').trim().replace(/\s+/g, '');
  if (!raw) return { ok: false, error: 'Paste the code first.' };
  if (raw.length > MAX_CODE_BYTES) return { ok: false, error: 'That code is far too long to be one of ours.' };
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return { ok: false, error: 'That does not look like a pairing code (it should be one run of letters and numbers).' };
  let p: Partial<Pairing>; try { p = JSON.parse(unb64(raw)) as Partial<Pairing>; } catch { return { ok: false, error: 'That code could not be read. Copy it again, all of it.' }; }
  if (!p || typeof p !== 'object' || p.v !== CODE_VERSION) return { ok: false, error: 'That code is from a different version.' };
  if (p.kind !== 'offer' && p.kind !== 'answer') return { ok: false, error: 'That is not a pairing code.' };
  if (p.kind !== expect) return { ok: false, error: expect === 'offer' ? 'That is an answer code: the sender page wants the OFFER code from Signal Control.' : 'That is an offer code: Signal Control wants the ANSWER code from the sender page.' };
  if (typeof p.sdp !== 'string' || typeof p.at !== 'number' || typeof p.id !== 'string') return { ok: false, error: 'That code is incomplete.' };
  if (nowMs - p.at > CODE_LIFETIME_MS || p.at - nowMs > 60_000) return { ok: false, error: 'That code has expired (they last ten minutes). Make a new one.' };
  const bad = checkSdp(p.sdp); if (bad) return { ok: false, error: bad };
  return { ok: true, pairing: p as Pairing, localOnly: true };
}

/** The description must be one audio line, with only local-network candidates, and nothing that opens other channels. */
export function checkSdp(sdp: string): string | null {
  if (!/^v=0\r?\n/.test(sdp)) return 'The description inside the code is not valid.';
  const media = [...sdp.matchAll(/^m=(\w+)/gm)].map((m) => m[1]);
  if (media.length !== 1 || media[0] !== 'audio') return `The code asks for something other than one audio stream (${media.join(', ') || 'nothing'}). Only audio is accepted.`;
  if (/^a=candidate:.* typ (srflx|prflx|relay)\b/m.test(sdp)) return 'The code offers a route through the internet (a server or relay). Only same-network connections are accepted.';
  for (const m of sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ host/gm)) if (!isLocalAddress(m[1])) return `The code offers a non-local address (${m[1]}). Only addresses on this network are accepted.`;
  if (/^c=IN IP[46] (?!0\.0\.0\.0|::)(\S+)/m.test(sdp)) { const c = /^c=IN IP[46] (\S+)/m.exec(sdp)!; if (!isLocalAddress(c[1]) && c[1] !== '0.0.0.0') return `The code names a non-local address (${c[1]}).`; }
  if (/^a=fingerprint:/m.test(sdp) === false) return 'The code has no encryption fingerprint, so the connection could not be secured.';
  return null;
}

/**
 * Leaves out of a description the routes that are not on this network: a computer's own globally routable (internet) address is still a candidate in the
 * browser's list, but a code made here must offer only same-network routes. The checks on a code that ARRIVES stay strict; this keeps the ones we make clean.
 */
export function keepLocalCandidates(sdp: string): string {
  return sdp.split(/\r?\n/).filter((line) => {
    const m = /^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\w+)/.exec(line); if (!m) return true;
    return m[2] === 'host' && isLocalAddress(m[1]);
  }).join('\r\n');
}

export type OpusTuning = { stereo: boolean; fec: boolean; dtx: boolean; maxBitrate: number; ptimeMs: number };
export const DEFAULT_TUNING: OpusTuning = { stereo: true, fec: true, dtx: false, maxBitrate: 128_000, ptimeMs: 10 };
/** Writes the wanted Opus settings into the description: stereo in both directions, in-band forward error correction (loss recovery), no silence suppression, a bitrate and a short packet time. */
export function tuneOpus(sdp: string, t: OpusTuning = DEFAULT_TUNING): string {
  const pt = /^a=rtpmap:(\d+) opus\/48000\/2/m.exec(sdp)?.[1]; if (!pt) return sdp;
  const want = [`stereo=${t.stereo ? 1 : 0}`, `sprop-stereo=${t.stereo ? 1 : 0}`, `useinbandfec=${t.fec ? 1 : 0}`, `usedtx=${t.dtx ? 1 : 0}`, `maxaveragebitrate=${Math.round(t.maxBitrate)}`, `minptime=${Math.max(2, Math.round(t.ptimeMs))}`];
  const line = new RegExp(`^a=fmtp:${pt} (.*)$`, 'm'); const have = line.exec(sdp);
  let out: string;
  if (have) { const kv = new Map(have[1].split(';').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf('='); return i < 0 ? [x, ''] : [x.slice(0, i), x.slice(i + 1)]; }) as [string, string][]); for (const w of want) { const [k, v] = w.split('='); kv.set(k, v); } out = sdp.replace(line, `a=fmtp:${pt} ${[...kv].map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';')}`); }
  else out = sdp.replace(new RegExp(`^(a=rtpmap:${pt} opus/48000/2\\r?\\n)`, 'm'), `$1a=fmtp:${pt} ${want.join(';')}\r\n`);
  return /^a=ptime:/m.test(out) ? out.replace(/^a=ptime:\d+/m, `a=ptime:${Math.max(2, Math.round(t.ptimeMs))}`) : out.replace(/^(a=rtpmap:\d+ opus\/48000\/2\r?\n(?:a=fmtp:[^\n]*\n)?)/m, `$1a=ptime:${Math.max(2, Math.round(t.ptimeMs))}\r\n`);
}
/** Whether the negotiated description carries stereo Opus. */
export const isStereoOpus = (sdp: string): boolean => /a=fmtp:\d+ [^\n]*\bstereo=1\b/.test(sdp) && /opus\/48000\/2/.test(sdp);
