// The Show Builder transport (Stage J), pure: start, pause, resume, stop, restart, next, previous, jump, the loops, the three modes, elapsed and
// remaining time, the countdown to the next event, recovery after an interruption, the dry run, and shows of 15, 30, 60 and 120 minutes.
//   node tests/security/signalControlShowRunner.test.mjs
import assert from 'node:assert/strict';
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';
import * as r from '../../src/features/signal-control/lib/showRunner.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const mk = (durations, withEvents = true) => {
  let s = t.newShow('Run'); durations.forEach((d, i) => { s = t.addCue(s, t.newCue(`Cue ${i + 1}`, d)); });
  if (withEvents) s.cues.forEach((c, i) => { s = t.addEvent(s, c.id, { kind: 'overlay', time: { atSec: Math.min(5, c.durationSec - 1) }, action: 'enter', target: `ov-${i + 1}`, enabled: true }); });
  return s;
};
/** Runs a show to its end in 0.5 s steps, collecting what fired. */
const play = (show, runner, { stepSec = 0.5, maxSec = 100_000, stopWhen = null } = {}) => {
  const log = { events: [], entered: [], ended: false, waiting: false, seconds: 0 }; let run = runner;
  for (let tick = 0; tick < maxSec / stepSec && run.state === 'playing'; tick += 1) {
    const s = r.advance(show, run, stepSec); run = s.runner; log.seconds += stepSec;
    log.events.push(...s.events.map((e) => `${e.event.target}@${Math.round(e.atShowSec)}`)); log.entered.push(...s.entered);
    if (s.ended) { log.ended = true; break; } if (s.waiting) { log.waiting = true; break; } if (stopWhen?.(run)) break;
  }
  return { log, runner: run };
};

test('start puts the clock at the first cue and enters it; time then runs and fires each event once', () => {
  const show = mk([30, 60, 20]); const s = r.start(show, r.newRunner());
  assert.equal(s.runner.state, 'playing'); assert.deepEqual(s.entered, [0]);
  const { log } = play(show, s.runner);
  assert.deepEqual(log.events, ['ov-1@5', 'ov-2@35', 'ov-3@95']); assert.deepEqual(log.entered, [1, 2]); assert.ok(log.ended); assert.ok(Math.abs(log.seconds - 110) <= 0.5, `${log.seconds}`);
});

test('pause freezes the clock, resume carries on, stop resets to the start, restart begins again', () => {
  const show = mk([30, 30]); let run = r.start(show, r.newRunner()).runner;
  run = r.advance(show, run, 4).runner; run = r.pause(run); const frozen = run.t;
  assert.equal(r.advance(show, run, 10).runner.t, frozen); assert.equal(r.advance(show, run, 10).events.length, 0);
  run = r.resume(run); assert.equal(run.state, 'playing'); run = r.advance(show, run, 2).runner; assert.ok(Math.abs(run.t - (frozen + 2)) < 1e-9);
  assert.deepEqual([r.stop(run).state, r.stop(run).t], ['stopped', 0]);
  const again = r.restart(show, run); assert.equal(again.runner.t, 0); assert.deepEqual(again.entered, [0]);
});

test('next, previous and jump move to cue starts and hand back the state to put on screen (what the events up to there left on)', () => {
  const show = mk([30, 60, 20]); let run = r.start(show, r.newRunner()).runner;
  const n = r.next(show, run); assert.equal(n.runner.t, 30); assert.deepEqual(n.entered, [1]);
  const j = r.jump(show, n.runner, 2); assert.equal(j.runner.t, 90); assert.deepEqual(j.entered, [2]);
  const p1 = r.previous(show, { ...j.runner, t: 95 }); assert.equal(p1.runner.t, 90, 'more than two seconds into a cue, Previous restarts that cue');
  const p2 = r.previous(show, { ...j.runner, t: 90.5 }); assert.equal(p2.runner.t, 30, 'within two seconds of the start, Previous goes back a cue');
  assert.equal(r.previous(show, { ...run, t: 0.5 }).runner.t, 0); assert.equal(r.jump(show, run, 99).runner.t, 90); assert.equal(r.jump(show, run, -3).runner.t, 0);
  const late = r.jump(show, run, 1); assert.ok(late.catchUp && late.catchUp.cueIndex === 1);
  assert.deepEqual(r.next(show, r.jump(show, run, 2).runner).waiting, true, 'Next on the last cue of a show that does not loop only says so');
  assert.equal(r.next(show, { ...r.jump(show, run, 2).runner, loopShow: true }).runner.t, 0, 'with the show looping it goes round');
});

