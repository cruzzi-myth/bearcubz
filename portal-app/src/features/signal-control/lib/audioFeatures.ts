// Advanced audio analysis (Stage G.1, G.2): six frequency bands, kick / snare / percussion hits, spectral change, any-onset,
// loudness / RMS / peak, a slow energy envelope, tempo with a confidence, and a downbeat estimate with a confidence.
// Pure: it is handed one analyser frame (byte spectrum + byte waveform) and the time, and returns numbers.
//
// What this is NOT: a transcription. Every hit and every tempo is an ESTIMATE from energy changes in frequency ranges; a
// snare and a clap look alike, a bass-heavy sample can look like a kick, and a steady four-on-the-floor kick carries no
// downbeat information at all. The estimates therefore come with a confidence, and the downbeat is reported as unknown
// (null) until the evidence for one beat of the bar stands out.
import { bandLevel, clamp01 } from './analysis.ts';
import type { SourceValues } from './modulation.ts';

export const BAND_RANGES = { sub: [20, 60], bass: [60, 250], lowMid: [250, 500], mid: [500, 2000], highMid: [2000, 4000], high: [4000, 16000] } as const;
/** Ranges the hit detectors listen to (narrower than the bands, so a kick is not confused with a bass line's upper notes). */
export const HIT_RANGES = { kick: [40, 120], snareBody: [180, 400], snareCrack: [2000, 5000], percussion: [6000, 14000] } as const;

const PULSE_MS = { kick: 240, snare: 200, percussion: 120, onset: 160 } as const;
const REFRACTORY_MS = { kick: 180, snare: 150, percussion: 60, onset: 70 } as const;

type Hit = 'kick' | 'snare' | 'percussion' | 'onset';
type OnsetTrack = { avg: number; prev: number; lastAt: number; lastStrength: number };
const newTrack = (): OnsetTrack => ({ avg: 0, prev: 0, lastAt: -1e9, lastStrength: 0 });

export type FeatureState = {
  tracks: Record<Hit, OnsetTrack>;
  lastBins: Float32Array | null;
  fluxAvg: number;
  fluxSmooth: number;
  energy: number;
  lastAt: number;
  /** Kick (or, with no kick, any-onset) times and strengths, newest last. */
  beats: { at: number; strength: number }[];
};
export const newFeatureState = (): FeatureState => ({ tracks: { kick: newTrack(), snare: newTrack(), percussion: newTrack(), onset: newTrack() }, lastBins: null, fluxAvg: 0, fluxSmooth: 0, energy: 0, lastAt: -1e9, beats: [] });

export type TempoEstimate = { bpm: number | null; confidence: number; basedOn: 'kick' | 'onsets' | null };
export type DownbeatEstimate = { confidence: number; /** The time of a beat that is estimated to be the bar's first; null while nothing stands out. */ anchorMs: number | null };
export type FeatureFrame = { values: SourceValues; tempo: TempoEstimate; downbeat: DownbeatEstimate; energy: number; hits: Record<Hit, boolean> };

/** Rising past an adaptive floor, with a refractory period. Mutates the track; returns whether a hit started now. */
function onset(track: OnsetTrack, hit: Hit, value: number, nowMs: number, dtMs: number): boolean {
  const rate = 1 - Math.exp(-dtMs / 900);
  const rose = value - track.prev;
  const fired = rose > 0.06 && value > track.avg * 1.3 + 0.06 && nowMs - track.lastAt >= REFRACTORY_MS[hit];
  track.prev = value;
  track.avg += (value - track.avg) * rate;
  if (fired) { track.lastAt = nowMs; track.lastStrength = clamp01(value); }
  return fired;
}
const pulse = (track: OnsetTrack, hit: Hit, nowMs: number): number => clamp01(1 - (nowMs - track.lastAt) / PULSE_MS[hit]) * (0.5 + 0.5 * track.lastStrength);

/** Tempo from the gaps between hits: they must agree (within 8% of the median) before a tempo is reported. */
export function tempoFrom(times: readonly number[]): { bpm: number; confidence: number } | null {
  if (times.length < 5) return null;
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((g) => g > 200 && g < 2000).sort((a, b) => a - b);
  if (gaps.length < 4) return null;
  const median = gaps[Math.floor(gaps.length / 2)];
  // Hits are timed to a display frame (about 17 to 33 ms), so a perfectly steady kick still jitters by that much: allow it.
  const tolerance = Math.max(median * 0.08, 50);
  const agree = gaps.filter((g) => Math.abs(g - median) <= tolerance).length / gaps.length;
  if (agree < 0.6) return null;
  let bpm = 60000 / median;
  while (bpm < 70) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  return { bpm: Math.round(bpm * 10) / 10, confidence: clamp01(agree * Math.min(1, gaps.length / 10)) };
}

/**
 * Which beat of a four-beat bar is the first? Each hit is assigned a beat slot from its time relative to the first hit and
 * the tempo; the slot whose hits are clearly the strongest (or the only one with a snare-free low hit) is the downbeat. A
 * steady pattern of equal hits gives no answer: confidence 0 and no anchor.
 */
