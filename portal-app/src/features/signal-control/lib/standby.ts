// Next-cue preloading: which visual comes next, whether a player may be spent on preparing it right now, and when to
// back off. Pure — unit-tested in tests/security/signalControlStandby.test.mjs. Imports here must stay type-only.
//
// A window's player roles:
//   ACTIVE        what is on the program (plus, during a dissolve, the one it is replacing)
//   LOOP STANDBY  a second copy of the active video, prepared just before its loop crossfade
//   NEXT CUE      the next preset, parked on its first frame
// The loop standby always wins: preloading must never make the picture on air stutter.
import type { Cue } from './sequence.ts';

/** The most players one window may hold. 'off' = no next-cue preloading (V5 behaviour). */
export type StandbyMode = 'off' | 'two' | 'three';
export const STANDBY_MODES: readonly StandbyMode[] = ['off', 'two', 'three'];
export const DEFAULT_STANDBY: StandbyMode = 'three';
export const maxPlayers = (mode: StandbyMode): number => (mode === 'three' ? 3 : 2);
export const normalizeStandby = (value: unknown): StandbyMode => (STANDBY_MODES.includes(value as StandbyMode) ? (value as StandbyMode) : DEFAULT_STANDBY);

/** With two players, don't start preparing a next cue that would be thrown away at once for the loop standby. */
export const MIN_CUE_WINDOW_SEC = 3;

export type HoldReason = null | 'off' | 'loading' | 'transition' | 'loop';

export type StandbyInput = {
  mode: StandbyMode;
  /** A different video is being loaded to go on air. */
  loading: boolean;
  /** A dissolve is running, so two players are on screen. */
  fading: boolean;
  /** A loop standby exists, or the active video is close enough to its loop point to need one. */
  loopStandbyNeeded: boolean;
  /** Seconds until the loop standby will be needed; Infinity when the video does not need one. */
  secondsToLoopStandby: number;
  /** A next-cue player is already held. */
  holding: boolean;
};

/** May this window hold a next-cue player right now, and if not, why? */
export function planStandby(input: StandbyInput): { hold: boolean; why: HoldReason } {
  if (input.mode === 'off') return { hold: false, why: 'off' };
  // Let the video going on air load first. A player already holding the next cue is kept only if there is room for it.
  if (input.loading) return { hold: input.holding && input.mode === 'three', why: 'loading' };
  // Three: active + (outgoing | loop standby) + next cue. A dissolve and a loop standby never exist at once.
  if (input.mode === 'three') return { hold: true, why: null };
  if (input.fading) return { hold: false, why: 'transition' };
  if (input.loopStandbyNeeded) return { hold: false, why: 'loop' };
  if (!input.holding && input.secondsToLoopStandby < MIN_CUE_WINDOW_SEC) return { hold: false, why: 'loop' };
  return { hold: true, why: null };
}

// ------------------------------------------------------------------ backing off when playback suffers
export const HEALTH_WINDOW_MS = 4000;
/** A video that has just started or been moved drops a few frames as a matter of course: don't judge it yet. */
export const HEALTH_SETTLE_MS = 2000;
const DROP_LIMIT = 0.1;
const MIN_FRAMES = 60;
const LONG_GAP_LIMIT = 3;
export const BACKOFF_MS = 120_000;
export const BACKOFF_MAX_MS = 600_000;

export type Health = { totalFrames: number; droppedFrames: number; longGaps: number };

/** Did the picture on air suffer over this window? Needs enough frames to say. */
export function suffered(delta: Health): boolean {
  if (delta.longGaps >= LONG_GAP_LIMIT) return true;
  return delta.totalFrames >= MIN_FRAMES && delta.droppedFrames / delta.totalFrames > DROP_LIMIT;
}

/** `steps` is how far below the operator's setting the limit is held. */
export type Backoff = { until: number; length: number; steps: number };
export const NO_BACKOFF: Backoff = { until: 0, length: 0, steps: 0 };

/**
 * One step down for a while (3 players → 2 → no preloading). Suffering again while still held down goes a step further;
 * each time lasts twice as long.
 */
export function backOff(previous: Backoff, nowMs: number): Backoff {
  const length = previous.length ? Math.min(BACKOFF_MAX_MS, previous.length * 2) : BACKOFF_MS;
  return { until: nowMs + length, length, steps: nowMs < previous.until ? Math.min(2, previous.steps + 1) : 1 };
}

const LADDER: readonly StandbyMode[] = ['three', 'two', 'off'];
/** May the next-cue player exist beside this many other players? It never takes a window over its limit. */
export const roomForCue = (mode: StandbyMode, otherPlayers: number): boolean => mode !== 'off' && otherPlayers < maxPlayers(mode);

/**
 * Did the video itself stall between two frame callbacks? A callback can run late while frames keep arriving, so the
 * time is shared among the frames Chrome says it presented in between.
 */
export const stalled = (gapMs: number, framesPresentedBetween: number): boolean => gapMs / Math.max(1, framesPresentedBetween) > 100;

export const modeAfterBackoff = (mode: StandbyMode, backoff: Backoff, nowMs: number): StandbyMode =>
  (nowMs < backoff.until ? LADDER[Math.min(LADDER.length - 1, LADDER.indexOf(mode) + backoff.steps)] : mode);

// ------------------------------------------------------------------ what comes next
export type NextTarget =
  | { source: 'operator'; presetId: string }
  | { source: 'set'; presetId: string; cueId: string; label: string; inSec: number };

export type NextInput = {
  /** The preset the operator cued by hand, if any. */
  cued: string | null;
  programPresetId: string | null;
  sequence: { cueId: string; elapsedSec: number } | null;
  cues: readonly Cue[];
  setLoops: boolean;
  /** Hybrid with the operator in control: the schedule is not changing the picture. */
  override: boolean;
};

/** The operator's own cue comes first; otherwise the next scheduled cue of a running set. Nothing else is guessed. */
export function nextTarget(input: NextInput): NextTarget | null {
  if (input.cued && input.cued !== input.programPresetId) return { source: 'operator', presetId: input.cued };
  if (!input.sequence || input.override) return null;
  const at = input.cues.findIndex((c) => c.id === input.sequence!.cueId);
  if (at < 0) return null;
  const next = input.cues[at + 1] ?? (input.setLoops ? input.cues[0] : undefined);
  if (!next || next.id === input.sequence.cueId) return null;
  return { source: 'set', presetId: next.presetId, cueId: next.id, label: next.label, inSec: Math.max(0, input.cues[at].durationSec - input.sequence.elapsedSec) };
}

// ------------------------------------------------------------------ readiness shown to the operator
export type CueState = 'none' | 'preparing' | 'ready' | 'waiting' | 'off' | 'unavailable';
const RANK: Record<CueState, number> = { unavailable: 5, off: 4, waiting: 3, preparing: 2, none: 1, ready: 0 };

/** The preview's and the projector's readiness together: the less ready of the two is what the operator can rely on. */
export const combinedState = (preview: CueState, projector: CueState | null): CueState => (projector === null || RANK[preview] >= RANK[projector] ? preview : projector);

export const mediaKeyOf = (presetId: string, variationId: string, mediaRevision: number): string => `${presetId}|${variationId}|${mediaRevision}`;
