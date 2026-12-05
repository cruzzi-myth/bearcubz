// Identity and validity checks for operator-supplied video. Pure apart from WebCrypto —
// unit-tested (including parity with scripts/signal-control/import-visual.mjs) in tests/security/signalControlMedia.test.mjs.
export const FINGERPRINT_CHUNK = 1024 * 1024;
export const MIN_VIDEO_SEC = 1;
export const ACCEPTED_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];

/** SHA-256 over "<size>:" + first MiB + last MiB. Identifies a specific export without reading hundreds of MB into memory.
 *  It is an identity check against accidental mix-ups, not a tamper-proof signature. */
export async function fingerprintBlob(blob: Blob): Promise<string> {
  const take = Math.min(FINGERPRINT_CHUNK, blob.size);
  const parts = [new TextEncoder().encode(`${blob.size}:`), new Uint8Array(await blob.slice(0, take).arrayBuffer()), new Uint8Array(await blob.slice(blob.size - take).arrayBuffer())];
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { joined.set(part, offset); offset += part.length; }
  const digest = await crypto.subtle.digest('SHA-256', joined);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export type ProbedVideo = { bytes: number; fingerprint: string; durationSec: number; width: number; height: number };
export type ExpectedVideo = {
  bytes: number; fingerprint: string; durationSec: number; width: number; height: number;
  /** The untouched master the catalogue was made from: also accepted as verified. */
  master?: { bytes: number; fingerprint: string };
};

/**
 * 'verified' — byte-identical identity with the imported master for this preset.
 * 'operator' — a playable video the operator chose for this preset (no master on record, or a deliberate replacement).
 */
export type Verification = 'verified' | 'operator';

export type MediaVerdict = { ok: true; verification: Verification; notes: string[]; matched?: 'master' | 'runtime' } | { ok: false; error: string };

export function judgeVideo(probed: ProbedVideo, expected: ExpectedVideo | null): MediaVerdict {
  if (!(probed.durationSec >= MIN_VIDEO_SEC) || !(probed.width > 0) || !(probed.height > 0)) return { ok: false, error: 'This file has no playable video picture in this browser.' };
  const notes: string[] = [];
  if (Math.abs(probed.width / probed.height - 16 / 9) > 0.03) notes.push(`Not 16:9 (${probed.width}×${probed.height}); the output will crop or letterbox it.`);
  if (probed.width < 1280) notes.push(`Low resolution (${probed.width}×${probed.height}) for a 1080p projector.`);
  if (!expected) return { ok: true, verification: 'operator', notes };
  if (expected.master && probed.fingerprint === expected.master.fingerprint && probed.bytes === expected.master.bytes) return { ok: true, verification: 'verified', notes, matched: 'master' };
  if (probed.fingerprint === expected.fingerprint && probed.bytes === expected.bytes) return { ok: true, verification: 'verified', notes, matched: 'runtime' };
  const differences: string[] = [];
  if (Math.abs(probed.durationSec - expected.durationSec) > 0.5) differences.push(`length ${probed.durationSec.toFixed(1)} s, expected ${expected.durationSec.toFixed(1)} s`);
  if (probed.width !== expected.width || probed.height !== expected.height) differences.push(`${probed.width}×${probed.height}, expected ${expected.width}×${expected.height}`);
  if (probed.bytes !== expected.bytes) differences.push('different file size');
  notes.unshift(`Does NOT match the original master or its runtime copy (${differences.join('; ') || 'different contents'}).`);
  return { ok: true, verification: 'operator', notes };
}
