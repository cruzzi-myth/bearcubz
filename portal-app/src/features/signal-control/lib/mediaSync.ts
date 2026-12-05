// Tempo-synchronised media playback (the owner's "Tempo-Synchronized Animation Playback"): how fast a cinematic, a variation, a
// GIF-derived animation or any animated layer plays, as a function of the tempo. Pure: it is given the tempo and the clock and
// answers with a speed; it owns no timer and touches no media.
//
// What was found before this existed (see the Stage report): the Sync Engine's BPM and Beat Sync drove *effects* (pulses), the
// scheduler (cues arrive on a beat) and quantised look recall. Media speed was a separate, manual number (`program.rate` for the
// cinematic, `item.speed` for an overlay) that nothing connected to the tempo. This module is that connection, and it is OFF by
// default: every existing asset stays free-running.
//
// Two different things, kept apart on screen and in the code:
//   EFFECT synchronisation - Beat Sync: pulses and quantised actions follow the beat (lib/tempo.ts, lib/beatClock.ts).
//   MEDIA synchronisation  - this module: the playback speed of pictures and video follows the tempo.

import { MIN_BPM, MAX_BPM } from './beatClock.ts';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback);

// ---------------------------------------------------------------- the modes
export const SYNC_MODES = ['free', 'manual', 'bpm', 'beat', 'bar', 'phrase', 'audio', 'hybrid'] as const;
export type SyncMode = (typeof SYNC_MODES)[number];
export const SYNC_MODE_LABELS: Record<SyncMode, string> = {
  free: 'Free running', manual: 'Manual speed', bpm: 'BPM synchronised', beat: 'Beat synchronised', bar: 'Bar synchronised', phrase: 'Phrase synchronised', audio: 'Audio-reactive speed', hybrid: 'Hybrid (tempo and audio)',
};
export const SYNC_MODE_HINTS: Record<SyncMode, string> = {
  free: 'Plays at its own speed, as before. The default.',
  manual: 'Plays at the speed set here, whatever the tempo.',
  bpm: 'Speed = engine BPM ÷ the animation’s reference BPM. Needs a reference BPM: an animation has no tempo of its own until you say so.',
  beat: 'One pass of the animation lasts a whole number of beats (quarter beat to four beats).',
  bar: 'One pass lasts one, two or four bars.',
  phrase: 'One pass lasts eight, sixteen or thirty-two bars.',
  audio: 'Speed follows the loudness of the music around the manual speed.',
  hybrid: 'Follows the tempo, with the audio adding a little life on top.',
};

/** Loop lengths, in beats. A bar is taken as four beats unless the clock says otherwise. */
export const LOOP_LENGTHS = [
  { id: 'q', label: 'Quarter beat', beats: 0.25, group: 'beat' }, { id: 'h', label: 'Half beat', beats: 0.5, group: 'beat' }, { id: '1', label: 'One beat', beats: 1, group: 'beat' },
  { id: '2', label: 'Two beats', beats: 2, group: 'beat' }, { id: '4', label: 'Four beats', beats: 4, group: 'beat' },
  { id: 'bar', label: 'One bar', bars: 1, group: 'bar' }, { id: '2bar', label: 'Two bars', bars: 2, group: 'bar' }, { id: '4bar', label: 'Four bars', bars: 4, group: 'bar' },
  { id: '8bar', label: 'Eight bars', bars: 8, group: 'phrase' }, { id: '16bar', label: 'Sixteen bars', bars: 16, group: 'phrase' }, { id: '32bar', label: 'Thirty-two bars', bars: 32, group: 'phrase' },
] as const;
export type LoopId = (typeof LOOP_LENGTHS)[number]['id'];
export const LOOP_IDS = LOOP_LENGTHS.map((l) => l.id) as readonly LoopId[];
export const loopBeats = (id: LoopId, beatsPerBar = 4): number => { const l = LOOP_LENGTHS.find((x) => x.id === id)!; return 'beats' in l ? l.beats : l.bars * beatsPerBar; };
export const loopLabel = (id: LoopId): string => LOOP_LENGTHS.find((l) => l.id === id)!.label;
const DEFAULT_LOOP: Partial<Record<SyncMode, LoopId>> = { beat: '1', bar: 'bar', phrase: '8bar', hybrid: 'bar' };
const GROUP_OF_MODE: Partial<Record<SyncMode, 'beat' | 'bar' | 'phrase'>> = { beat: 'beat', bar: 'bar', phrase: 'phrase' };

