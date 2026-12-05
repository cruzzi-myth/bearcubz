// Audio-feature maths and the flash-safety limiter. Pure — unit-tested in tests/security/signalControlAnalysis.test.mjs.
export const BANDS = { sub: [20, 60], bass: [60, 250], mid: [250, 4000], high: [4000, 16000] } as const;
export const SPECTRUM_BARS = 64;
export const WAVEFORM_POINTS = 128;

export type AudioLevels = {
  sub: number; bass: number; mid: number; high: number; level: number;
  /** 1 at a detected onset, decaying to 0. */
  beat: number;
  /** Tempo estimated from detected onsets, or null until enough consistent beats were heard. */
  detectedBpm: number | null;
  spectrum: number[]; // 0..1, SPECTRUM_BARS, logarithmically spaced
  waveform: number[]; // -1..1, WAVEFORM_POINTS
};

export const SILENT_LEVELS: AudioLevels = {
  sub: 0, bass: 0, mid: 0, high: 0, level: 0, beat: 0, detectedBpm: null,
  spectrum: Array.from({ length: SPECTRUM_BARS }, () => 0),
  waveform: Array.from({ length: WAVEFORM_POINTS }, () => 0),
};

export const clamp01 = (v: number): number => (v > 1 ? 1 : v > 0 ? v : 0);

const BAND_PEAK_BINS = 8;

/** Strength (0..1) of the band [lowHz, highHz): the mean of its 8 strongest FFT bins. A plain average would bury a clear
 *  mid or high sound under the hundreds of quiet bins in those wide bands. `bins` is getByteFrequencyData output. */
export function bandLevel(bins: ArrayLike<number>, sampleRate: number, lowHz: number, highHz: number): number {
  const hzPerBin = sampleRate / (bins.length * 2);
  const from = Math.max(0, Math.ceil(lowHz / hzPerBin));
  const to = Math.min(bins.length, Math.max(from + 1, Math.ceil(highHz / hzPerBin)));
  const values: number[] = [];
  for (let i = from; i < to; i += 1) values.push(bins[i]);
  if (!values.length) return 0;
  const strongest = values.sort((a, b) => b - a).slice(0, BAND_PEAK_BINS);
  return strongest.reduce((sum, v) => sum + v, 0) / strongest.length / 255;
}

export function logSpectrum(bins: ArrayLike<number>, sampleRate: number, bars = SPECTRUM_BARS, lowHz = 30, highHz = 16000): number[] {
  const out: number[] = [];
  const ratio = Math.pow(highHz / lowHz, 1 / bars);
  const hzPerBin = sampleRate / (bins.length * 2);
  let lo = lowHz;
  for (let b = 0; b < bars; b += 1) {
    const hi = lo * ratio;
    const from = Math.min(bins.length - 1, Math.floor(lo / hzPerBin));
    const to = Math.min(bins.length, Math.max(from + 1, Math.ceil(hi / hzPerBin)));
    let peak = 0;
    for (let i = from; i < to; i += 1) if (bins[i] > peak) peak = bins[i];
    out.push(peak / 255);
    lo = hi;
  }
  return out;
}

/** Byte time-domain data (128 = silence) -> -1..1, down-sampled. */
export function waveformPoints(samples: ArrayLike<number>, points = WAVEFORM_POINTS): number[] {
  const out: number[] = [];
  const step = samples.length / points;
  for (let i = 0; i < points; i += 1) out.push((samples[Math.floor(i * step)] - 128) / 128);
  return out;
}

export type ReactiveSettings = { sensitivity: number; smoothing: number; intensity: number; flashSafety: boolean };

export const DEFAULT_REACTIVE: ReactiveSettings = { sensitivity: 1, smoothing: 0.7, intensity: 0.65, flashSafety: true };

/** Full-scale change per second the on-screen envelope may make. With safety on, a full swing takes at least 170 ms up and 330 ms down. */
export const SAFE_ATTACK_PER_SEC = 6;
export const SAFE_RELEASE_PER_SEC = 3;
const OPEN_ATTACK_PER_SEC = 18;
const OPEN_RELEASE_PER_SEC = 9;
/** Highest opacity any full-frame brightness effect may reach. */
export const SAFE_MAX_FLASH_ALPHA = 0.22;
export const OPEN_MAX_FLASH_ALPHA = 0.4;

export function slewLimit(previous: number, target: number, dtMs: number, flashSafety: boolean): number {
  const dt = Math.min(Math.max(dtMs, 0), 100) / 1000;
  const up = (flashSafety ? SAFE_ATTACK_PER_SEC : OPEN_ATTACK_PER_SEC) * dt;
  const down = (flashSafety ? SAFE_RELEASE_PER_SEC : OPEN_RELEASE_PER_SEC) * dt;
  if (target > previous) return Math.min(target, previous + up);
  return Math.max(target, previous - down);
}

export const flashAlphaCap = (flashSafety: boolean): number => (flashSafety ? SAFE_MAX_FLASH_ALPHA : OPEN_MAX_FLASH_ALPHA);

/** Sensitivity gain followed by exponential smoothing (smoothing 0 = none, 0.95 = very slow). */
export function shapeLevel(previous: number, raw: number, settings: Pick<ReactiveSettings, 'sensitivity' | 'smoothing'>): number {
  const gained = clamp01(raw * settings.sensitivity);
  const k = Math.min(0.95, Math.max(0, settings.smoothing));
  return previous * k + gained * (1 - k);
}