export function downbeatFrom(beats: readonly { at: number; strength: number }[], bpm: number | null): DownbeatEstimate {
  if (!bpm || beats.length < 12) return { confidence: 0, anchorMs: null };
  const beatMs = 60000 / bpm;
  const t0 = beats[0].at;
  const sums = [0, 0, 0, 0]; const counts = [0, 0, 0, 0];
  for (const b of beats) { const slot = ((Math.round((b.at - t0) / beatMs) % 4) + 4) % 4; sums[slot] += b.strength; counts[slot] += 1; }
  if (counts.some((c) => c < 2)) return { confidence: 0, anchorMs: null };
  const means = sums.map((s, i) => s / counts[i]);
  const best = means.indexOf(Math.max(...means));
  const others = means.filter((_, i) => i !== best);
  const rest = others.reduce((s, v) => s + v, 0) / others.length;
  const confidence = clamp01((means[best] - rest) / Math.max(0.05, means[best]) * 2);
  if (confidence < 0.2) return { confidence, anchorMs: null };
  const last = beats[beats.length - 1].at;
  const slotNow = ((Math.round((last - t0) / beatMs) % 4) + 4) % 4;
  return { confidence, anchorMs: last - ((slotNow - best + 4) % 4) * beatMs };
}

const COARSE = 24;
/** One analyser frame in, one feature frame out. `bins` is getByteFrequencyData, `wave` is getByteTimeDomainData. */
export function stepFeatures(state: FeatureState, bins: ArrayLike<number>, wave: ArrayLike<number>, sampleRate: number, nowMs: number): FeatureFrame {
  const dt = Math.min(250, Math.max(1, nowMs - state.lastAt));
  const first = state.lastAt < 0;
  state.lastAt = nowMs;
  const band = (r: readonly [number, number]) => bandLevel(bins, sampleRate, r[0], r[1]);
  const sub = band(BAND_RANGES.sub), bass = band(BAND_RANGES.bass), lowMid = band(BAND_RANGES.lowMid), mid = band(BAND_RANGES.mid), highMid = band(BAND_RANGES.highMid), high = band(BAND_RANGES.high);

  let squares = 0; let peak = 0;
  for (let i = 0; i < wave.length; i += 1) { const s = (wave[i] - 128) / 128; squares += s * s; if (Math.abs(s) > peak) peak = Math.abs(s); }
  const rms = Math.sqrt(squares / Math.max(1, wave.length));
  const loudness = clamp01(rms * 2);

  // Spectral change: how much more energy there is now than a frame ago, over coarse log-spaced slices.
  const coarse = new Float32Array(COARSE);
  const hz = sampleRate / (bins.length * 2);
  for (let k = 0; k < COARSE; k += 1) {
    const lo = Math.floor((30 * Math.pow(16000 / 30, k / COARSE)) / hz); const hi = Math.max(lo + 1, Math.ceil((30 * Math.pow(16000 / 30, (k + 1) / COARSE)) / hz));
    let sum = 0; for (let i = lo; i < Math.min(hi, bins.length); i += 1) sum += bins[i];
    coarse[k] = sum / Math.max(1, Math.min(hi, bins.length) - lo) / 255;
  }
  let flux = 0;
  if (state.lastBins) for (let k = 0; k < COARSE; k += 1) flux += Math.max(0, coarse[k] - state.lastBins[k]);
  state.lastBins = coarse;
  flux = clamp01(flux / 3);
  // A fast rise and a 150 ms fall, so a short change is seen rather than averaged away.
  state.fluxSmooth = Math.max(flux, state.fluxSmooth * Math.exp(-dt / 150));

  const hits: Record<Hit, boolean> = { kick: false, snare: false, percussion: false, onset: false };
  if (!first) {
    const snareLevel = (band(HIT_RANGES.snareBody) + band(HIT_RANGES.snareCrack)) / 2;
    hits.kick = onset(state.tracks.kick, 'kick', band(HIT_RANGES.kick), nowMs, dt);
    hits.snare = onset(state.tracks.snare, 'snare', snareLevel, nowMs, dt);
    hits.percussion = onset(state.tracks.percussion, 'percussion', band(HIT_RANGES.percussion), nowMs, dt);
    hits.onset = onset(state.tracks.onset, 'onset', flux, nowMs, dt);
    state.fluxAvg += (flux - state.fluxAvg) * (1 - Math.exp(-dt / 900));
  }
  state.energy += (loudness - state.energy) * (1 - Math.exp(-dt / 2500));

  if (hits.kick) state.beats.push({ at: nowMs, strength: state.tracks.kick.lastStrength });
  else if (hits.onset && !state.beats.length) state.beats.push({ at: nowMs, strength: state.tracks.onset.lastStrength });
  while (state.beats.length > 48) state.beats.shift();
  if (state.beats.length && nowMs - state.beats[state.beats.length - 1].at > 4000) state.beats.length = 0;

  const kickTimes = state.beats.map((b) => b.at);
  const estimate = tempoFrom(kickTimes);
  const tempo: TempoEstimate = estimate ? { bpm: estimate.bpm, confidence: estimate.confidence, basedOn: 'kick' } : { bpm: null, confidence: 0, basedOn: null };
  const downbeat = downbeatFrom(state.beats, tempo.bpm);

  return {
    values: {
      sub, bass, lowMid, mid, highMid, high, loudness, rms: clamp01(rms * 2), peak: clamp01(peak), flux: state.fluxSmooth,
      kick: pulse(state.tracks.kick, 'kick', nowMs), snare: pulse(state.tracks.snare, 'snare', nowMs), percussion: pulse(state.tracks.percussion, 'percussion', nowMs), onset: pulse(state.tracks.onset, 'onset', nowMs),
    },
    tempo, downbeat, energy: state.energy, hits,
  };
}
