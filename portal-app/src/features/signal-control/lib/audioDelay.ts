// Latency compensation for audio-reactive visuals (Stage G), pure. The sound the room hears usually arrives LATER than the sound the analysis hears (the
// PA, the room, a long cable run, a network hop), and the picture arrives later than the analysis too (the projector's own processing). When the visuals
// land ahead of what people hear, they feel early. This holds each reading back by a set number of milliseconds before the visuals use it. It never
// predicts (that cannot be done): it only delays. The number is the operator's, set by eye and ear in the room; the app does not measure the room.
import type { AudioLevels } from './analysis.ts';

export const MAX_VISUAL_DELAY_MS = 400;
const copy = (l: AudioLevels): AudioLevels => ({ ...l, spectrum: l.spectrum.slice(), waveform: l.waveform.slice() });

export class LevelDelay {
  private q: { t: number; levels: AudioLevels }[] = [];
  /** Stores one reading taken at `nowMs`. */
  push(nowMs: number, levels: AudioLevels): void {
    this.q.push({ t: nowMs, levels: copy(levels) });
    while (this.q.length > 1 && nowMs - this.q[1].t > MAX_VISUAL_DELAY_MS + 100) this.q.shift(); // keep a little more than the longest delay
  }
  /**
   * The reading that was current `delayMs` ago, or null while that long has not yet passed (the visuals wait quietly, they do not jump). With no delay
   * it is simply the latest. If readings stop arriving, the last one stays until a newer one comes: the caller decides what silence means.
   */
  read(nowMs: number, delayMs: number): AudioLevels | null {
    if (!this.q.length) return null;
    const d = Math.min(MAX_VISUAL_DELAY_MS, Math.max(0, delayMs));
    if (d <= 0) return this.q[this.q.length - 1].levels;
    const due = nowMs - d; let pick: AudioLevels | null = null;
    for (const e of this.q) { if (e.t <= due) pick = e.levels; else break; }
    return pick;
  }
  clear(): void { this.q = []; }
  get size(): number { return this.q.length; }
}