// ---------------------------------------------------------------- beat detection
export const BEAT_REFRACTORY_MS = 270; // fastest accepted onset rate (~222 BPM)
const BEAT_HISTORY_MS = 1500;
const BEAT_THRESHOLD = 1.35;
const BEAT_MIN_ENERGY = 0.12;

export type BeatDetector = { history: { at: number; energy: number }[]; lastBeatAt: number; onsets: number[]; above: boolean };
export const newBeatDetector = (): BeatDetector => ({ history: [], lastBeatAt: -Infinity, onsets: [], above: false });

/** Energy-onset detector on the raw low band. Returns whether this sample starts a beat. Mutates `state`. */
export function detectBeat(state: BeatDetector, lowEnergy: number, nowMs: number): boolean {
  state.history.push({ at: nowMs, energy: lowEnergy });
  while (state.history.length && nowMs - state.history[0].at > BEAT_HISTORY_MS) state.history.shift();
  const mean = state.history.reduce((sum, h) => sum + h.energy, 0) / state.history.length;
  const above = lowEnergy > BEAT_MIN_ENERGY && lowEnergy > mean * BEAT_THRESHOLD;
  const rising = above && !state.above;
  state.above = above;
  if (!rising || nowMs - state.lastBeatAt < BEAT_REFRACTORY_MS) return false;
  state.lastBeatAt = nowMs;
  state.onsets.push(nowMs);
  if (state.onsets.length > 12) state.onsets.shift();
  return true;
}

/** A tempo estimate only when recent onset intervals agree; otherwise null. */
export function estimateBpm(state: BeatDetector, nowMs: number): number | null {
  if (state.onsets.length < 6 || nowMs - state.lastBeatAt > 3000) return null;
  const gaps = state.onsets.slice(1).map((t, i) => t - state.onsets[i]).sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  const consistent = gaps.filter((g) => Math.abs(g - median) <= median * 0.08).length;
  if (consistent < gaps.length * 0.7) return null;
  let bpm = 60000 / median;
  while (bpm < 70) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

// ---------------------------------------------------------------- reactive routing
export const MOD_SOURCES = ['off', 'sub', 'bass', 'mid', 'high', 'level', 'beat'] as const;
export type ModSource = (typeof MOD_SOURCES)[number];

/** The two reactive targets outside the FX rack. Every GPU effect has its own assignments in fx/. */
export const MOD_TARGETS = [
  { id: 'opacity', label: 'Cinematics opacity dip' },
  { id: 'particles', label: 'L3 particle movement' },
] as const;
export type ModTarget = (typeof MOD_TARGETS)[number]['id'];
export type Routing = Record<ModTarget, { source: ModSource; amount: number }>;

/** Nothing here touches the picture until an audio input is running: with no input every value is zero. */
export function defaultRouting(): Routing {
  return { opacity: { source: 'off', amount: 0.5 }, particles: { source: 'mid', amount: 0.6 } };
}

export function normalizeRouting(raw: unknown): Routing {
  const out = defaultRouting();
  const data = (raw && typeof raw === 'object' ? raw : {}) as Partial<Routing>;
  for (const target of MOD_TARGETS) {
    const entry = data[target.id];
    if (!entry) continue;
    if (MOD_SOURCES.includes(entry.source)) out[target.id].source = entry.source;
    if (Number.isFinite(entry.amount)) out[target.id].amount = clamp01(entry.amount);
  }
  return out;
}

export type Modulation = { opacity: number; particles: number };
export const NO_MODULATION: Modulation = { opacity: 0, particles: 0 };

/** Each value 0..1: routed source level x amount x global reactive intensity. Silence (no input) routes nothing. */
export function modulationFrom(routing: Routing, levels: AudioLevels | null, intensity: number): Modulation {
  const out = { ...NO_MODULATION };
  if (!levels) return out;
  for (const key of Object.keys(out) as (keyof Modulation)[]) {
    const route = routing[key];
    if (!route || route.source === 'off') continue;
    out[key] = clamp01(levels[route.source] * route.amount * clamp01(intensity));
  }
  return out;
}

// ---------------------------------------------------------------- flash-rate governor
/** No more than three brightening events in any one second (photosensitive-epilepsy guidance). 334 ms would be enough
 *  on one clock; the margin absorbs the jitter between the workstation deciding and the projector drawing.
 *  Release candidate 2: 400 ms (was 370 ms in RC1). Four rises in one second need three consecutive spacings under 334 ms; with a 370 ms setting the
 *  measured spacings reached 333 to 366 ms (frame quantisation and the decide-then-draw delay), a tolerance of about 36 ms; at 400 ms it is about 66 ms.
 *  It is a stricter limit (at most 2.5 rises a second), never a looser one. */
export const MIN_RISE_INTERVAL_MS = 400;
export type FlashGovernor = { rising: boolean; lastRiseAtMs: number };
export const newFlashGovernor = (): FlashGovernor => ({ rising: false, lastRiseAtMs: -Infinity });

/** Returns the brightness target that may be used now: a new rise that would exceed the rate is held back. Mutates `state`. */
export function governRise(state: FlashGovernor, previous: number, target: number, nowMs: number): number {
  if (target <= previous + 0.002) { if (target < previous - 0.002) state.rising = false; return target; }
  if (!state.rising) {
    if (nowMs - state.lastRiseAtMs < MIN_RISE_INTERVAL_MS) return previous;
    state.rising = true;
    state.lastRiseAtMs = nowMs;
  }
  return target;
}
