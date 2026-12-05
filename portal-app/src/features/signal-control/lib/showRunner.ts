// The Show Builder's transport (Stage J), pure: start, pause, resume, stop, restart, next, previous, jump, loop a cue, loop the show, the three
// operating modes, elapsed and remaining time, the countdown to the next event, and recovery after an interruption. It is handed time and a Show
// and returns what is due; it plays nothing and touches nothing. The controller performs what it returns.
import { cueStarts, eventsBetween, locate, showDuration, stateAt, type Show, type TimedEvent } from './showTimeline.ts';

export type RunState = 'stopped' | 'playing' | 'paused';
/** manual: the clock runs inside a cue but never moves on to the next by itself (press Next); automatic: runs on by itself; hybrid: runs on by itself and the controller defers it while the operator has a hand on the controls. */
export type RunMode = 'manual' | 'automatic' | 'hybrid';
export type Runner = { showId: string | null; state: RunState; t: number; mode: RunMode; loopCue: boolean; loopShow: boolean };
export const newRunner = (): Runner => ({ showId: null, state: 'stopped', t: 0, mode: 'automatic', loopCue: false, loopShow: false });

export type Step = {
  runner: Runner;
  /** Events that fell due, in order (across a loop point too). */
  events: TimedEvent[];
  /** Cues whose start was reached, in order: the controller applies their look. */
  entered: number[];
  /** What should be on screen right now after a jump (the state at the new place). Null when time simply ran on. */
  catchUp: { cueIndex: number; active: Record<string, number> } | null;
  /** The cue finished and the mode is manual: waiting for Next. */
  waiting: boolean;
  ended: boolean;
  /** A loop lap happened in this step (the show or a looping cue went back to its start): state that belonged to the lap just finished is put back to what the timeline says at the new place. */
  wrapped?: boolean;
};
const none = (runner: Runner): Step => ({ runner, events: [], entered: [], catchUp: null, waiting: false, ended: false });
const at = (show: Show, i: number): number => cueStarts(show)[i] ?? 0;

export function start(show: Show, r: Runner, fromCue = 0): Step {
  if (!show.cues.length) return none({ ...r, showId: show.id, state: 'stopped', t: 0 });
  const i = Math.min(Math.max(0, fromCue), show.cues.length - 1);
  return { runner: { ...r, showId: show.id, state: 'playing', t: at(show, i) }, events: [], entered: [i], catchUp: null, waiting: false, ended: false };
}
export const pause = (r: Runner): Runner => (r.state === 'playing' ? { ...r, state: 'paused' } : r);
export const resume = (r: Runner): Runner => (r.state === 'paused' ? { ...r, state: 'playing' } : r);
export const stop = (r: Runner): Runner => ({ ...r, state: 'stopped', t: 0 });
export const restart = (show: Show, r: Runner): Step => start(show, r, 0);
export const setMode = (r: Runner, mode: RunMode): Runner => ({ ...r, mode });
export const setLoopCue = (r: Runner, on: boolean): Runner => ({ ...r, loopCue: on });
export const setLoopShow = (r: Runner, on: boolean): Runner => ({ ...r, loopShow: on });

/** Go to the start of a cue, from any state (a stopped show starts there). The state at that moment is returned so the picture can be set. */
export function jump(show: Show, r: Runner, cue: number): Step {
  if (!show.cues.length) return none(r);
  const i = Math.min(Math.max(0, cue), show.cues.length - 1);
  const runner: Runner = { ...r, showId: show.id, state: r.state === 'stopped' ? 'playing' : r.state, t: at(show, i) };
  return { runner, events: [], entered: [i], catchUp: stateAt(show, runner.t), waiting: false, ended: false };
}
export function next(show: Show, r: Runner): Step { const here = locate(show, r.t); if (!here) return none(r); if (here.index + 1 >= show.cues.length) return r.loopShow ? jump(show, r, 0) : { ...none(r), waiting: true }; return jump(show, r, here.index + 1); }
export function previous(show: Show, r: Runner): Step { const here = locate(show, r.t); if (!here) return none(r); return jump(show, r, here.intoSec > 2 || here.index === 0 ? here.index : here.index - 1); } // a second press within two seconds goes one cue back

/** Time moves on by `dtSec`. Pure: the same inputs always give the same events. */
export function advance(show: Show, r: Runner, dtSec: number): Step {
  if (r.state !== 'playing' || !show.cues.length || !(dtSec > 0)) return none(r);
  const dt = Math.min(dtSec, 5); // a stalled page must not fire a flood: it catches up by at most five seconds a step
  const total = showDuration(show); const events: TimedEvent[] = []; const entered: number[] = [];
  let t = r.t; let remaining = dt; let guard = 0; let waiting = false; let ended = false; let wrapped = false; let runner = r;
  while (remaining > 1e-9 && guard < 50) {
    guard += 1;
    const here = locate(show, t); if (!here) break;
    const cueEnd = at(show, here.index) + here.cue.durationSec;
    const room = cueEnd - t;
    if (remaining < room - 1e-9) { events.push(...eventsBetween(show, t, t + remaining)); t += remaining; remaining = 0; break; }
    // This step reaches the end of the cue: fire what is left in it first.
    events.push(...eventsBetween(show, t, cueEnd)); remaining -= room; t = cueEnd;
    if (r.loopCue || here.cue.loop) { t = at(show, here.index); entered.push(here.index); wrapped = true; continue; }
    if (r.mode === 'manual') { t = cueEnd - 1e-6; waiting = true; remaining = 0; break; } // stay just inside the cue, so Next means the cue after it // hold at the end of the cue: the operator moves on
    if (here.index + 1 < show.cues.length) { entered.push(here.index + 1); continue; }
    if (r.loopShow) { t = 0; entered.push(0); wrapped = true; continue; }
    ended = true; remaining = 0; break;
  }
  runner ={ ...r, t: Math.min(t, total), state: ended ? 'stopped' : 'playing' };
  return { runner, events, entered, catchUp: null, waiting, ended, ...(wrapped ? { wrapped } : {}) };
}

