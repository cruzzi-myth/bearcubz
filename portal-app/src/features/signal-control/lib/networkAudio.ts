// Network audio, the pure part (Stage L prototype): measuring a packet stream (loss, reordering, duplicates, jitter by RFC 3550), sizing the
// playout buffer from what was measured, accounting for concealment, watching the level for clipping, and switching between the audio inputs
// (a USB interface is the primary live source; the network is an optional secondary one) with a grace period and a steady period so a flapping
// connection never flips the analysis back and forth. No clock, no browser, no sockets: it is handed arrivals and times, so a lossy, jittery or
// reordered network can be simulated exactly and the same numbers come out every time.
export type Packet = { seq: number; sentMs: number; arrivedMs: number };

/** RFC 3550 interarrival jitter: a running estimate of how much the transit time varies, in milliseconds. */
export class JitterTracker {
  jitterMs = 0; private lastTransit: number | null = null;
  push(sentMs: number, arrivedMs: number): number {
    const transit = arrivedMs - sentMs;
    if (this.lastTransit !== null) this.jitterMs += (Math.abs(transit - this.lastTransit) - this.jitterMs) / 16;
    this.lastTransit = transit; return this.jitterMs;
  }
}

export type StreamStats = { expected: number; received: number; lost: number; lossPct: number; reordered: number; duplicates: number; jitterMs: number; maxGapMs: number; maxTransitSpreadMs: number };
/** What a stream of packets (in arrival order) looked like. `expected` runs from the lowest to the highest sequence number seen. */
export function analyze(packets: readonly Packet[]): StreamStats {
  if (!packets.length) return { expected: 0, received: 0, lost: 0, lossPct: 0, reordered: 0, duplicates: 0, jitterMs: 0, maxGapMs: 0, maxTransitSpreadMs: 0 };
  const seen = new Set<number>(); let duplicates = 0; let reordered = 0; let highest = -Infinity; let lowest = Infinity; const j = new JitterTracker(); let maxGap = 0; let prevArrival: number | null = null;
  let minTransit = Infinity; let maxTransit = -Infinity;
  for (const p of packets) {
    if (seen.has(p.seq)) { duplicates += 1; continue; }
    seen.add(p.seq); if (p.seq < highest) reordered += 1; highest = Math.max(highest, p.seq); lowest = Math.min(lowest, p.seq);
    j.push(p.sentMs, p.arrivedMs); if (prevArrival !== null) maxGap = Math.max(maxGap, p.arrivedMs - prevArrival); prevArrival = p.arrivedMs;
    const tr = p.arrivedMs - p.sentMs; minTransit = Math.min(minTransit, tr); maxTransit = Math.max(maxTransit, tr);
  }
  const expected = highest - lowest + 1; const received = seen.size; const lost = Math.max(0, expected - received);
  return { expected, received, lost, lossPct: expected ? (lost / expected) * 100 : 0, reordered, duplicates, jitterMs: j.jitterMs, maxGapMs: maxGap, maxTransitSpreadMs: maxTransit - minTransit };
}

export type BufferPrefs = { minMs: number; maxMs: number; jitterFactor: number; marginMs: number };
export const DEFAULT_BUFFER: BufferPrefs = { minMs: 20, maxMs: 250, jitterFactor: 4, marginMs: 8 };
/** The playout delay to hold: enough to ride out the jitter that was measured, never more than the ceiling (a longer one is lag the operator would see). */
export const playoutDelay = (stats: Pick<StreamStats, 'jitterMs' | 'maxTransitSpreadMs'>, prefs: BufferPrefs = DEFAULT_BUFFER): number =>
  Math.round(Math.min(prefs.maxMs, Math.max(prefs.minMs, Math.max(stats.jitterMs * prefs.jitterFactor, stats.maxTransitSpreadMs * 0.5) + prefs.marginMs)));

export type PlayoutResult = { frames: number; played: number; concealed: number; late: number; underruns: number; concealedPct: number; delayMs: number; latencyMs: number };
/**
 * A fixed playout delay applied to a packet stream: frame i is due at (first sent + i × interval + delay). A packet that arrives after its due time
 * is "late" and its frame is concealed (the previous frame is repeated, faded); a missing one is concealed too. `latencyMs` is the mean transit plus the delay.
 */
export function playout(packets: readonly Packet[], intervalMs: number, delayMs: number, totalFrames?: number): PlayoutResult {
  if (!packets.length) return { frames: 0, played: 0, concealed: 0, late: 0, underruns: 0, concealedPct: 0, delayMs, latencyMs: delayMs };
  const bySeq = new Map<number, Packet>(); for (const p of packets) if (!bySeq.has(p.seq)) bySeq.set(p.seq, p);
  const first = Math.min(...bySeq.keys()); const last = Math.max(...bySeq.keys()); const frames = totalFrames ?? last - first + 1;
  // The receiver's clock is anchored to the fastest path seen (the smallest transit), and the delay is headroom above it.
  const minTransit = Math.min(...[...bySeq.values()].map((p) => p.arrivedMs - p.sentMs)); const base = bySeq.get(first)!;
  let played = 0; let concealed = 0; let late = 0; let underruns = 0; let run = 0; let transit = 0; let n = 0;
  for (let i = 0; i < frames; i += 1) {
    const p = bySeq.get(first + i); const due = (p ? p.sentMs : base.sentMs + i * intervalMs) + minTransit + delayMs;
    if (!p) { concealed += 1; run += 1; underruns = Math.max(underruns, run); continue; }
    transit += p.arrivedMs - p.sentMs; n += 1;
    if (p.arrivedMs <= due) { played += 1; run = 0; } else { late += 1; concealed += 1; run += 1; underruns = Math.max(underruns, run); }
  }
  return { frames, played, concealed, late, underruns, concealedPct: frames ? (concealed / frames) * 100 : 0, delayMs, latencyMs: Math.round((n ? transit / n : 0) + delayMs) };
}

