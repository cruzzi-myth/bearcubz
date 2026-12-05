// Manual tempo, tap tempo and the beat clock. Pure — unit-tested in tests/security/signalControlTempo.test.mjs.
export const BPM_MIN = 40;
export const BPM_MAX = 240;
/** A pause longer than this starts a new tap measurement. */
export const TAP_RESET_MS = 2500;
const TAP_WINDOW = 8;
/** Photosensitive-epilepsy guidance: no more than three flashes in any one second. Applies to every beat pulse. */
export const MAX_PULSE_HZ = 3;

export function clampBpm(value: number): number {
  if (!Number.isFinite(value)) return 120;
  return Math.round(Math.min(BPM_MAX, Math.max(BPM_MIN, value)) * 10) / 10;
}

export type TapResult = { taps: number[]; bpm: number | null };

/** Adds one tap. Uses the median interval, so a single sloppy tap does not drag the tempo. */
export function registerTap(taps: readonly number[], nowMs: number): TapResult {
  const last = taps[taps.length - 1];
  const next = last === undefined || nowMs - last > TAP_RESET_MS || nowMs <= last ? [nowMs] : [...taps, nowMs].slice(-TAP_WINDOW);
  if (next.length < 2) return { taps: next, bpm: null };
  const intervals = next.slice(1).map((t, i) => t - next[i]).sort((a, b) => a - b);
  const mid = Math.floor(intervals.length / 2);
  const median = intervals.length % 2 ? intervals[mid] : (intervals[mid - 1] + intervals[mid]) / 2;
  const raw = 60_000 / median;
  return { taps: next, bpm: raw >= BPM_MIN && raw <= BPM_MAX ? clampBpm(raw) : null };
}

export type BeatPosition = { beat: number; phase: number; beatInBar: number };

/** Where the shared wall clock sits relative to the downbeat `anchorMs`. */
export function beatPosition(nowMs: number, anchorMs: number, bpm: number, beatsPerBar = 4): BeatPosition {
  const beats = ((nowMs - anchorMs) * clampBpm(bpm)) / 60_000;
  const beat = Math.floor(beats);
  return { beat, phase: beats - beat, beatInBar: ((beat % beatsPerBar) + beatsPerBar) % beatsPerBar };
}

/** Milliseconds until the next beat boundary; 0 when already on it (within 5 ms). */
export function msToNextBeat(nowMs: number, anchorMs: number, bpm: number): number {
  const beatMs = 60_000 / clampBpm(bpm);
  const into = (((nowMs - anchorMs) % beatMs) + beatMs) % beatMs;
  return into < 5 ? 0 : beatMs - into;
}

/** How many beats pass between visual pulses so the pulse rate never exceeds MAX_PULSE_HZ. */
export function beatsPerPulse(bpm: number): number {
  return Math.max(1, Math.ceil(clampBpm(bpm) / 60 / MAX_PULSE_HZ));
}

/** 1 on the pulse, decaying to 0 before the next one. */
export function pulseEnvelope(nowMs: number, anchorMs: number, bpm: number): number {
  const every = beatsPerPulse(bpm);
  const { beat, phase } = beatPosition(nowMs, anchorMs, bpm);
  const inPulse = ((((beat % every) + every) % every) + phase) / every;
  return Math.pow(1 - inPulse, 2);
}