export type Summary = { cueIndex: number; cueName: string; intoSec: number; cueRemainingSec: number; elapsedSec: number; remainingSec: number; totalSec: number; nextEventInSec: number | null; nextEventLabel: string | null };
/** Everything the transport shows: elapsed, remaining, the cue, and the countdown to the next event or cue change. */
export function summarize(show: Show, r: Runner): Summary | null {
  const here = locate(show, r.t); if (!here) return null;
  const total = showDuration(show); const starts = cueStarts(show);
  let nextAt: number | null = null; let label: string | null = null;
  for (const e of here.cue.events) { if (!e.enabled) continue; const when = starts[here.index] + e.time.atSec; if (when > r.t + 1e-9 && (nextAt === null || when < nextAt)) { nextAt = when; label = `${e.kind} ${e.action}: ${e.target}`; } }
  const cueEnd = starts[here.index] + here.cue.durationSec;
  if (r.mode !== 'manual' && (nextAt === null || cueEnd < nextAt)) { nextAt = cueEnd; label = here.index + 1 < show.cues.length ? `next cue: ${show.cues[here.index + 1].name}` : 'the end of the show'; }
  return { cueIndex: here.index, cueName: here.cue.name, intoSec: here.intoSec, cueRemainingSec: here.remainingSec, elapsedSec: r.t, remainingSec: Math.max(0, total - r.t), totalSec: total, nextEventInSec: nextAt === null ? null : Math.max(0, nextAt - r.t), nextEventLabel: label };
}

// ---------------------------------------------------------------- recovery after an interruption
export type SavedPosition = { showId: string; t: number; at: number; mode: RunMode; loopCue: boolean; loopShow: boolean };
export const savePosition = (r: Runner, now: number): SavedPosition | null => (r.showId && r.state !== 'stopped' ? { showId: r.showId, t: r.t, at: now, mode: r.mode, loopCue: r.loopCue, loopShow: r.loopShow } : null);
/** A saved position is offered back only for the same show, within the show, and not older than six hours. It resumes PAUSED: nothing starts by itself after a crash. */
export function recover(show: Show, saved: unknown, now: number): { runner: Runner; entered: number[]; catchUp: Step['catchUp'] } | null {
  const s = saved as Partial<SavedPosition> | null;
  if (!s || typeof s !== 'object' || s.showId !== show.id || typeof s.t !== 'number' || !Number.isFinite(s.t) || typeof s.at !== 'number' || now - s.at > 6 * 3600_000 || s.t < 0 || s.t > showDuration(show)) return null;
  const mode: RunMode = s.mode === 'manual' || s.mode === 'hybrid' ? s.mode : 'automatic';
  const runner: Runner = { showId: show.id, state: 'paused', t: s.t, mode, loopCue: s.loopCue === true, loopShow: s.loopShow === true };
  const here = locate(show, s.t);
  return { runner, entered: here ? [here.index] : [], catchUp: stateAt(show, s.t) };
}

/** A dry run for off-air rehearsal: what would happen, and when, played at any speed in no time. Never touches the picture. */
export function dryRun(show: Show): { atSec: number; text: string }[] {
  // Always as if automatic (a rehearsal shows the whole schedule; in manual mode the operator would press Next at each cue end). Loops are ignored so it ends.
  const out: { atSec: number; text: string }[] = []; let r: Runner = { ...newRunner(), mode: 'automatic' };
  const first = start(show, r, 0); r = first.runner; for (const i of first.entered) out.push({ atSec: 0, text: `cue ${i + 1} starts: ${show.cues[i].name}` });
  for (let guard = 0; guard < 100_000 && r.state === 'playing'; guard += 1) {
    const step = advance(show, r, 1); r = step.runner; const t = r.t;
    for (const e of step.events) out.push({ atSec: e.atShowSec, text: `${e.event.kind} ${e.event.action} ${e.event.target}${e.event.value !== undefined ? ` (${Math.round(e.event.value * 100)}%)` : ''}${e.event.time.grid ? ` on the ${e.event.time.grid.unit}` : ''}` });
    for (const i of step.entered) out.push({ atSec: t, text: `cue ${i + 1} starts: ${show.cues[i].name}` });
    if (step.ended || step.waiting) break;
  }
  return out;
}