/** Round-trip time from a ping the receiver sent and the sender echoed; one-way delay is estimated as half (assumes a symmetric path: stated, not measured). */
export const oneWayFromRoundTrip = (sentMs: number, echoedBackMs: number): number => Math.max(0, (echoedBackMs - sentMs) / 2);

// ---------------------------------------------------------------- level and clipping
export type Level = { peak: number; rms: number; clipped: number; samples: number };
/** Peak, RMS and how many samples sat at or above `clipAt` (0..1, default 0.99) in a block of (possibly interleaved stereo) float samples. */
export function level(block: ArrayLike<number>, clipAt = 0.99): Level {
  let peak = 0; let sum = 0; let clipped = 0; const n = block.length;
  for (let i = 0; i < n; i += 1) { const v = Math.abs(block[i]); if (v > peak) peak = v; sum += v * v; if (v >= clipAt) clipped += 1; }
  return { peak, rms: n ? Math.sqrt(sum / n) : 0, clipped, samples: n };
}
/** True when at least `minRun` consecutive samples are at the rail: real clipping, not a loud peak. */
export function isClipping(block: ArrayLike<number>, clipAt = 0.99, minRun = 3): boolean { let run = 0; for (let i = 0; i < block.length; i += 1) { if (Math.abs(block[i]) >= clipAt) { run += 1; if (run >= minRun) return true; } else run = 0; } return false; }
/** Left and right of an interleaved stereo block, so a one-sided or swapped signal can be seen. */
export function splitStereo(interleaved: ArrayLike<number>): { left: Level; right: Level; balance: number } {
  const l: number[] = []; const r: number[] = []; for (let i = 0; i + 1 < interleaved.length; i += 2) { l.push(interleaved[i]); r.push(interleaved[i + 1]); }
  const a = level(l); const b = level(r); const total = a.rms + b.rms; return { left: a, right: b, balance: total ? (b.rms - a.rms) / total : 0 };
}

// ---------------------------------------------------------------- which audio input is in use
export type InputKind = 'usb' | 'network' | 'none';
export type InputHealth = Partial<Record<'usb' | 'network', boolean>>;
export type InputPrefs = { primary: 'usb' | 'network'; fallback: boolean; graceSec: number; steadySec: number };
export const DEFAULT_INPUT_PREFS: InputPrefs = { primary: 'usb', fallback: true, graceSec: 3, steadySec: 3 };
export type InputState = { current: InputKind; chosen: 'usb' | 'network'; liveSince: Partial<Record<'usb' | 'network', number | null>>; lastLiveAt: number };
export const newInputState = (chosen: 'usb' | 'network' = 'usb'): InputState => ({ current: chosen, chosen, liveSince: {}, lastLiveAt: 0 });
/**
 * The input the analysis listens to. The operator's choice stays chosen. If it goes quiet for the grace period and the other input is live and
 * steady, the other one is used (when `fallback` is on); when the chosen one is back and steady, it returns. Never both at once, never a dead one.
 */
export function stepInput(prefs: InputPrefs, st: InputState, health: InputHealth, nowMs: number): { state: InputState; changed: boolean; reason: string | null } {
  const since = { ...st.liveSince };
  for (const k of ['usb', 'network'] as const) { if (health[k]) { if (since[k] == null) since[k] = nowMs; } else since[k] = null; }
  const steady = (k: 'usb' | 'network') => since[k] != null && nowMs - (since[k] as number) >= prefs.steadySec * 1000;
  const other = st.chosen === 'usb' ? 'network' : 'usb';
  const cur = st.current; const curLive = cur !== 'none' && health[cur] === true; const lastLiveAt = curLive ? nowMs : st.lastLiveAt;
  let next: InputKind = cur; let reason: string | null = null;
  if (cur === st.chosen) {
    if (!curLive && nowMs - lastLiveAt >= prefs.graceSec * 1000) {
      if (prefs.fallback && health[other] && steady(other)) { next = other; reason = `${st.chosen} went quiet: using ${other}`; } else { next = 'none'; reason = `${st.chosen} went quiet and ${prefs.fallback ? `${other} is not available` : 'fallback is off'}: no input`; }
    }
  } else if (health[st.chosen] && steady(st.chosen)) { next = st.chosen; reason = `${st.chosen} is back and steady`; }
  else if (cur === 'none' && prefs.fallback && health[other] && steady(other)) { next = other; reason = `${other} is live: using it`; }
  else if (cur === other && !curLive && nowMs - lastLiveAt >= prefs.graceSec * 1000) { next = 'none'; reason = `${other} went quiet too: no input`; }
  const changed = next !== cur;
  return { state: { ...st, current: next, liveSince: since, lastLiveAt: changed ? nowMs : lastLiveAt }, changed, reason };
}
