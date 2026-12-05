// Audio Input Studio maths: input gain, noise gate, clipping and the SIMULATED test signal. Pure — unit-tested in
// tests/security/signalControlAudioInput.test.mjs. Nothing here touches a device; the engine applies the numbers.
import { clamp01, type AudioLevels } from './analysis.ts';

export type AudioInputSettings = {
  /** Linear gain applied before analysis (1 = unchanged). */
  gain: number;
  /** Levels at or below this (0..0.6) are treated as silence, with a little hysteresis so it does not chatter. */
  gate: number;
  /** Milliseconds the visuals are held behind the audio analysis, to line up with what the room hears (lib/audioDelay.ts). */
  visualDelayMs: number;
};

export const DEFAULT_AUDIO_INPUT: AudioInputSettings = { gain: 1, gate: 0, visualDelayMs: 0 };
export const AUDIO_INPUT_LIMITS = { gain: [0.1, 4], gate: [0, 0.6], visualDelayMs: [0, 400] } as const;

const num = (v: unknown, fallback: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

export function normalizeAudioInput(raw: unknown): AudioInputSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { gain: num(r.gain, 1, AUDIO_INPUT_LIMITS.gain[0], AUDIO_INPUT_LIMITS.gain[1]), gate: num(r.gate, 0, AUDIO_INPUT_LIMITS.gate[0], AUDIO_INPUT_LIMITS.gate[1]), visualDelayMs: Math.round(num(r.visualDelayMs, 0, AUDIO_INPUT_LIMITS.visualDelayMs[0], AUDIO_INPUT_LIMITS.visualDelayMs[1])) };
}

/** Gain as the operator reads it. */
export const gainLabel = (gain: number): string => `${(20 * Math.log10(Math.max(0.01, gain))).toFixed(1)} dB`;

/** Largest absolute sample in getByteTimeDomainData output (0..1). */
export function peakOf(bytes: ArrayLike<number>): number {
  let peak = 0;
  for (let i = 0; i < bytes.length; i += 1) { const v = Math.abs((bytes[i] - 128) / 128); if (v > peak) peak = v; }
  return clamp01(peak);
}

/** An 8-bit time-domain sample at full scale reads 0 or 255, so 0.98 and above is clipping. */
export const CLIP_PEAK = 0.98;
export const isClipping = (peak: number): boolean => peak >= CLIP_PEAK;

export type ClipState = { lastClipAt: number; count: number };
export const newClipState = (): ClipState => ({ lastClipAt: -1e9, count: 0 });
/** The indicator stays lit for `holdMs` after the last clip so a brief peak is still seen. */
export function stepClip(state: ClipState, peak: number, nowMs: number, holdMs = 1500): { lit: boolean; count: number } {
  if (isClipping(peak)) { if (nowMs - state.lastClipAt > 100) state.count += 1; state.lastClipAt = nowMs; }
  return { lit: nowMs - state.lastClipAt < holdMs, count: state.count };
}

export type GateState = { open: boolean };
export const newGateState = (): GateState => ({ open: false });

/** Silences levels while the overall level is under the gate (opens at the gate, closes 25% below it). The beat and the
 *  detected tempo are kept only while the gate is open, so a noisy empty input cannot fake a beat. */
export function applyGate(levels: AudioLevels, gate: number, state: GateState): AudioLevels {
  if (gate <= 0) { state.open = true; return levels; }
  if (state.open ? levels.level < gate * 0.75 : levels.level >= gate) state.open = !state.open;
  if (state.open) return levels;
  return { ...levels, sub: 0, bass: 0, mid: 0, high: 0, level: 0, beat: 0, detectedBpm: null, spectrum: levels.spectrum.map(() => 0), waveform: levels.waveform.map(() => 0) };
}

// ------------------------------------------------------------------ the SIMULATED test signal
export const TEST_SIGNALS = [
  { id: 'kick', label: 'Kick drum (4 on the floor)' },
  { id: 'house', label: 'House beat (kick, hats, bass note)' },
  { id: 'sweep', label: 'Frequency sweep' },
  { id: 'silence', label: 'Silence' },
] as const;
export type TestSignalId = (typeof TEST_SIGNALS)[number]['id'];
export const isTestSignal = (v: unknown): v is TestSignalId => TEST_SIGNALS.some((t) => t.id === v);

/** Amplitude envelope of a kick at `ageMs` after its start: a fast attack and an exponential decay. */
export const kickEnvelope = (ageMs: number): number => (ageMs < 0 ? 0 : ageMs < 3 ? ageMs / 3 : Math.exp(-(ageMs - 3) / 90));
/** Kick pitch (Hz): drops quickly from 120 to 50 Hz. */
export const kickPitch = (ageMs: number): number => 50 + 70 * Math.exp(-Math.max(0, ageMs) / 35);
/** Beat length at a tempo. */
export const beatMs = (bpm: number): number => 60000 / Math.min(300, Math.max(30, bpm));

/** One sample of the test signal at time `tSec`, at `bpm` (for the offline checks; the engine uses Web Audio nodes for the same shape). */
export function testSample(id: TestSignalId, tSec: number, bpm: number): number {
  if (id === 'silence') return 0;
  const beat = beatMs(bpm) / 1000;
  const into = (tSec % beat) * 1000;
  if (id === 'kick') return 0.9 * kickEnvelope(into) * Math.sin(2 * Math.PI * kickPitch(into) * (into / 1000));
  if (id === 'sweep') { const f = 40 * Math.pow(2, ((tSec % 8) / 8) * 9); return 0.5 * Math.sin(2 * Math.PI * f * tSec); }
  const offBeat = ((tSec + beat / 2) % beat) * 1000;
  const hat = offBeat < 40 ? (Math.sin(tSec * 91357) * 0.5 + Math.sin(tSec * 130171) * 0.5) * 0.25 * (1 - offBeat / 40) : 0;
  const bass = 0.25 * Math.sin(2 * Math.PI * 55 * tSec);
  return 0.8 * kickEnvelope(into) * Math.sin(2 * Math.PI * kickPitch(into) * (into / 1000)) + hat + bass * (into < beat * 500 ? 1 : 0.4);
}
