// The beat and musical-timing engine (Stage G.6): one clock that knows the tempo, where the beat and the bar are, how far into
// the phrase we are, and how sure it is. Pure: it is told the time and what happened (a tap, an onset, a position from another
// source) and answers questions; it reads no audio and owns no timer. Used by modulation (beat divisions), quantised
// actions (next beat, bar, 4/8/16/32 bars) and the synchronisation sources of Stage H.
//
// Tempo sources, in order of trust: a manual/typed tempo, tap tempo, a position handed in by an external source (Ableton Link,
// MIDI clock, djay when it is genuinely available), and audio-detected onsets. The clock never stops: losing a source
// falls back to the next, and with nothing at all it keeps the last tempo running and says so.

export type TempoSource = 'manual' | 'tap' | 'external' | 'audio' | 'none';
export const SOURCE_LABELS: Record<TempoSource, string> = { manual: 'Manual', tap: 'Tap tempo', external: 'External sync', audio: 'Detected from the audio', none: 'No tempo yet' };
export const MIN_BPM = 40;
export const MAX_BPM = 220;
/** Bars counted for phrase actions (the longest quantisation the owner asked for). */
export const MAX_PHRASE_BARS = 32;
export const QUANTIZE_STEPS = ['off', 'beat', 'bar', '2 bars', '4 bars', '8 bars', '16 bars', '32 bars'] as const;
export type QuantizeStep = (typeof QUANTIZE_STEPS)[number];
/** Subdivisions a modulation can follow, as multiples of one beat. */
export const DIVISIONS = ['4 beats', '2 beats', '1 beat', '1/2', '1/3', '1/4', '1/8'] as const;
export type Division = (typeof DIVISIONS)[number];
export const DIVISION_BEATS: Record<Division, number> = { '4 beats': 4, '2 beats': 2, '1 beat': 1, '1/2': 0.5, '1/3': 1 / 3, '1/4': 0.25, '1/8': 0.125 };

const clampBpm = (bpm: number): number => Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
/** Folds a tempo into the usable range by halving or doubling (a detector's 70 BPM and 140 BPM are the same music). */
export function foldBpm(bpm: number, lo = 70, hi = 170): number {
  if (!Number.isFinite(bpm) || bpm <= 0) return 0;
  let v = bpm;
  while (v < lo) v *= 2;
  while (v > hi) v /= 2;
  return v;
}

export type ClockState = {
  bpm: number;
  source: TempoSource;
  /** 0..1: how sure the clock is that bpm and phase are right. */
  confidence: number;
  /** Time of a beat the clock treats as beat 1 of a bar (the downbeat), in ms. */
  anchorMs: number;
  beatsPerBar: number;
  /** Half or double time is applied on top of the detected tempo. */
  timeScale: 0.5 | 1 | 2;
  /** The last time anything told the clock something (for "sync lost"). */
  lastEventMs: number;
  /** The last event, for the status line. */
  lastEvent: string;
};

export function newClock(nowMs = 0): ClockState {
  return { bpm: 120, source: 'none', confidence: 0, anchorMs: nowMs, beatsPerBar: 4, timeScale: 1, lastEventMs: 0, lastEvent: '' };
}

/** The tempo the clock actually runs at, with half/double time applied. */
export const effectiveBpm = (c: ClockState): number => clampBpm(c.bpm * c.timeScale);
export const beatMs = (c: ClockState): number => 60_000 / effectiveBpm(c);

// ---------------------------------------------------------------- where are we
export type Position = {
  /** Beats since the anchor, fractional. */
  beats: number;
  beatInBar: number; // 0-based, fractional
  bar: number; // 0-based count of bars since the anchor
  /** 0..1 through the current beat. */
  phase: number;
  /** 0-based bar within the current 32-bar phrase, and which bar of the current 4/8/16 group. */
  barInPhrase: number;
  isDownbeat: boolean;
};

export function positionAt(c: ClockState, nowMs: number): Position {
  const beats = (nowMs - c.anchorMs) / beatMs(c);
  const whole = Math.floor(beats);
  const barIndex = Math.floor(beats / c.beatsPerBar);
  return {
    beats, beatInBar: ((beats % c.beatsPerBar) + c.beatsPerBar) % c.beatsPerBar, bar: barIndex, phase: beats - whole,
    barInPhrase: ((barIndex % MAX_PHRASE_BARS) + MAX_PHRASE_BARS) % MAX_PHRASE_BARS, isDownbeat: ((whole % c.beatsPerBar) + c.beatsPerBar) % c.beatsPerBar === 0 && beats - whole < 0.08,
  };
}

/** A position in a division of the beat: 0..1 through each cycle, and which cycle (for beat-synchronised modulation). */
export function divisionPhase(c: ClockState, nowMs: number, division: Division): { phase: number; cycle: number } {
  const span = DIVISION_BEATS[division];
  const beats = (nowMs - c.anchorMs) / beatMs(c) / span;
  return { phase: beats - Math.floor(beats), cycle: Math.floor(beats) };
}

