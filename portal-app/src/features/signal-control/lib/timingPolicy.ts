// Which tempo source drives the show, and when it changes (Stage H), pure. Sources: Ableton Link, MIDI clock, audio estimate, tap, manual.
//  - "pinned": the operator chose one source. It stays chosen. If it goes quiet the tempo HOLDS and the source falls back to manual after a grace
//    period; when it comes back and `rejoin` is on, it is taken up again by itself (after it has been steady for a moment), unless the operator
//    has since chosen something else by hand.
//  - "auto": the highest source in the priority order that is live is used. A better source must be steady for `steadySec` before it takes over
//    (so a flapping connection does not flip the tempo back and forth); a lost source is given up after `graceSec`.
//  - Manual is always available, so the order always ends somewhere. Tap counts only while the operator has tapped recently.
//  - An operator's explicit choice (`choose`) always wins over automation until they choose "automatic" again.
// Nothing here reads a clock or touches the app: it is handed the time and the health of each source, and returns what to do.
export const SOURCES = ['link', 'midi', 'audio', 'tap', 'manual'] as const;
export type Source = (typeof SOURCES)[number];
export type Interpret = 'normal' | 'half' | 'double';
export type TimingPrefs = {
  mode: 'pinned' | 'auto';
  /** Highest first. Manual is implied last. */
  order: Source[];
  /** Pinned mode: take the source up again by itself when it returns. */
  rejoin: boolean;
  /** How the incoming tempo is read: half time halves it, double time doubles it. */
  interpret: Interpret;
  /** Milliseconds the visuals lead (negative: trail) the tempo source, for projector and network delay. */
  latencyMs: number;
  graceSec: number;
  steadySec: number;
};
export const DEFAULT_PREFS: TimingPrefs = { mode: 'pinned', order: ['link', 'midi', 'audio', 'tap', 'manual'], rejoin: true, interpret: 'normal', latencyMs: 0, graceSec: 3, steadySec: 2 };
const clamp = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function normalizePrefs(raw: unknown): TimingPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<TimingPrefs>;
  const seen = new Set<Source>(); const order: Source[] = [];
  for (const s of Array.isArray(r.order) ? r.order : []) if ((SOURCES as readonly string[]).includes(s) && !seen.has(s)) { seen.add(s); order.push(s); }
  for (const s of DEFAULT_PREFS.order) if (!seen.has(s)) order.push(s); // nothing is ever left out
  return {
    mode: r.mode === 'auto' ? 'auto' : 'pinned', order, rejoin: r.rejoin !== false, interpret: r.interpret === 'half' || r.interpret === 'double' ? r.interpret : 'normal',
    latencyMs: Math.round(clamp(r.latencyMs, -500, 500, 0)), graceSec: clamp(r.graceSec, 0.5, 30, 3), steadySec: clamp(r.steadySec, 0, 30, 2),
  };
}
export const factor = (i: Interpret): number => (i === 'half' ? 0.5 : i === 'double' ? 2 : 1);
/** The tempo as the show should read it. Kept inside the app's own range by the caller. */
export const interpretBpm = (bpm: number, i: Interpret): number => bpm * factor(i);

export type Health = Partial<Record<Source, boolean>>;
export type PolicyState = {
  /** The source in use now. */
  current: Source;
  /** When each source last turned live (ms), or null while it is not live. */
  liveSince: Partial<Record<Source, number | null>>;
  /** When the current source was last seen live, for the grace period. */
  lastLiveAt: number;
  /** The source the operator chose, which the pinned mode comes back to. */
  chosen: Source;
  /** The operator's own pick stays until they choose automatic. */
  override: boolean;
};
export const newPolicyState = (current: Source = 'manual'): PolicyState => ({ current, liveSince: {}, lastLiveAt: 0, chosen: current, override: false });
export type Decision = { source: Source; changed: boolean; reason: string | null };

