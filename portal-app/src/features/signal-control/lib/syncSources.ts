// Synchronisation sources and quantised actions (Stage H.2, H.4, H.5): which source the tempo comes from and what happens when it is
// lost, how tempo is read from a MIDI clock and from a local Ableton Link bridge, and a scheduler that fires actions on the next
// beat, bar or 4/8/16/32 bars. Pure: it is told what arrived and when, and answers; it opens no port and no socket.
//
// What is verified (see the Stage H assessment, with sources): djay Pro shares tempo, beat grid and phase over Ableton Link; it
// does not send MIDI clock itself; Link has no browser API (it is a C++ library with a GPL-or-commercial licence), so a web page
// cannot join a Link session without a small native bridge. Nothing in this module assumes a bridge exists: a source that is not
// there is reported as unavailable, the clock keeps its last good tempo, and manual, tap and audio detection always work.
import { MIN_BPM, MAX_BPM, external, nextBoundary, type ClockState, type QuantizeStep } from './beatClock.ts';

// ---------------------------------------------------------------- sources
export const SOURCE_KINDS = ['manual', 'tap', 'audio', 'link-bridge', 'midi-clock'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const SOURCE_INFO: Record<SourceKind, { label: string; verified: string; needs: string }> = {
  manual: { label: 'Manual BPM', verified: 'Works everywhere. You set the tempo.', needs: 'Nothing.' },
  tap: { label: 'Tap tempo', verified: 'Works everywhere. The average of your last taps.', needs: 'Nothing.' },
  audio: { label: 'Detected from the audio', verified: 'An estimate from the audio input; reliable on a steady kick, not on a free-time track.', needs: 'An audio input (a mic, an interface or a virtual device carrying the DJ mix).' },
  'link-bridge': { label: 'Ableton Link (djay Pro) through a local bridge', verified: 'djay Pro shares tempo, beat grid and phase over Ableton Link. A browser cannot join Link, so a small native bridge on this computer must relay it to the workstation.', needs: 'The read-only Link helper on this Mac (the Signal Control launcher starts it; or start it by hand and enter its port and token under Advanced).' },
  'midi-clock': { label: 'MIDI clock', verified: 'The workstation can read standard MIDI clock (24 pulses per quarter note). djay Pro does not send MIDI clock itself; a Link-to-MIDI bridge or another clock source must.', needs: 'A MIDI input that carries clock (Web MIDI in Chrome).' },
};
export type SourceStatus = 'unavailable' | 'available' | 'active' | 'lost';
export type SourceState = { kind: SourceKind; status: SourceStatus; lastEventMs: number; confidence: number; detail: string };

/** A source is "lost" when it was heard and then went quiet for this long (manual never is). */
export const LOST_AFTER_MS: Record<SourceKind, number> = { manual: Infinity, tap: 20_000, audio: 6_000, 'link-bridge': 2_500, 'midi-clock': 1_500 };

export type SyncPlan = {
  /** The source the clock follows now, or 'manual' when nothing better is alive. */
  using: SourceKind;
  /** Why, in a sentence for the panel. */
  reason: string;
  /** True when the preferred source was lost and a fallback took over. */
  degraded: boolean;
  /** The sources in the order tried. */
  order: SourceKind[];
};

/**
 * Chooses the source: the operator's primary if it is alive, otherwise the first live one in the fallback order, otherwise
 * manual (which never fails). Never throws and never returns nothing: the visuals are never left without a tempo.
 */
export function chooseSource(primary: SourceKind, fallbacks: readonly SourceKind[], states: Readonly<Partial<Record<SourceKind, SourceState>>>, nowMs: number): SyncPlan {
  const order = [primary, ...fallbacks.filter((k) => k !== primary), 'manual' as const].filter((k, i, all) => all.indexOf(k) === i);
  const alive = (k: SourceKind): boolean => {
    if (k === 'manual') return true;
    const s = states[k];
    return !!s && s.status !== 'unavailable' && s.status !== 'lost' && nowMs - s.lastEventMs <= LOST_AFTER_MS[k];
  };
  const using = order.find(alive) ?? 'manual';
  const degraded = using !== primary;
  const lostPrimary = primary !== 'manual' && !alive(primary);
  return {
    using, order, degraded,
    reason: !degraded ? `Following ${SOURCE_INFO[using].label}.` : lostPrimary ? `${SOURCE_INFO[primary].label} is ${states[primary]?.status === 'unavailable' || !states[primary] ? 'not available' : 'not responding'}: using ${SOURCE_INFO[using].label} until it comes back.` : `Using ${SOURCE_INFO[using].label}.`,
  };
}

/** Updates a source's state when it is heard from; marks the ones that have gone quiet. */
export function noteSource(states: Partial<Record<SourceKind, SourceState>>, kind: SourceKind, nowMs: number, patch: { confidence?: number; detail?: string } = {}): Partial<Record<SourceKind, SourceState>> {
  const prior = states[kind];
  return { ...states, [kind]: { kind, status: 'active' as const, lastEventMs: nowMs, confidence: patch.confidence ?? prior?.confidence ?? 1, detail: patch.detail ?? prior?.detail ?? '' } };
}
export function ageSources(states: Partial<Record<SourceKind, SourceState>>, nowMs: number): Partial<Record<SourceKind, SourceState>> {
  const out: Partial<Record<SourceKind, SourceState>> = {};
  for (const [k, s] of Object.entries(states) as [SourceKind, SourceState][]) out[k] = s.status === 'active' && nowMs - s.lastEventMs > LOST_AFTER_MS[k] ? { ...s, status: 'lost', detail: `silent for ${((nowMs - s.lastEventMs) / 1000).toFixed(1)} s` } : s;
  return out;
}

// ---------------------------------------------------------------- MIDI clock
export const MIDI_CLOCK = { TICK: 0xf8, START: 0xfa, CONTINUE: 0xfb, STOP: 0xfc, SONG_POSITION: 0xf2 } as const;
export type MidiClockState = { ticks: number[]; running: boolean; ticksSinceStart: number; bpm: number; beatAtMs: number | null; lastTickMs: number; songPositionBeats: number | null };
export const newMidiClock = (): MidiClockState => ({ ticks: [], running: false, ticksSinceStart: 0, bpm: 0, beatAtMs: null, lastTickMs: 0, songPositionBeats: null });

/**
 * Feeds one MIDI system real-time message. Tempo is 60000 ÷ (24 × the average gap between the last 48 ticks, in ms). A start
 * message makes the next tick beat 1 (the downbeat); a song position pointer (in sixteenths) places the bar. Jitter in the
 * tick gaps (USB and Wi-Fi MIDI are not exact) is averaged away over two beats.
 */
export function midiClockMessage(state: MidiClockState, status: number, nowMs: number, data: readonly number[] = []): MidiClockState {
  switch (status) {
    case MIDI_CLOCK.TICK: {
      const ticks = [...state.ticks.filter((t) => nowMs - t < 4000), nowMs].slice(-49);
      let bpm = state.bpm;
      if (ticks.length >= 12) {
        const span = ticks[ticks.length - 1] - ticks[0];
        const perTick = span / (ticks.length - 1);
        const candidate = 60_000 / (perTick * 24);
        if (candidate >= MIN_BPM / 2 && candidate <= MAX_BPM * 1.4) bpm = state.bpm ? state.bpm * 0.5 + candidate * 0.5 : candidate;
      }
      const ticksSinceStart = state.running ? state.ticksSinceStart + 1 : state.ticksSinceStart;
      // The beat grid: the time of the last whole beat (every 24 ticks from the start).
      const beatAtMs = state.running && ticksSinceStart % 24 === 0 ? nowMs : state.beatAtMs;
      return { ...state, ticks, bpm, ticksSinceStart, beatAtMs, lastTickMs: nowMs };
    }
    case MIDI_CLOCK.START: return { ...state, running: true, ticksSinceStart: 0, beatAtMs: nowMs, songPositionBeats: 0 };
    case MIDI_CLOCK.CONTINUE: return { ...state, running: true };
    case MIDI_CLOCK.STOP: return { ...state, running: false };
    case MIDI_CLOCK.SONG_POSITION: {
      const sixteenths = ((data[1] ?? 0) << 7) | (data[0] ?? 0);
      return { ...state, songPositionBeats: sixteenths / 4, ticksSinceStart: sixteenths * 6, beatAtMs: nowMs };
    }
    default: return state;
  }
}

/** The clock after a MIDI clock message: tempo always, the bar position only when a start or a song position says where beat 1 is. */
export function applyMidiClock(clock: ClockState, state: MidiClockState, nowMs: number): ClockState {
  if (!state.bpm || state.beatAtMs === null) return clock;
  const beatInBar = state.songPositionBeats !== null ? ((state.ticksSinceStart / 24) % clock.beatsPerBar) : undefined;
  return external(clock, { bpm: state.bpm, beatAtMs: state.beatAtMs, ...(beatInBar !== undefined ? { beatInBar } : {}), confidence: state.ticks.length >= 48 ? 0.95 : 0.6 }, nowMs);
}

// ---------------------------------------------------------------- the Link bridge protocol
/**
 * What a local Link bridge says, as JSON over a local WebSocket (the bridge is a separate native app: see SOURCE_INFO). The
 * message is checked before it is trusted: a malformed or hostile message is dropped, never applied.
 */
export type LinkMessage = { tempo: number; beat: number; phase: number; quantum: number; peers: number; playing: boolean; atMs: number };
export function parseLinkMessage(raw: unknown): LinkMessage | null {
  let m: unknown = raw;
  if (typeof raw === 'string') { if (raw.length > 4096) return null; try { m = JSON.parse(raw); } catch { return null; } }
  const o = m as Partial<LinkMessage> | null;
  if (!o || typeof o !== 'object') return null;
  const ok = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!ok(o.tempo, 20, 400) || !ok(o.beat, -1e6, 1e9) || !ok(o.phase, 0, 64) || !ok(o.quantum, 1, 16) || !ok(o.peers, 0, 1000) || !ok(o.atMs, 0, 1e15)) return null;
  return { tempo: o.tempo!, beat: o.beat!, phase: o.phase!, quantum: o.quantum!, peers: o.peers!, playing: o.playing === true, atMs: o.atMs! };
}
/** Link says where in the bar (phase, in beats) a beat is: the clock takes it as given. `localAtMs` is when it arrived here (the bridge's own clock is not trusted). */
export function applyLink(clock: ClockState, m: LinkMessage, localAtMs: number): ClockState {
  return external(clock, { bpm: m.tempo, beatAtMs: localAtMs - ((m.beat % 1) + 1) % 1 * (60_000 / m.tempo), beatInBar: Math.floor(m.phase), beatsPerBar: m.quantum, confidence: m.peers > 0 ? 1 : 0.8 }, localAtMs);
}

