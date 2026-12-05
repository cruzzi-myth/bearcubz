// The performance budget. Each window watches its own frame times and steps effect quality down when it misses the
// target, then carefully back up. Slow frames are not proof the effects are to blame — many projectors run at 30 Hz,
// and a covered window or another program can slow everything — so it learns the window's own pace with effects idle,
// and if frames are still slow with the effects gone, it puts them back. Pure — unit-tested in signalControlFx.
/** `maxHeight` is the tallest the PROJECTOR's effect chain renders; `previewHeight` is the same for the workstation's own preview picture (RC2; the projector ignores it). */
export type BudgetSettings = { auto: boolean; targetFps: 30 | 45 | 55; maxHeight: 540 | 720 | 1080; previewHeight: 360 | 540 | 720 };
export const DEFAULT_BUDGET: BudgetSettings = { auto: true, targetFps: 45, maxHeight: 1080, previewHeight: 720 };

/** Three rendering workloads, each a setting of the controls above and nothing else: no video, saved look, effect, overlay or layer is changed by choosing one. */
export type WorkloadProfile = 'performance' | 'balanced' | 'ultra';
export const WORKLOAD_PROFILES: Record<WorkloadProfile, { label: string; blurb: string; settings: BudgetSettings }> = {
  performance: { label: 'Performance', blurb: 'Effects up to 720p on the projector, a 540p preview. Most headroom.', settings: { auto: true, targetFps: 45, maxHeight: 720, previewHeight: 540 } },
  balanced: { label: 'Balanced', blurb: 'The default: effects up to 1080p, a 720p preview.', settings: DEFAULT_BUDGET },
  ultra: { label: 'Ultra', blurb: 'Effects up to 1080p and quality is stepped down only below 55 frames a second.', settings: { auto: true, targetFps: 55, maxHeight: 1080, previewHeight: 720 } },
};
/** The profile whose settings these are exactly, or null (the operator has set the controls by hand). */
export const profileOf = (b: BudgetSettings): WorkloadProfile | null => (Object.keys(WORKLOAD_PROFILES) as WorkloadProfile[]).find((k) => { const p = WORKLOAD_PROFILES[k].settings; return p.auto === b.auto && p.targetFps === b.targetFps && p.maxHeight === b.maxHeight && p.previewHeight === b.previewHeight; }) ?? null;

export const LEVELS = [
  { scale: 1, shed: Infinity, bypass: false, label: 'Full quality' },
  { scale: 0.75, shed: Infinity, bypass: false, label: 'Effects at 75% resolution' },
  { scale: 0.5, shed: Infinity, bypass: false, label: 'Effects at 50% resolution' },
  { scale: 0.5, shed: 3, bypass: false, label: '50% resolution, heavy optional effects paused' },
  { scale: 0.5, shed: 0, bypass: true, label: 'Effects paused: plain video' },
] as const;
export const MAX_LEVEL = LEVELS.length - 1;

const WINDOW_MS = 2000;
const RESTORE_AFTER_MS = 10_000;
const MAX_RESTORE_AFTER_MS = 160_000;
/** Longer gaps are the window being hidden or throttled, not the effects being too heavy. */
const IGNORE_GAP_MS = 250;
/** How long plain video must stay slow before the effects are cleared of blame. */
const PROOF_MS = 3000;
const QUIET_MS = 60_000;
const MAX_QUIET_MS = 600_000;
/** A window pacing itself slower than this is in trouble, not merely on a slow display. */
const SLOWEST_NATURAL_MS = 42;

export type BudgetState = {
  level: number; samples: { at: number; ms: number }[]; changedAt: number; goodSince: number | null; restoreAfterMs: number; lastRestoreAt: number; frameMs: number | null;
  /** This window's typical frame time with the effect chain idle: its natural pace. */
  idleMs: number | null;
  /** True after frames stayed slow without the effects: something else is setting the pace. */
  external: boolean;
  quietUntil: number; quietForMs: number;
};
export const newBudgetState = (): BudgetState => ({ level: 0, samples: [], changedAt: 0, goodSince: null, restoreAfterMs: RESTORE_AFTER_MS, lastRestoreAt: -Infinity, frameMs: null, idleMs: null, external: false, quietUntil: 0, quietForMs: QUIET_MS });

export function sanitizeBudget(raw: unknown): BudgetSettings {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<BudgetSettings>;
  return {
    auto: b.auto !== false,
    targetFps: b.targetFps === 30 || b.targetFps === 55 ? b.targetFps : DEFAULT_BUDGET.targetFps,
    maxHeight: b.maxHeight === 540 || b.maxHeight === 720 ? b.maxHeight : DEFAULT_BUDGET.maxHeight,
    previewHeight: b.previewHeight === 360 || b.previewHeight === 540 ? b.previewHeight : DEFAULT_BUDGET.previewHeight,
  };
}

const percentile = (values: number[], p: number) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

/**
 * Feed one animation-frame interval. `effectsRunning` must be false when the chain is idle: slow frames with no
 * effects are not something degrading the effects could fix. Mutates and returns `state`.
 */
export function observeFrame(state: BudgetState, frameMs: number, nowMs: number, settings: BudgetSettings, effectsRunning: boolean): BudgetState {
  if (!settings.auto) { state.level = 0; state.samples = []; state.goodSince = null; return state; }
  if (frameMs <= 0 || frameMs > IGNORE_GAP_MS) { state.samples = []; state.goodSince = null; return state; }
  state.samples.push({ at: nowMs, ms: frameMs });
  while (state.samples.length && nowMs - state.samples[0].at > WINDOW_MS) state.samples.shift();
  if (state.samples.length < 20 || nowMs - state.samples[0].at < WINDOW_MS * 0.8) return state;
  const budget = 1000 / settings.targetFps;
  const typical = percentile(state.samples.map((s) => s.ms), 0.75);
  state.frameMs = Math.round(typical * 10) / 10;
  if (!effectsRunning && state.level === 0) state.idleMs = typical;
  const natural = Math.min(SLOWEST_NATURAL_MS, state.idleMs ?? 0);
  const over = typical > Math.max(budget * 1.15, natural * 1.2);
  if (!over) state.external = false;
  if (over && state.level === MAX_LEVEL && nowMs - state.changedAt >= PROOF_MS) {
    // The effects have been off for a while and nothing got faster: restore them and stop judging for a while.
    state.level = 0;
    state.changedAt = nowMs;
    state.samples = [];
    state.goodSince = null;
    state.external = true;
    state.quietUntil = nowMs + state.quietForMs;
    state.quietForMs = Math.min(MAX_QUIET_MS, state.quietForMs * 2);
    return state;
  }
  if (over) {
    state.goodSince = null;
    if (effectsRunning && state.level < MAX_LEVEL && nowMs >= state.quietUntil && nowMs - state.changedAt >= WINDOW_MS) {
      // Falling again soon after recovering means the better level does not fit: wait longer before retrying it.
      if (nowMs - state.lastRestoreAt < 20_000) state.restoreAfterMs = Math.min(MAX_RESTORE_AFTER_MS, state.restoreAfterMs * 2);
      state.level += 1;
      state.changedAt = nowMs;
      state.samples = [];
    }
    return state;
  }
  if (state.level === 0) { state.goodSince = null; return state; }
  state.goodSince ??= nowMs;
  if (nowMs - state.goodSince >= state.restoreAfterMs) {
    state.level -= 1;
    state.changedAt = nowMs;
    state.lastRestoreAt = nowMs;
    state.goodSince = null;
    state.samples = [];
  }
  return state;
}
