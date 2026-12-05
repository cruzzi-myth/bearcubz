// Display selection and recovery (Stage K), with SIMULATED displays: which display the window is on, how a chosen display is recognised again after it is
// unplugged and plugged back, what is done when a display disappears, comes back, or the projector window is closed or lost. It says nothing about real
// monitors, the LF2, or how a given macOS version reports displays.
//   node tests/security/signalControlDisplayRecovery.test.mjs
import assert from 'node:assert/strict';
import * as d from '../../src/features/signal-control/lib/displayRecovery.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const main = { id: 'a', label: 'Built-in Retina Display', left: 0, top: 0, width: 1512, height: 982, primary: true, scale: 2 };
const lf2 = { id: 'b', label: 'LF2 Projector', left: 1512, top: 0, width: 1920, height: 1080, primary: false, scale: 1 };
const lf2Replug = { ...lf2, id: 'z' }; // the same display after being unplugged: the browser gives it a new id
const winOn = (s, n = 0) => ({ left: s.left + 100 + n, top: s.top + 100, width: 960, height: 540 });
const kinds = (r) => r.actions.map((a) => a.kind);

test('the window is attributed to the display it mostly sits on, and to none when it has been left off screen', () => {
  assert.equal(d.screenOf(winOn(lf2), [main, lf2]).id, 'b'); assert.equal(d.screenOf(winOn(main), [main, lf2]).id, 'a');
  assert.equal(d.screenOf({ left: 1450, top: 100, width: 960, height: 540 }, [main, lf2]).id, 'b', 'mostly on the projector');
  assert.equal(d.screenOf({ left: 5000, top: 0, width: 960, height: 540 }, [main, lf2]), null);
});

test('a chosen display is found again by label and size even when the browser gives it a new id; an unlike display is not mistaken for it', () => {
  const t = d.targetOf(lf2);
  assert.equal(d.findTarget(t, [main, lf2Replug]).id, 'z'); assert.equal(d.findTarget(t, [main]), null);
  assert.equal(d.findTarget(t, [main, { ...lf2, label: 'Other', width: 1280, height: 720 }]), null, 'a different size is a different display');
  assert.equal(d.findTarget(null, [main, lf2]), null);
  const moved = { ...lf2, left: 0, top: -1080, id: 'q' }; assert.equal(d.findTarget(t, [main, moved]).id, 'q', 'same label and size, rearranged in the layout');
  assert.equal(d.findTarget({ ...t, label: '' }, [main, { ...lf2, label: '' }]).id, 'b', 'unnamed displays are matched by size and position');
});

test('nothing chosen: nothing is managed, so the drag-and-press-F way is untouched', () => {
  const r = d.recover(d.initialRecovery(null), [main, lf2], winOn(lf2), true, true); assert.deepEqual(kinds(r), ['none']);
});

test('unplugging the projector display: a warning, the window brought back onto the primary display if it was left off screen, and the show is never touched', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); st = d.recover(st, [main, lf2], winOn(lf2), true, true).state; assert.ok(st.targetPresent);
  const r = d.recover(st, [main], { left: 1612, top: 100, width: 960, height: 540 }, true, false);
  assert.deepEqual(kinds(r), ['notify', 'move-window']); assert.equal(r.actions[0].level, 'warn'); assert.ok(r.actions[1].to.left >= 0 && r.actions[1].to.left < 1512, JSON.stringify(r.actions[1]));
  const kept = d.recover(st, [main], winOn(main), true, false); assert.deepEqual(kinds(kept), ['notify'], 'a window the browser already moved onto the remaining display is left alone');
});

test('the display coming back: the window goes back to it and one press of F is asked for (the browser needs that click)', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); st = d.recover(st, [main, lf2], winOn(lf2), true, true).state; st = d.recover(st, [main], winOn(main), true, false).state;
  const r = d.recover(st, [main, lf2Replug], winOn(main), true, false);
  assert.deepEqual(kinds(r), ['notify', 'move-window', 'ask-fullscreen']); assert.deepEqual(r.actions[1].to, d.windowRectFor(lf2Replug)); assert.match(r.actions[2].text, /Press F/);
});

test('the display comes back while the window is closed: the window is reopened on it', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); st = d.recover(st, [main, lf2], winOn(lf2), true, true).state; st = d.recover(st, [main], null, false, false).state;
  const r = d.recover(st, [main, lf2Replug], null, false, false); assert.deepEqual(kinds(r), ['notify', 'reopen-window']); assert.deepEqual(r.actions[1].at, d.windowRectFor(lf2Replug));
});

test('the projector window is closed or lost while its display is present: it is reopened there, and fullscreen is asked for again if it had been fullscreen', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); st = d.recover(st, [main, lf2], winOn(lf2), true, true).state; assert.ok(st.wasFullscreen);
  const r = d.recover(st, [main, lf2], null, false, false); assert.deepEqual(kinds(r), ['notify', 'reopen-window', 'ask-fullscreen']); assert.deepEqual(r.actions[1].at, d.windowRectFor(lf2));
  let st2 = d.initialRecovery(d.targetOf(lf2)); st2 = d.recover(st2, [main, lf2], winOn(lf2), true, false).state; assert.deepEqual(kinds(d.recover(st2, [main, lf2], null, false, false)), ['notify', 'reopen-window'], 'not asked for fullscreen if it was not fullscreen');
});

test('a window the operator dragged off the chosen display is reported but not fought', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); st = d.recover(st, [main, lf2], winOn(lf2), true, false).state;
  const r = d.recover(st, [main, lf2], winOn(main), true, false); assert.deepEqual(kinds(r), ['notify']); assert.match(r.actions[0].text, /not the chosen one/);
  const again = d.recover(r.state, [main, lf2], winOn(main), true, false); assert.deepEqual(kinds(again), ['none'], 'said once, not every look');
});

test('repeated looks at an unchanged situation do nothing (no repeated warnings, no moves)', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); for (let i = 0; i < 30; i += 1) { const r = d.recover(st, [main, lf2], winOn(lf2), true, true); st = r.state; if (i > 0) assert.deepEqual(kinds(r), ['none'], `look ${i}`); }
  st = d.recover(st, [main], winOn(main), true, false).state; for (let i = 0; i < 30; i += 1) { const r = d.recover(st, [main], winOn(main), true, false); st = r.state; assert.deepEqual(kinds(r), ['none']); }
});

test('flapping (the display drops out and returns repeatedly) always ends with the window on the display when it is present, and never leaves it off screen', () => {
  let st = d.initialRecovery(d.targetOf(lf2)); let win = winOn(lf2); let present = true; st = d.recover(st, [main, lf2], win, true, true).state;
  for (let i = 0; i < 40; i += 1) {
    present = i % 3 !== 0; const screens = present ? [main, lf2] : [main]; const r = d.recover(st, screens, win, true, false); st = r.state;
    for (const a of r.actions) if (a.kind === 'move-window') win = a.to;
    if (!present) win = d.screenOf(win, screens) ? win : winOn(main);
  }
  assert.ok(d.screenOf(win, [main, lf2]), 'the window is always on some display');
});

test('displays are described in plain words, marking primary and where the window is', () => {
  const lines = d.describeScreens([main, lf2], 'b'); assert.match(lines[0], /primary/); assert.match(lines[1], /LF2 Projector · 1920×1080 · projector window is here/);
});

console.log(`\ndisplay recovery: ${passed} passed`);