// ---------------------------------------------------------------- quantised actions
export type Scheduled<T> = { id: number; step: QuantizeStep; at: number; queuedAt: number; payload: T; label: string };
export type SchedulerState<T> = { next: number; pending: Scheduled<T>[] };
export const newScheduler = <T,>(): SchedulerState<T> => ({ next: 1, pending: [] });
/** The longest an action waits for its boundary (a 32-bar step at 50 BPM is 154 s: anything longer is fired at once rather than lost). */
export const MAX_WAIT_MS = 180_000;
export const MAX_PENDING = 64;

/** Queues an action for the next boundary of its step. "off" fires on the next tick. Returns the scheduler and the queued action. */
export function schedule<T>(s: SchedulerState<T>, clock: ClockState, step: QuantizeStep, payload: T, label: string, nowMs: number): { state: SchedulerState<T>; action: Scheduled<T> } {
  const at = Math.min(nextBoundary(clock, nowMs, step), nowMs + MAX_WAIT_MS);
  const action: Scheduled<T> = { id: s.next, step, at, queuedAt: nowMs, payload, label };
  const pending = [...s.pending, action].slice(-MAX_PENDING);
  return { state: { next: s.next + 1, pending }, action };
}
/** The actions that are due, in order, and the scheduler without them. Boundaries are recomputed after a tempo change so nothing fires at a stale time. */
export function due<T>(s: SchedulerState<T>, clock: ClockState, nowMs: number): { fire: Scheduled<T>[]; state: SchedulerState<T> } {
  const fire: Scheduled<T>[] = []; const keep: Scheduled<T>[] = [];
  for (const a of s.pending) {
    const current = a.step === 'off' ? a.queuedAt : Math.min(nextBoundary(clock, a.queuedAt, a.step), a.queuedAt + MAX_WAIT_MS);
    (nowMs >= current - 1 ? fire : keep).push({ ...a, at: current });
  }
  return { fire: fire.sort((x, y) => x.at - y.at || x.id - y.id), state: { ...s, pending: keep } };
}
export function cancel<T>(s: SchedulerState<T>, id: number): SchedulerState<T> { return { ...s, pending: s.pending.filter((a) => a.id !== id) }; }
export const describePending = <T,>(a: Scheduled<T>, nowMs: number): string => `${a.label}: ${a.step === 'off' ? 'now' : `next ${a.step}, in ${Math.max(0, (a.at - nowMs) / 1000).toFixed(1)} s`}`;