const STEP_BARS: Record<QuantizeStep, number> = { off: 0, beat: 0, bar: 1, '2 bars': 2, '4 bars': 4, '8 bars': 8, '16 bars': 16, '32 bars': 32 };

/**
 * The next moment an action should fire for a quantisation step: the next beat, or the next bar line that is a multiple of
 * the step counted from the downbeat of the phrase. `now` itself counts when it is within `graceMs` of a boundary (a press that
 * lands a few ms late is not pushed a whole bar). Returns `nowMs` for "off".
 */
export function nextBoundary(c: ClockState, nowMs: number, step: QuantizeStep, graceMs = 40): number {
  if (step === 'off') return nowMs;
  const bm = beatMs(c);
  const unit = step === 'beat' ? bm : bm * c.beatsPerBar * STEP_BARS[step];
  const n = (nowMs - c.anchorMs - graceMs) / unit;
  return c.anchorMs + Math.ceil(n) * unit;
}

/** How long until the next boundary, and a plain-language label for the display ("next bar, in 1.4 s"). */
export function untilBoundary(c: ClockState, nowMs: number, step: QuantizeStep): { ms: number; label: string } {
  const at = nextBoundary(c, nowMs, step);
  const ms = Math.max(0, at - nowMs);
  return { ms, label: step === 'off' ? 'now' : `next ${step === 'beat' ? 'beat' : step === 'bar' ? 'bar' : step}, in ${(ms / 1000).toFixed(1)} s` };
}

// ---------------------------------------------------------------- telling the clock things
const stamp = (c: ClockState, nowMs: number, what: string): ClockState => ({ ...c, lastEventMs: nowMs, lastEvent: what });

/** A tempo typed or set by hand. It always wins until the operator hands control back. */
export function setManual(c: ClockState, bpm: number, nowMs: number): ClockState {
  const v = clampBpm(bpm);
  // Keep the beat the operator is looking at where it is: re-anchor on the nearest beat so changing the tempo does not jump.
  const pos = positionAt(c, nowMs);
  const anchor = nowMs - pos.beats * (60_000 / (v * c.timeScale)) ;
  return stamp({ ...c, bpm: v, source: 'manual', confidence: 1, anchorMs: Number.isFinite(anchor) ? anchor : nowMs }, nowMs, `tempo set to ${v.toFixed(1)}`);
}

/** Taps: the average gap of the recent taps (older than 2.5 s starts again); the last tap is taken as a beat. */
export function tap(c: ClockState, taps: readonly number[], nowMs: number): { clock: ClockState; taps: number[] } {
  const recent = [...taps.filter((t) => nowMs - t < 2500), nowMs].slice(-8);
  if (recent.length < 2) return { clock: stamp(c, nowMs, 'tap'), taps: recent };
  const gaps = recent.slice(1).map((t, i) => t - recent[i]);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const spread = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length) / mean;
  const bpm = clampBpm(60_000 / mean / c.timeScale);
  return { clock: stamp({ ...c, bpm, source: 'tap', confidence: Math.max(0.2, Math.min(1, 1 - spread * 4)) * Math.min(1, recent.length / 4), anchorMs: nowMs - Math.round((nowMs - c.anchorMs) / (60_000 / (bpm * c.timeScale))) * (60_000 / (bpm * c.timeScale)) }, nowMs, `tap ${bpm.toFixed(1)}`), taps: recent };
}

/** The operator says "this is beat 1". */
export function setDownbeat(c: ClockState, nowMs: number): ClockState {
  return stamp({ ...c, anchorMs: nowMs }, nowMs, 'downbeat set');
}

/** Nudge the phase by milliseconds (a manual correction when the beat is a little early or late). */
export function nudge(c: ClockState, ms: number, nowMs: number): ClockState {
  return stamp({ ...c, anchorMs: c.anchorMs + ms }, nowMs, `nudged ${ms > 0 ? '+' : ''}${ms} ms`);
}

export function setTimeScale(c: ClockState, scale: 0.5 | 1 | 2, nowMs: number): ClockState {
  // Keep the current beat position while the speed changes.
  const pos = positionAt(c, nowMs);
  const next = { ...c, timeScale: scale };
  const anchor = nowMs - pos.beats * beatMs(next);
  return stamp({ ...next, anchorMs: anchor }, nowMs, scale === 1 ? 'normal time' : scale === 0.5 ? 'half time' : 'double time');
}

export function setBeatsPerBar(c: ClockState, n: number, nowMs: number): ClockState {
  const beats = Math.max(2, Math.min(12, Math.round(n)));
  return stamp({ ...c, beatsPerBar: beats }, nowMs, `${beats} beats to the bar`);
}

/**
 * A position from an external source (Link, MIDI clock, djay): its tempo and the time of a beat, and optionally which beat of
 * the bar it is. Used as-is: no guessing. `quantum` is the bar length in beats when the source says (Link's quantum).
 */
