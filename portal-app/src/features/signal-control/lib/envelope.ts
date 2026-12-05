// Live activation of an effect: how it comes on and goes off. Pure — unit-tested.
//
//   toggle    on while its switch is on (the behaviour every saved chain already has)
//   hold      armed by its switch; on only while the operator holds its button
//   timed     armed by its switch; each press runs it for a set time
//   beat      armed by its switch; it comes on at every Nth beat of the show's tempo for a set time
//
// The switch (`enabled`) always wins: an effect that is switched off never runs. Attack and release shape how strength
// rises and falls; both are 0 by default, which is instant. Emergency bypass ignores all of this and is immediate.

export const TRIGGER_MODES = ['toggle', 'hold', 'timed', 'beat'] as const;
export type TriggerMode = (typeof TRIGGER_MODES)[number];
export const TRIGGER_LABELS: Record<TriggerMode, string> = { toggle: 'Toggle', hold: 'Hold to activate', timed: 'Timed press', beat: 'On the beat' };

export type TriggerSettings = { mode: TriggerMode; attackMs: number; releaseMs: number; /** How long a timed press or a beat lasts. */ lengthMs: number; /** Beat mode: every how many beats. */ everyBeats: number };
export const DEFAULT_TRIGGER: TriggerSettings = { mode: 'toggle', attackMs: 0, releaseMs: 0, lengthMs: 500, everyBeats: 4 };
export const BEAT_STEPS = [1, 2, 4, 8, 16] as const;

/** Beats may not launch an effect more often than this, whatever the tempo: three a second is the flash limit. */
export const MIN_BEAT_GAP_MS = 334;

const clampNumber = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);

/** Rebuilt value by value. Returns undefined for the default, so that unchanged effects are saved exactly as before. */
export function normalizeTrigger(raw: unknown): TriggerSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const t = raw as Partial<TriggerSettings>;
  const out: TriggerSettings = {
    mode: (TRIGGER_MODES as readonly string[]).includes(t.mode as string) ? (t.mode as TriggerMode) : DEFAULT_TRIGGER.mode,
    attackMs: clampNumber(t.attackMs, 0, 5000, DEFAULT_TRIGGER.attackMs),
    releaseMs: clampNumber(t.releaseMs, 0, 10_000, DEFAULT_TRIGGER.releaseMs),
    lengthMs: clampNumber(t.lengthMs, 50, 10_000, DEFAULT_TRIGGER.lengthMs),
    everyBeats: (BEAT_STEPS as readonly number[]).includes(t.everyBeats as number) ? (t.everyBeats as number) : DEFAULT_TRIGGER.everyBeats,
  };
  return (Object.keys(out) as (keyof TriggerSettings)[]).some((k) => out[k] !== DEFAULT_TRIGGER[k]) ? out : undefined;
}

/** Beat steps are doubled until presses are at least MIN_BEAT_GAP_MS apart. */
export function safeBeatStep(bpm: number, everyBeats: number): number {
  const beatMs = 60_000 / Math.max(1, bpm);
  let step = Math.max(1, everyBeats);
  while (beatMs * step < MIN_BEAT_GAP_MS) step *= 2;
  return step;
}

export type ActivationInput = { enabled: boolean; held: boolean; firedAtMs: number | null; nowMs: number; playing: boolean; bpm: number; beatAnchorMs: number };

/** Should the effect be coming on (true) or going off (false) right now? */
export function wantsOn(trigger: TriggerSettings | undefined, input: ActivationInput): boolean {
  if (!input.enabled) return false;
  const mode = trigger?.mode ?? 'toggle';
  if (mode === 'toggle') return true;
  if (mode === 'hold') return input.held;
  const length = trigger!.lengthMs;
  if (mode === 'timed') return input.firedAtMs !== null && input.nowMs >= input.firedAtMs && input.nowMs - input.firedAtMs < length;
  if (!input.playing || !(input.bpm > 0)) return false;
  const beatMs = 60_000 / input.bpm;
  const period = beatMs * safeBeatStep(input.bpm, trigger!.everyBeats);
  const into = ((input.nowMs - input.beatAnchorMs) % period + period) % period;
  // Never longer than nine tenths of the gap, so that successive beats stay separate events.
  return into < Math.min(length, period * 0.9);
}

/** Moves the strength (0..1) toward on or off at the attack or release rate. A time of 0 is immediate. */
export function stepGain(previous: number, on: boolean, dtMs: number, trigger: TriggerSettings | undefined): number {
  const time = on ? trigger?.attackMs ?? 0 : trigger?.releaseMs ?? 0;
  const target = on ? 1 : 0;
  if (time <= 0) return target;
  const step = Math.max(0, dtMs) / time;
  return on ? Math.min(target, previous + step) : Math.max(target, previous - step);
}