test('manual mode holds at the end of a cue until Next; automatic carries on; hybrid carries on too (the controller defers it while a hand is on the controls)', () => {
  const show = mk([10, 10, 10]);
  const manual = play(show, { ...r.start(show, r.newRunner()).runner, mode: 'manual' }); assert.ok(manual.log.waiting && !manual.log.ended); assert.ok(Math.abs(manual.runner.t - 10) < 1e-3);
  assert.equal(r.next(show, manual.runner).runner.t, 10, 'Next from the end of cue 1 is the start of cue 2');
  for (const mode of ['automatic', 'hybrid']) { const a = play(show, { ...r.start(show, r.newRunner()).runner, mode }); assert.ok(a.log.ended && !a.log.waiting, mode); assert.deepEqual(a.log.entered, [1, 2]); }
});

test('a looping cue repeats and re-fires its events each time; a looping show goes round; neither ever ends', () => {
  const show = mk([10, 10]);
  const cue = r.start(show, { ...r.newRunner(), loopCue: true }).runner; const c = play(show, cue, { maxSec: 35 });
  assert.ok(!c.log.ended && c.log.events.filter((e) => e.startsWith('ov-1')).length >= 3, c.log.events.join());
  const run2 = r.start(show, { ...r.newRunner(), loopShow: true }).runner; const s = play(show, run2, { maxSec: 65 });
  assert.ok(!s.log.ended); assert.ok(s.log.events.filter((e) => e.startsWith('ov-2')).length >= 3 && s.log.entered.includes(0), s.log.events.join());
  const perCue = mk([10, 10]); perCue.cues[0] = { ...perCue.cues[0], loop: true };
  const pc = play(perCue, r.start(perCue, r.newRunner()).runner, { maxSec: 45 }); assert.ok(!pc.log.entered.includes(1), 'a cue marked as looping never moves on by itself');
});

test('a stalled page catches up by at most five seconds at a time, so it never fires a flood of events', () => {
  const show = mk([600]); const run = r.start(show, r.newRunner()).runner;
  const s = r.advance(show, run, 400); assert.ok(s.runner.t <= 5 + 1e-9, `${s.runner.t}`);
});

test('elapsed, remaining, the cue and the countdown to the next event are right', () => {
  const show = mk([30, 60]); let run = r.start(show, r.newRunner()).runner; run = r.advance(show, run, 2).runner;
  const s = r.summarize(show, run);
  assert.equal(s.cueIndex, 0); assert.equal(s.cueName, 'Cue 1'); assert.ok(Math.abs(s.elapsedSec - 2) < 1e-9); assert.ok(Math.abs(s.remainingSec - 88) < 1e-9);
  assert.ok(Math.abs(s.nextEventInSec - 3) < 1e-9 && /overlay enter: ov-1/.test(s.nextEventLabel));
  run = r.advance(show, run, 4).runner; const s2 = r.summarize(show, run); assert.ok(Math.abs(s2.nextEventInSec - 24) < 1e-9 && /next cue: Cue 2/.test(s2.nextEventLabel));
  assert.equal(r.summarize(show, { ...run, mode: 'manual' }).nextEventInSec, null, 'in manual mode nothing is promised after the last event: the operator decides');
  assert.equal(r.summarize(t.newShow(), r.newRunner()), null);
});

