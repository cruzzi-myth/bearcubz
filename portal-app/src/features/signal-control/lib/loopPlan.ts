// When to prepare and start the overlapping loop crossfade. Pure — unit-tested in tests/security/signalControlSync.test.mjs.
export const PRELOAD_LEAD_SEC = 4;

/** The overlap actually used: never more than a third of the clip. */
export function effectiveOverlap(durationSec: number, overlapSec: number): number {
  if (!(durationSec > 0)) return 0;
  return Math.max(0, Math.min(overlapSec, durationSec / 3));
}

/** With an overlapping loop the next pass starts `overlap` early, so one pass lasts duration - overlap. */
export function loopPeriod(durationSec: number, overlapSec: number): number {
  return Math.max(0, durationSec - effectiveOverlap(durationSec, overlapSec));
}

/** Closer to the end than this, a looping clip is as good as finished. */
const END_MARGIN_SEC = 0.35;

/**
 * Where playback recovery should resume. 0 is a real position: an element rewound for its next pass is at the start.
 * Only an element that has been reset (nothing loaded) says nothing, and then the last position seen is used.
 * A looping clip never resumes at its end, where it would finish again at once.
 */
export function resumePosition(at: { currentTime: number; readyState: number; lastSeen: number; durationSec: number; looping: boolean }): number {
  const position = at.readyState > 0 && Number.isFinite(at.currentTime) ? at.currentTime : at.lastSeen;
  if (!Number.isFinite(position) || position < 0) return 0;
  if (at.looping && at.durationSec > 0 && position >= at.durationSec - END_MARGIN_SEC) return 0;
  return position;
}

export type LoopAction = 'none' | 'preload' | 'fade';

export function loopAction(timeSec: number, durationSec: number, overlapSec: number): LoopAction {
  const overlap = effectiveOverlap(durationSec, overlapSec);
  if (!(durationSec > 0) || overlap <= 0) return 'none';
  const remaining = durationSec - timeSec;
  if (remaining <= overlap) return 'fade';
  if (remaining <= overlap + PRELOAD_LEAD_SEC) return 'preload';
  return 'none';
}