// ---------------------------------------------------------------- the settings
export type MediaSync = {
  mode: SyncMode;
  /** The tempo this animation "belongs to", when it has one (0 = none set). Only an operator's statement: never assumed. */
  refBpm: number;
  /** Multiplies the synchronised speed (and is the speed itself in Manual mode). */
  multiplier: number;
  minRate: number;
  maxRate: number;
  /** Half time plays at half the speed of the beat, double time at twice. */
  timeScale: 0.5 | 1 | 2;
  /** Plays backwards where the media can (animations and generators; a browser cannot play video backwards smoothly). */
  reverse: boolean;
  /** 0 follows tempo changes at once; higher eases into them (no abrupt jumps). */
  smoothing: number;
  /** For Beat, Bar, Phrase and Hybrid: how long one pass lasts. */
  loop: LoopId;
  /** Start each pass on the downbeat, and keep it there. */
  downbeat: boolean;
  /** Gently trim the speed to correct drift against the beat instead of letting it wander. */
  phaseCorrect: boolean;
  /** How far the audio moves the speed in Audio-reactive and Hybrid modes (0..1). */
  audioDepth: number;
};
export const DEFAULT_SYNC: MediaSync = { mode: 'free', refBpm: 0, multiplier: 1, minRate: 0.25, maxRate: 4, timeScale: 1, reverse: false, smoothing: 0.7, loop: '1', downbeat: false, phaseCorrect: true, audioDepth: 0.5 };
/** What can be set at one level; anything left out is inherited from the level above (global → preset → variation → instance). */
export type SyncLevel = Partial<MediaSync>;
export const SYNC_LIMITS = { refBpm: [0, MAX_BPM * 1.4], multiplier: [0.1, 8], minRate: [0.05, 1], maxRate: [1, 8], smoothing: [0, 0.95], audioDepth: [0, 1] } as const;
/** With flash safety on, playback never runs faster than this, at any setting: speed changes movement, and a faster loop flashes faster. */
export const SAFE_MAX_RATE = 2;

export function normalizeSyncLevel(raw: unknown): SyncLevel | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: SyncLevel = {};
  if ((SYNC_MODES as readonly string[]).includes(r.mode as string)) out.mode = r.mode as SyncMode;
  if (typeof r.refBpm === 'number' && Number.isFinite(r.refBpm)) out.refBpm = r.refBpm <= 0 ? 0 : clamp(r.refBpm, MIN_BPM / 2, MAX_BPM * 1.4);
  if (typeof r.multiplier === 'number') out.multiplier = num(r.multiplier, ...SYNC_LIMITS.multiplier, 1);
  if (typeof r.minRate === 'number') out.minRate = num(r.minRate, ...SYNC_LIMITS.minRate, 0.25);
  if (typeof r.maxRate === 'number') out.maxRate = num(r.maxRate, ...SYNC_LIMITS.maxRate, 4);
  if (r.timeScale === 0.5 || r.timeScale === 1 || r.timeScale === 2) out.timeScale = r.timeScale;
  if (typeof r.reverse === 'boolean') out.reverse = r.reverse;
  if (typeof r.smoothing === 'number') out.smoothing = num(r.smoothing, ...SYNC_LIMITS.smoothing, 0.7);
  if ((LOOP_IDS as readonly string[]).includes(r.loop as string)) out.loop = r.loop as LoopId;
  if (typeof r.downbeat === 'boolean') out.downbeat = r.downbeat;
  if (typeof r.phaseCorrect === 'boolean') out.phaseCorrect = r.phaseCorrect;
  if (typeof r.audioDepth === 'number') out.audioDepth = num(r.audioDepth, ...SYNC_LIMITS.audioDepth, 0.5);
  if (out.minRate !== undefined && out.maxRate !== undefined && out.minRate > out.maxRate) out.minRate = out.maxRate;
  return Object.keys(out).length ? out : undefined;
}

/** Levels from the broadest to the narrowest; the narrowest that says something wins. A level that says nothing inherits. */
export function resolveSync(chain: readonly (SyncLevel | undefined)[]): MediaSync {
  const merged: MediaSync = { ...DEFAULT_SYNC };
  for (const level of chain) if (level) for (const [k, v] of Object.entries(level)) if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
  merged.minRate = Math.min(merged.minRate, merged.maxRate);
  return merged;
}
/** Which level a setting comes from (for the "inherited from…" labels). */
export function originOf(key: keyof MediaSync, chain: readonly { name: string; level: SyncLevel | undefined }[]): string {
  for (let i = chain.length - 1; i >= 0; i -= 1) if (chain[i].level && chain[i].level![key] !== undefined) return chain[i].name;
  return 'default';
}

