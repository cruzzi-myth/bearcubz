// Next-cue preloading rules: when a player may be spent on the next cue, when to back off, what counts as next, and
// how readiness is reported. Also guards a live-show rule: no browser dialog that pauses the page. Runs without a browser.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { assert, importCompiled, report } from './runner.mjs';

const feature = new URL('../../src/features/signal-control/', import.meta.url).pathname;
const S = await importCompiled(join(feature, 'lib/standby.ts'));

const base = { mode: 'three', loading: false, fading: false, loopStandbyNeeded: false, secondsToLoopStandby: Infinity, holding: false };
const plan = (over) => S.planStandby({ ...base, ...over });

assert('three players is the default, and unknown saved values fall back to it', S.DEFAULT_STANDBY === 'three' && S.normalizeStandby('seven') === 'three' && S.normalizeStandby('two') === 'two' && S.maxPlayers('three') === 3 && S.maxPlayers('two') === 2 && S.maxPlayers('off') === 2);
assert('preloading off never holds a next-cue player', !plan({ mode: 'off' }).hold && plan({ mode: 'off' }).why === 'off');
assert('three players: the next cue is held through a dissolve and beside the loop standby', plan({ fading: true }).hold && plan({ loopStandbyNeeded: true, secondsToLoopStandby: 0 }).hold);
assert('the video going on air loads first: nothing new is prepared while it does', !plan({ loading: true }).hold && !plan({ loading: true, mode: 'two' }).hold && plan({ loading: true, holding: true }).hold && !plan({ loading: true, holding: true, mode: 'two' }).hold);
assert('two players: the loop standby always wins', !plan({ mode: 'two', loopStandbyNeeded: true, holding: true }).hold && plan({ mode: 'two', loopStandbyNeeded: true }).why === 'loop');
assert('two players: no next-cue player during a dissolve (both are on screen)', !plan({ mode: 'two', fading: true, holding: true }).hold && plan({ mode: 'two', fading: true }).why === 'transition');
assert('two players: it does not start preparing what the loop would throw away at once', !plan({ mode: 'two', secondsToLoopStandby: 1 }).hold && plan({ mode: 'two', secondsToLoopStandby: 5 }).hold);
assert('…but keeps one it already holds until the loop actually needs the player', plan({ mode: 'two', secondsToLoopStandby: 1, holding: true }).hold);

assert('the next-cue player never takes a window over its limit, whatever else is open', S.roomForCue('three', 2) && !S.roomForCue('three', 3) && S.roomForCue('two', 1) && !S.roomForCue('two', 2) && !S.roomForCue('off', 0));

assert('a late callback is not a stall when frames kept arriving; one frame held over 100 ms is', !S.stalled(320, 10) && !S.stalled(67, 1) && S.stalled(133, 1) && S.stalled(500, 2) && S.stalled(150, 0));

// ---- backing off
const ok = { totalFrames: 150, droppedFrames: 3, longGaps: 0 };
assert('normal playback is not treated as suffering', !S.suffered(ok) && !S.suffered({ totalFrames: 10, droppedFrames: 10, longGaps: 0 }) && !S.suffered({ totalFrames: 150, droppedFrames: 15, longGaps: 2 }));
assert('more than a tenth of frames dropped, or repeated long gaps, is', S.suffered({ totalFrames: 150, droppedFrames: 16, longGaps: 0 }) && S.suffered({ totalFrames: 150, droppedFrames: 0, longGaps: 3 }));
const first = S.backOff(S.NO_BACKOFF, 1000);
const second = S.backOff(first, 500_000);
assert('the first slowdown lowers the limit for two minutes; each later one lasts twice as long, up to ten', first.until === 121_000 && first.steps === 1 && second.length === 240_000 && S.backOff(S.backOff(second, 0), 0).length === 600_000);
const again = S.backOff(first, 60_000);
assert('suffering again while held down goes one step further; after it has expired it starts again at one step', again.steps === 2 && S.backOff(again, 61_000).steps === 2 && second.steps === 1);
assert('three players step down to two, then to no preloading', S.modeAfterBackoff('three', first, 60_000) === 'two' && S.modeAfterBackoff('three', again, 90_000) === 'off');
assert('a two-player setting steps down to no preloading, so the fallback also helps there', S.modeAfterBackoff('two', first, 60_000) === 'off' && S.modeAfterBackoff('off', first, 60_000) === 'off');
assert('the lower limit applies only while it lasts', S.modeAfterBackoff('three', first, 130_000) === 'three' && S.modeAfterBackoff('three', S.NO_BACKOFF, 0) === 'three');

// ---- what comes next
const cues = [{ id: 'a', presetId: '001', label: 'Open', durationSec: 60 }, { id: 'b', presetId: '002', label: 'Dive', durationSec: 30 }, { id: 'c', presetId: '016', label: 'Squadron', durationSec: 45 }];
const next = (over) => S.nextTarget({ cued: null, programPresetId: '001', sequence: null, cues, setLoops: true, override: false, ...over });
assert('with nothing cued and no set running, nothing is preloaded (the library is never guessed at)', next({}) === null);
const scheduled = next({ sequence: { cueId: 'a', elapsedSec: 20 } });
assert('a running set preloads its next scheduled cue, and knows when it is due', scheduled.source === 'set' && scheduled.presetId === '002' && scheduled.cueId === 'b' && scheduled.inSec === 40);
assert('the operator’s own cue comes before the set’s', next({ cued: '016', sequence: { cueId: 'a', elapsedSec: 1 } }).source === 'operator');
assert('a cue for what is already on air is ignored', next({ cued: '001' }) === null);
assert('a looping set wraps to its first cue; a set that ends has no next one', next({ sequence: { cueId: 'c', elapsedSec: 1 }, programPresetId: '016' }).cueId === 'a' && next({ sequence: { cueId: 'c', elapsedSec: 1 }, setLoops: false }) === null);
assert('while the operator has taken over in Hybrid, scheduled cues are not preloaded', next({ sequence: { cueId: 'a', elapsedSec: 1 }, override: true }) === null && next({ cued: '016', override: true }).presetId === '016');
assert('a single-cue set has nothing next', S.nextTarget({ cued: null, programPresetId: '001', sequence: { cueId: 'a', elapsedSec: 1 }, cues: [cues[0]], setLoops: true, override: false }) === null);

// ---- readiness
assert('the operator sees the less ready of preview and projector', S.combinedState('ready', 'preparing') === 'preparing' && S.combinedState('waiting', 'ready') === 'waiting' && S.combinedState('ready', 'ready') === 'ready' && S.combinedState('preparing', 'unavailable') === 'unavailable' && S.combinedState('ready', null) === 'ready');
assert('both windows name a video the same way', S.mediaKeyOf('016', 'v-abc', 3) === '016|v-abc|3' && S.mediaKeyOf('001', '', 0) === '001||0');

// ---- the live-show rule
const files = [];
const walk = (dir) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name)) files.push(path); } };
walk(feature);
const offenders = files.filter((path) => {
  const code = readFileSync(path, 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  return /\bwindow\.(confirm|alert|prompt)\s*\(|(^|[^.\w])(confirm|alert|prompt)\s*\(\s*['"`]/.test(code);
});
assert(`no Signal Control code opens a browser dialog that would pause the projector (${files.length} files checked)`, offenders.length === 0 && files.length > 50);

report('signalControlStandby');