export function external(c: ClockState, input: { bpm: number; beatAtMs: number; beatInBar?: number; beatsPerBar?: number; confidence?: number }, nowMs: number): ClockState {
  const bpm = clampBpm(input.bpm);
  const beatsPerBar = input.beatsPerBar ? Math.max(2, Math.min(12, Math.round(input.beatsPerBar))) : c.beatsPerBar;
  const per = 60_000 / (bpm * c.timeScale);
  // When the source says which beat of the bar this is, the downbeat is known exactly; otherwise the beat grid is lined up with
  // the source's beat and the bar position the clock already had is kept.
  const anchor = typeof input.beatInBar === 'number' ? input.beatAtMs - input.beatInBar * per : input.beatAtMs - Math.round((input.beatAtMs - c.anchorMs) / per) * per;
  return stamp({ ...c, bpm, beatsPerBar, source: 'external', confidence: input.confidence ?? 1, anchorMs: anchor }, nowMs, `external tempo ${bpm.toFixed(1)}`);
}

// ---------------------------------------------------------------- audio onsets
/** A rolling window of onset times and the tempo they imply. Hold one per input. */
export type OnsetMemory = { onsets: number[] };
export const newOnsetMemory = (): OnsetMemory => ({ onsets: [] });

/**
 * Feeds one onset (a kick, or any strong transient) and returns the updated clock when a tempo can be trusted. The tempo is the
 * most common spacing among the last 16 onsets (a histogram of the gaps, folded to 70..170 BPM) and the beat the phase is
 * locked to is the most recent onset that fits it. A manual or external source is never overruled by the audio.
 */
export function onset(c: ClockState, memory: OnsetMemory, atMs: number, nowMs: number): ClockState {
  memory.onsets = [...memory.onsets.filter((t) => atMs - t < 12_000), atMs].slice(-16);
  if (c.source === 'manual' || (c.source === 'external' && nowMs - c.lastEventMs < 4000) || (c.source === 'tap' && nowMs - c.lastEventMs < 8000)) return c;
  if (memory.onsets.length < 6) return c;
  const gaps: number[] = [];
  for (let i = 0; i < memory.onsets.length; i += 1) for (let j = i + 1; j < Math.min(memory.onsets.length, i + 4); j += 1) {
    const g = foldBpm(60_000 / (memory.onsets[j] - memory.onsets[i]));
    if (g) gaps.push(g);
  }
  if (gaps.length < 6) return c;
  // The densest 3 BPM-wide bucket.
  let best = 0; let bestCount = 0;
  for (const g of gaps) { const count = gaps.filter((x) => Math.abs(x - g) <= 1.5).length; if (count > bestCount) { bestCount = count; best = g; } }
  const members = gaps.filter((x) => Math.abs(x - best) <= 1.5);
  const bpm = members.reduce((a, b) => a + b, 0) / members.length;
  const confidence = Math.min(1, (bestCount / gaps.length) * 1.15);
  if (confidence < 0.35) return c;
  const per = 60_000 / (bpm * c.timeScale);
  // Lock phase to the latest onset, but only nudge it: a steady beat does not jump around on every hit.
  const wanted = atMs - Math.round((atMs - c.anchorMs) / per) * per;
  const drift = ((wanted - c.anchorMs + per / 2) % per + per) % per - per / 2;
  const anchorMs = c.source === 'audio' ? c.anchorMs + drift * 0.15 : atMs - Math.round((atMs - c.anchorMs) / per) * per;
  return { ...c, bpm: clampBpm(bpm), source: 'audio', confidence: c.source === 'audio' ? c.confidence * 0.7 + confidence * 0.3 : confidence, anchorMs, lastEventMs: nowMs, lastEvent: `onset (${bpm.toFixed(1)} BPM)` };
}

/** A plain statement of the clock, for a status panel: only what is true. */
export function describe(c: ClockState, nowMs: number): { source: string; bpm: string; confidence: string; position: string; lastEvent: string; healthy: boolean } {
  const pos = positionAt(c, nowMs);
  const age = c.lastEvent ? (nowMs - c.lastEventMs) / 1000 : null;
  const stale = c.source !== 'manual' && c.source !== 'none' && age !== null && age > 6;
  return {
    source: SOURCE_LABELS[c.source], bpm: c.source === 'none' ? '—' : effectiveBpm(c).toFixed(1),
    confidence: c.source === 'none' ? 'none' : c.confidence >= 0.75 ? 'high' : c.confidence >= 0.4 ? 'medium' : 'low',
    position: c.source === 'none' ? '—' : `bar ${pos.bar + 1}, beat ${Math.floor(pos.beatInBar) + 1} of ${c.beatsPerBar} (phrase bar ${pos.barInPhrase + 1} of ${MAX_PHRASE_BARS})`,
    lastEvent: c.lastEvent ? `${c.lastEvent}${age !== null ? `, ${age.toFixed(1)} s ago` : ''}` : 'nothing yet', healthy: !stale,
  };
}