// ---------------------------------------------------------------- what is playing
export type MediaKind = 'video' | 'animation' | 'generator';
export type SyncContext = {
  /** The engine tempo and the beat the clock treats as beat 1 (the downbeat), and the time now. */
  engineBpm: number; anchorMs: number; nowMs: number; beatsPerBar: number;
  /** Whether the tempo is meant: false when nothing has set a tempo (Manual default, never touched). */
  hasTempo: boolean;
  /** One pass of the media, in seconds at normal speed; 0 when not known yet. */
  durationSec: number;
  /** The operator's own speed for this media (the cinematic's rate control, an overlay's animation speed). */
  manualRate: number;
  audioLevel: number | null;
  flashSafety: boolean;
  kind: MediaKind;
};
export type SyncStatus = 'free' | 'manual' | 'locked' | 'needs-reference' | 'needs-duration' | 'no-tempo' | 'limited' | 'audio';
export type SyncResult = {
  /** The speed wanted (signed: negative plays backwards). Before smoothing. */
  rate: number;
  status: SyncStatus;
  /** One plain sentence for the panel. */
  note: string;
  /** The loop this resolves to in seconds of real time, when there is one. */
  loopSec: number | null;
  loop: LoopId | null;
  limited: boolean;
};

export const reverseSupported = (kind: MediaKind): boolean => kind !== 'video';

export function targetRate(s: MediaSync, c: SyncContext): SyncResult {
  const base = (rate: number, status: SyncStatus, note: string, loop: LoopId | null = null, loopSec: number | null = null): SyncResult => finish(s, c, rate, status, note, loop, loopSec);
  const tempo = clamp(c.engineBpm, MIN_BPM, MAX_BPM);
  const beatSec = 60 / (tempo * s.timeScale);
  switch (s.mode) {
    case 'free': return base(c.manualRate, 'free', 'Free running: its own speed.');
    case 'manual': return base(s.multiplier, 'manual', `Manual speed ${s.multiplier.toFixed(2)}×.`);
    case 'bpm': {
      if (!(s.refBpm > 0)) return base(c.manualRate, 'needs-reference', 'Set a reference BPM for this animation: it has no tempo of its own until you do. Playing free meanwhile.');
      if (!c.hasTempo) return base(c.manualRate, 'no-tempo', 'No tempo is set yet. Playing free meanwhile.');
      return base((tempo * s.timeScale / s.refBpm) * s.multiplier, 'locked', `${tempo.toFixed(1)} BPM ÷ reference ${s.refBpm.toFixed(1)} BPM.`);
    }
    case 'audio': {
      const level = c.audioLevel ?? 0.5;
      return base(c.manualRate * (1 + (level - 0.5) * 2 * s.audioDepth), c.audioLevel === null ? 'no-tempo' : 'audio', c.audioLevel === null ? 'No audio input: playing at the manual speed.' : 'Speed follows the loudness.');
    }
    default: {
      // beat, bar, phrase, hybrid: one pass lasts a chosen number of beats.
      const group = GROUP_OF_MODE[s.mode];
      const loop: LoopId = (group ? LOOP_LENGTHS.find((l) => l.id === s.loop && l.group === group) : LOOP_LENGTHS.find((l) => l.id === s.loop)) ? s.loop : DEFAULT_LOOP[s.mode]!;
      if (s.mode === 'hybrid' && s.refBpm > 0 && c.hasTempo) {
        const tempoRate = (tempo * s.timeScale / s.refBpm) * s.multiplier;
        const lift = c.audioLevel === null ? 1 : 1 + (c.audioLevel - 0.5) * 0.4 * s.audioDepth;
        return base(tempoRate * lift, 'locked', `${tempo.toFixed(1)} BPM ÷ reference ${s.refBpm.toFixed(1)} BPM, with the audio on top.`);
      }
      if (!c.hasTempo) return base(c.manualRate, 'no-tempo', 'No tempo is set yet. Playing free meanwhile.');
      if (!(c.durationSec > 0)) return base(c.manualRate, 'needs-duration', 'The length of this animation is not known yet. Playing free meanwhile.');
      const loopSec = loopBeats(loop, c.beatsPerBar) * beatSec;
      const lift = s.mode === 'hybrid' && c.audioLevel !== null ? 1 + (c.audioLevel - 0.5) * 0.4 * s.audioDepth : 1;
      return base((c.durationSec / loopSec) * s.multiplier * lift, 'locked', `One pass (${c.durationSec.toFixed(2)} s) fits ${loopLabel(loop).toLowerCase()} (${loopSec.toFixed(2)} s).`, loop, loopSec);
    }
  }
}

