// Set Cue Manager model and the sequence clock. Pure — unit-tested in tests/security/signalControlSequence.test.mjs.
export type PerformanceMode = 'manual' | 'sequence' | 'hybrid';
export const TRANSITION_TYPES = ['crossfade', 'cut', 'dip'] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];
export const CUE_REACTIVE = ['keep', 'spectrum', 'waveform', 'ring', 'particles'] as const;
export type CueReactive = (typeof CUE_REACTIVE)[number];

export type Cue = {
  id: string;
  presetId: string;
  label: string;
  bpm: number;
  durationSec: number;
  transitionType: TransitionType;
  transitionSec: number;
  /** Visual intensity 0..1 applied when the cue goes live; null keeps the operator's setting. */
  intensity: number | null;
  reactive: CueReactive;
};

export type CueSet = { schema: 1; name: string; loop: boolean; cues: Cue[]; savedAt?: string };

export const CUE_LIMITS = { maxCues: 200, minDuration: 2, maxDuration: 3600, maxTransition: 20 };

const num = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function normalizeCue(raw: Partial<Cue>, fallbackId: string): Cue | null {
  if (!raw || typeof raw.presetId !== 'string' || !/^\d{3}$/.test(raw.presetId)) return null;
  const durationSec = Math.round(num(raw.durationSec, CUE_LIMITS.minDuration, CUE_LIMITS.maxDuration, 60));
  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= 64 ? raw.id : fallbackId,
    presetId: raw.presetId,
    label: typeof raw.label === 'string' ? raw.label.slice(0, 60) : '',
    bpm: Math.round(num(raw.bpm, 40, 240, 120) * 10) / 10,
    durationSec,
    transitionType: (TRANSITION_TYPES as readonly string[]).includes(raw.transitionType as string) ? (raw.transitionType as TransitionType) : 'crossfade',
    // A transition can never outlast its own scene.
    transitionSec: Math.round(Math.min(num(raw.transitionSec, 0, CUE_LIMITS.maxTransition, 4), durationSec / 2) * 10) / 10,
    intensity: raw.intensity === null || raw.intensity === undefined ? null : num(raw.intensity, 0, 1, 0.65),
    reactive: (CUE_REACTIVE as readonly string[]).includes(raw.reactive as string) ? (raw.reactive as CueReactive) : 'keep',
  };
}

/** Validates a saved or imported set. Returns an error message rather than silently dropping cues. */
export function parseCueSet(raw: unknown): { ok: true; set: CueSet } | { ok: false; error: string } {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
  }
  const candidate = data as Partial<CueSet> | null;
  if (!candidate || typeof candidate !== 'object' || candidate.schema !== 1 || !Array.isArray(candidate.cues)) return { ok: false, error: 'That is not a Signal Control set file.' };
  if (candidate.cues.length > CUE_LIMITS.maxCues) return { ok: false, error: `A set can hold at most ${CUE_LIMITS.maxCues} cues.` };
  const cues: Cue[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < candidate.cues.length; i += 1) {
    const cue = normalizeCue(candidate.cues[i], `cue-${i + 1}`);
    if (!cue) return { ok: false, error: `Cue ${i + 1} has no valid visual preset.` };
    while (seen.has(cue.id)) cue.id = `${cue.id}-${i + 1}`;
    seen.add(cue.id);
    cues.push(cue);
  }
  const name = typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim().slice(0, 60) : 'Untitled set';
  return { ok: true, set: { schema: 1, name, loop: candidate.loop !== false, cues, savedAt: typeof candidate.savedAt === 'string' ? candidate.savedAt : undefined } };
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.min(Math.max(to, 0), next.length), 0, item);
  return next;
}

/** The running sequence: which cue is live (by id, so reordering never loses the place) and how far into it we are. */
export type SequenceState = { cueId: string; startedAtMs: number; pausedAtMs: number | null };

export function startSequence(cues: readonly Cue[], nowMs: number, index = 0): SequenceState | null {
  const cue = cues[Math.min(Math.max(index, 0), cues.length - 1)];
  return cue ? { cueId: cue.id, startedAtMs: nowMs, pausedAtMs: null } : null;
}

export const elapsedSec = (state: SequenceState, nowMs: number): number => Math.max(0, ((state.pausedAtMs ?? nowMs) - state.startedAtMs) / 1000);

export function pauseSequence(state: SequenceState, nowMs: number): SequenceState {
  return state.pausedAtMs === null ? { ...state, pausedAtMs: nowMs } : state;
}

export function resumeSequence(state: SequenceState, nowMs: number): SequenceState {
  return state.pausedAtMs === null ? state : { ...state, startedAtMs: state.startedAtMs + (nowMs - state.pausedAtMs), pausedAtMs: null };
}

export type Tick = { state: SequenceState | null; entered: Cue | null; finished: boolean };

/**
 * Advances the clock. If the tab was throttled and several cues elapsed, it lands on the correct current cue (keeping the
 * schedule's timing) and reports only that one. `finished` means a non-looping set ran past its last cue.
 */
export function tickSequence(state: SequenceState, cues: readonly Cue[], loop: boolean, nowMs: number): Tick {
  let index = cues.findIndex((c) => c.id === state.cueId);
  if (cues.length === 0) return { state: null, entered: null, finished: true };
  if (index < 0) { // the live cue was deleted: restart cleanly at the first cue
    return { state: startSequence(cues, nowMs), entered: cues[0], finished: false };
  }
  if (state.pausedAtMs !== null) return { state, entered: null, finished: false };
  let startedAtMs = state.startedAtMs;
  let advanced = false;
  const totalMs = cues.reduce((sum, c) => sum + c.durationSec * 1000, 0);
  // Skip whole loops in one step after a very long gap.
  if (loop && nowMs - startedAtMs > totalMs * 2) startedAtMs += Math.floor((nowMs - startedAtMs) / totalMs - 1) * totalMs;
  while (nowMs - startedAtMs >= cues[index].durationSec * 1000) {
    startedAtMs += cues[index].durationSec * 1000;
    index += 1;
    advanced = true;
    if (index >= cues.length) {
      if (!loop) return { state: null, entered: null, finished: true };
      index = 0;
    }
  }
  if (!advanced) return { state, entered: null, finished: false };
  return { state: { cueId: cues[index].id, startedAtMs, pausedAtMs: null }, entered: cues[index], finished: false };
}

export function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const totalDurationSec = (cues: readonly Cue[]): number => cues.reduce((sum, c) => sum + c.durationSec, 0);

/** "My set" -> "My set copy", "My set copy 2", … without overwriting an existing name. */
export function copyName(name: string, taken: readonly string[]): string {
  const base = `${name.replace(/ copy( \d+)?$/, '')} copy`.slice(0, 56);
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}