test('recovery: a saved position is offered back only for the same show, soon enough, and always PAUSED', () => {
  const show = mk([60, 60]); let run = r.start(show, r.newRunner()).runner; run = r.advance(show, run, 3).runner; run = { ...r.advance(show, run, 4).runner };
  const saved = r.savePosition(run, 1_000_000); assert.ok(saved && saved.showId === show.id);
  const back = r.recover(show, saved, 1_000_000 + 60_000); assert.equal(back.runner.state, 'paused'); assert.ok(Math.abs(back.runner.t - run.t) < 1e-9); assert.equal(back.entered[0], 0); assert.ok(back.catchUp);
  assert.equal(r.recover(show, { ...saved, showId: 'other' }, 1_000_100), null); assert.equal(r.recover(show, saved, 1_000_000 + 7 * 3600_000), null); assert.equal(r.recover(show, { ...saved, t: 9999 }, 1_000_100), null); assert.equal(r.recover(show, 'junk', 1), null);
  assert.equal(r.savePosition(r.stop(run), 1), null, 'a stopped show has nothing to recover');
});

test('the dry run lists what would happen, in order, without playing anything', () => {
  const show = mk([30, 60]); const log = r.dryRun(show);
  assert.equal(log[0].text, 'cue 1 starts: Cue 1'); assert.deepEqual(log.map((x) => x.text).filter((x) => /overlay/.test(x)), ['overlay enter ov-1', 'overlay enter ov-2']);
  assert.ok(log.some((x) => x.text === 'cue 2 starts: Cue 2' && x.atSec === 30)); assert.ok(log.every((x, i) => i === 0 || x.atSec >= log[i - 1].atSec - 1e-9));
});

test('shows of 15, 30, 60 and 120 minutes run to the end with every event fired exactly once, and quickly', () => {
  for (const minutes of [15, 30, 60, 120]) {
    const cues = Math.round(minutes / 2.5); const show = mk(Array(cues).fill(150));
    const t0 = performance.now(); const { log } = play(show, r.start(show, r.newRunner()).runner, { stepSec: 0.5 });
    assert.ok(log.ended, `${minutes} min`); assert.equal(log.events.length, cues); assert.equal(new Set(log.events).size, cues); assert.deepEqual(log.entered, Array.from({ length: cues - 1 }, (_, i) => i + 1));
    assert.ok(Math.abs(log.seconds - minutes * 60) <= 0.5); assert.ok(performance.now() - t0 < 4000, `${minutes} min took ${(performance.now() - t0).toFixed(0)} ms`);
  }
});

test('a loop lap is flagged in the step (so the scheduled blackout of the lap that ended can be put back), and a plain step is not', () => {
  const { show } = (() => { let sh = t.newShow('Lap'); sh = t.addCue(sh, t.newCue('A', 10)); sh = t.addCue(sh, t.newCue('B', 10)); sh = t.addEvent(sh, sh.cues[1].id, { kind: 'blackout', time: { atSec: 8 }, action: 'on', target: 'blackout', enabled: true }); return { show: sh }; })();
  let run = r.start(show, { ...r.newRunner(), loopShow: true }).runner;
  const early = r.advance(show, run, 5); assert.ok(!early.wrapped, 'no lap yet');
  const lap = r.advance(show, { ...run, t: 17 }, 4); assert.ok(lap.wrapped, 'the lap is flagged'); assert.ok(lap.events.some((e) => e.event.kind === 'blackout'), 'the blackout fired before the lap');
  assert.equal(lap.runner.t, 1);
  assert.equal(t.stateAt(show, 1).active['blackout:blackout'], undefined, 'at the start of the next lap the timeline has no blackout on');
  assert.ok(t.stateAt(show, 19).active['blackout:blackout'], 'near the end of the lap it does');
  const once = r.advance(show, { ...run, t: 19 }, 2.5); void once;
  const noLoop = r.advance(show, { ...r.newRunner(), showId: show.id, state: 'playing', t: 19 }, 2); assert.ok(!noLoop.wrapped && noLoop.ended);
});

console.log(`\nshow runner: ${passed} passed`);