/** The operator picks a source by hand (a button, MIDI Learn, a show event). It sticks until they pick automatic. */
export function choose(state: PolicyState, source: Source, nowMs: number): PolicyState { return { ...state, current: source, chosen: source, override: true, lastLiveAt: nowMs }; }
/** The operator hands the choice back to the priority order. */
export function chooseAutomatic(state: PolicyState): PolicyState { return { ...state, override: false }; }

/** One step. `health` says which sources are delivering right now. Manual and tap count as always available. */
export function step(prefs: TimingPrefs, state: PolicyState, health: Health, nowMs: number): { state: PolicyState; decision: Decision } {
  // Only manual is always available. Tap counts while the operator has tapped recently (the caller says so in `health`).
  const live = (s: Source): boolean => s === 'manual' || health[s] === true;
  const since: PolicyState['liveSince'] = { ...state.liveSince };
  for (const s of SOURCES) { if (s === 'manual') continue; if (health[s]) { if (since[s] == null) since[s] = nowMs; } else since[s] = null; }
  const steady = (s: Source): boolean => s === 'manual' || (since[s] != null && nowMs - (since[s] as number) >= prefs.steadySec * 1000);
  let next = state; let reason: string | null = null;
  const cur = state.current;
  const curLive = live(cur);
  const lastLiveAt = curLive ? nowMs : state.lastLiveAt;

  if (prefs.mode === 'auto' && !state.override) {
    // The best steady source in the order; the current one is kept while it is live and nothing better has been steady long enough.
    const best = prefs.order.find((s) => steady(s));
    const better = best && prefs.order.indexOf(best) < prefs.order.indexOf(cur) ? best : null;
    if (!curLive && nowMs - lastLiveAt >= prefs.graceSec * 1000) { const fallback = prefs.order.find((s) => live(s) && s !== cur && steady(s)) ?? 'manual'; next = { ...state, current: fallback }; reason = `${cur} went quiet: using ${fallback}`; }
    else if (curLive && better) { next = { ...state, current: better }; reason = `${better} is steady and ranks above ${cur}`; }
  } else {
    // Pinned (or the operator's own pick): stay on the chosen source; give it up only when it has been quiet past the grace period; take it back when it returns.
    const want = state.chosen;
    if (cur === want && !curLive && nowMs - lastLiveAt >= prefs.graceSec * 1000) { next = { ...state, current: 'manual' }; reason = `${want} went quiet: tempo holds, source is manual`; }
    else if (cur !== want && prefs.rejoin && live(want) && steady(want)) { next = { ...state, current: want }; reason = `${want} is back and steady: following it again`; }
  }
  const changed = next.current !== state.current;
  return { state: { ...next, liveSince: since, lastLiveAt: next.current !== state.current ? nowMs : lastLiveAt }, decision: { source: next.current, changed, reason } };
}

/** The bar and phrase position from a running beat count (Link's beat, or one counted from the tempo anchor). */
export function position(beat: number, beatsPerBar = 4, barsPerPhrase = 4): { bar: number; beatInBar: number; phrase: number; barInPhrase: number; beatInPhrase: number } {
  const b = Math.floor(beat); const bar = Math.floor(b / beatsPerBar); const phrase = Math.floor(bar / barsPerPhrase);
  return { bar, beatInBar: ((b % beatsPerBar) + beatsPerBar) % beatsPerBar, phrase, barInPhrase: ((bar % barsPerPhrase) + barsPerPhrase) % barsPerPhrase, beatInPhrase: (((b % (beatsPerBar * barsPerPhrase)) + beatsPerBar * barsPerPhrase) % (beatsPerBar * barsPerPhrase)) };
}
/** The moment (ms) the current phrase began, given where the bar line is and which bar of the phrase we are in. */
export function phraseAnchor(barAnchorMs: number, bpm: number, beatsPerBar: number, barInPhrase: number): number { return barAnchorMs - barInPhrase * beatsPerBar * (60_000 / bpm); }
/** Moves a beat anchor to compensate for delay: positive latency makes the visuals lead (anchor earlier). */
export const withLatency = (anchorMs: number, latencyMs: number): number => anchorMs - latencyMs;