function finish(s: MediaSync, c: SyncContext, rate: number, status: SyncStatus, note: string, loop: LoopId | null, loopSec: number | null): SyncResult {
  const lo = Math.min(s.minRate, s.maxRate); let hi = s.maxRate;
  let limited = false;
  if (c.flashSafety && hi > SAFE_MAX_RATE) hi = SAFE_MAX_RATE;
  let r = Math.abs(rate);
  if (status === 'locked' || status === 'audio' || status === 'manual') {
    const bounded = clamp(r, lo, hi);
    if (bounded !== r) limited = true;
    r = bounded;
  } else if (c.flashSafety && r > SAFE_MAX_RATE) { r = SAFE_MAX_RATE; limited = true; }
  let signed = rate < 0 ? -r : r;
  let extra = '';
  if (s.reverse) { if (reverseSupported(c.kind)) signed = -signed; else extra = ' Reverse is not available for video.'; }
  return { rate: signed, status: limited && status === 'locked' ? 'limited' : status, note: `${note}${limited ? ` Limited to ${lo.toFixed(2)}–${hi.toFixed(2)}×${c.flashSafety && s.maxRate > SAFE_MAX_RATE ? ' (flash safety caps speed at 2×)' : ''}.` : ''}${extra}`, loopSec, loop, limited };
}

// ---------------------------------------------------------------- no abrupt jumps
/** The speed to use this tick: it moves toward the wanted speed, never faster than `maxChange` per second (rate units). */
export function stepRate(previous: number, wanted: number, dtMs: number, smoothing: number, maxChange = 4): number {
  const dt = clamp(dtMs, 0, 250);
  if (!Number.isFinite(previous)) return wanted;
  const tau = smoothing <= 0 ? 0 : 60 + smoothing * 2400;
  const eased = tau === 0 ? wanted : previous + (wanted - previous) * (1 - Math.exp(-dt / tau));
  const cap = maxChange * (dt / 1000);
  return clamp(eased, previous - cap, previous + cap);
}

// ---------------------------------------------------------------- phase: starting on the downbeat and staying there
export type PhasePlan = { trim: number; seekTo: number | null; errorSec: number; desiredSec: number };
/**
 * For the musical-loop modes with downbeat alignment: where the media should be now (one pass per loop, starting on the
 * anchor beat), how far it is from there, a small speed trim that closes the gap without a seek, and, only when the gap is
 * large and `canSeek` (and it has been a while since the last seek), a position to jump to. Seeks are rationed: a decoder
 * that is asked to seek constantly becomes unstable.
 */
export function phasePlan(loop: LoopId, c: SyncContext, s: MediaSync, loopSec: number, actualSec: number, lastSeekMs: number, canSeek: boolean): PhasePlan {
  const duration = c.durationSec;
  const beatSec = 60 / (clamp(c.engineBpm, MIN_BPM, MAX_BPM) * s.timeScale);
  const loopLen = loopBeats(loop, c.beatsPerBar) * beatSec;
  void loopSec;
  const sinceAnchor = (c.nowMs - c.anchorMs) / 1000;
  const into = ((sinceAnchor % loopLen) + loopLen) % loopLen;
  const desired = (into / loopLen) * duration;
  let err = desired - (((actualSec % duration) + duration) % duration);
  err = ((err + duration / 2) % duration + duration) % duration - duration / 2;
  const trim = clamp(err / duration * 1.5, -0.06, 0.06);
  const seek = canSeek && Math.abs(err) > duration * 0.25 && c.nowMs - lastSeekMs > 2000;
  return { trim, seekTo: seek ? desired : null, errorSec: err, desiredSec: desired };
}

// ---------------------------------------------------------------- what the operator sees
export type SyncReadout = { original: string; effective: string; reference: string; engineBpm: string; loop: string; status: string; mode: string };
export function readout(s: MediaSync, c: SyncContext, result: SyncResult, appliedRate: number): SyncReadout {
  const f = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}×`;
  return {
    mode: SYNC_MODE_LABELS[s.mode], original: f(c.manualRate), effective: f(appliedRate),
    reference: s.refBpm > 0 ? `${s.refBpm.toFixed(1)} BPM` : 'none set', engineBpm: c.hasTempo ? `${c.engineBpm.toFixed(1)} BPM${s.timeScale === 0.5 ? ' (half time)' : s.timeScale === 2 ? ' (double time)' : ''}` : 'not set',
    loop: result.loop ? `${loopLabel(result.loop)} = ${result.loopSec!.toFixed(2)} s` : 'n/a', status: result.note,
  };
}
