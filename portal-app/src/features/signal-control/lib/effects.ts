// Ripple-ring timing and band-colour weights shared by the FX engine. Pure — unit-tested.

/** How long one ring takes to cross the picture. */
export const RIPPLE_LIFE_MS = 900;
/** Rings are launched at most this often. */
export const RIPPLE_MIN_GAP_MS = 334;
const RIPPLE_THRESHOLD = 0.55;
/** Outer fraction of the picture over which displacement fades to nothing, so the frame edges never move or smear. */
export const EDGE_GUARD = 0.07;

export type RippleState = { armed: boolean; startedAtMs: number };
export const newRippleState = (): RippleState => ({ armed: true, startedAtMs: -Infinity });

/** Launches a ring when the routed source rises through the threshold. Returns the ring's age 0..1, or 1 when none. Mutates `state`. */
export function stepRipple(state: RippleState, sourceLevel: number, nowMs: number): number {
  if (sourceLevel >= RIPPLE_THRESHOLD) {
    if (state.armed && nowMs - state.startedAtMs >= RIPPLE_MIN_GAP_MS) state.startedAtMs = nowMs;
    state.armed = false;
  } else if (sourceLevel < RIPPLE_THRESHOLD * 0.8) state.armed = true;
  const age = (nowMs - state.startedAtMs) / RIPPLE_LIFE_MS;
  return age >= 0 && age < 1 ? age : 1;
}

/** Share of bass / mid / high in the current sound: drives magenta / violet / electric blue. */
export function tintWeights(bass: number, mid: number, high: number): [number, number, number] {
  const b = bass * bass;
  const m = mid * mid;
  const h = high * high;
  const total = b + m + h;
  return total > 1e-6 ? [b / total, m / total, h / total] : [0, 0, 0];
}
