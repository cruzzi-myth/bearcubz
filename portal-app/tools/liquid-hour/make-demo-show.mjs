// A one-hour DEMONSTRATION show for the Liquid Hour pilot rehearsal. It is a rehearsal structure, not an artistic setlist: it uses only the approved
// test cinematics (001 and 016) and built-in effects, and keeps each environment to its own visual vocabulary (liquid effects and atmosphere with 001,
// corruption effects and atmosphere with 016) so nothing unrelated is mixed. It touches no preset, look or setting of the owner's: it is a show file you
// import (Engine → Shows → Import) and play, rehearse or delete.
//
//   node tools/liquid-hour/make-demo-show.mjs > liquid-hour-demo-show.json                (the show file)
//   node tools/liquid-hour/make-demo-show.mjs --variation 001=<variation id> --variation 016=<variation id>   (pin a variation per cinematic; ids from your library)
//
// Each cue's `notes` says what the operator practises there (manual intervention, hybrid, emergency blackout, recovery). Run it in Hybrid mode.
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';

const args = process.argv.slice(2); const variations = {}; let second = '016';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--variation' && args[i + 1]) { const [p, v] = args[i + 1].split('='); if (p && v) variations[p] = v; i += 1; }
  // Where cinematic 016 is not loaded (a rehearsal on a library that has only 001 and 002), name the cinematic to use for the second world instead.
  else if (args[i] === '--second' && /^[A-Za-z0-9_-]{1,12}$/.test(args[i + 1] ?? '')) { second = args[i + 1]; i += 1; }
}

/** [name, minutes, preset, notes, events], events as [seconds, kind, action, target, extra]. Grid: { unit: 'bar'|'beat'|'phrase' }. */
const PLAN = [
  ['Arrival', 5, '001', 'Doors and settle. Nothing aggressive. Practise: take the Director off, leave the show on Hybrid.', [
    [0, 'background', 'enter', 'midnight'], [10, 'branding', 'enter', ''], [20, 'fx', 'enter', 'at-liquid', { grid: 'bar' }], [120, 'speed', 'set', 'rate', { value: 0.4 }], [240, 'fx', 'enter', 'lq-flow', { grid: 'phrase' }]]],
  ['First pulse', 6, '001', 'The room warms up. Practise: nudge the tempo by hand and watch Hybrid step back for 20 seconds, then rejoin.', [
    [0, 'transition', 'set', 'crossfade', { value: 0.2 }], [30, 'fx', 'enter', 'lq-refraction', { grid: 'bar' }], [150, 'speed', 'set', 'rate', { value: 0.55 }], [270, 'fx', 'exit', 'lq-flow', { grid: 'bar' }], [300, 'fx', 'enter', 'lq-turbulence', { grid: 'phrase' }]]],
  ['Build one', 5, '001', 'Energy climbs. Practise: take over with Manual mode, press Next yourself, then hand back to Hybrid.', [
    [0, 'speed', 'set', 'rate', { value: 0.6 }], [60, 'fx', 'enter', 'lq-viscous', { grid: 'bar' }], [180, 'fx', 'exit', 'lq-refraction', { grid: 'bar' }], [240, 'speed', 'set', 'rate', { value: 0.7 }]]],
  ['Release', 4, '001', 'A breath. Practise: raise and lower the master intensity by hand.', [
    [0, 'fx', 'exit', 'lq-turbulence', { grid: 'bar' }], [10, 'background', 'enter', 'violet'], [30, 'speed', 'set', 'rate', { value: 0.35 }], [60, 'fx', 'enter', 'lq-underwater', { grid: 'phrase' }]]],
  ['Change of world', 5, '016', 'A deliberate change of visual direction (Liquid to Neo Tokyo). Practise: the beat-quantised change at the bar line.', [
    [0, 'transition', 'set', 'crossfade', { value: 0.35 }], [0, 'fx', 'exit', 'at-liquid'], [0, 'fx', 'exit', 'lq-viscous'], [0, 'fx', 'exit', 'lq-underwater'], [10, 'background', 'enter', 'black'], [20, 'fx', 'enter', 'at-neotokyo', { grid: 'bar' }], [90, 'speed', 'set', 'rate', { value: 0.55 }]]],
  ['Neon run', 6, '016', 'Hard and fast. Practise: the EMERGENCY BLACKOUT button (B) once, then lift it yourself. The show will not lift your blackout.', [
    [30, 'fx', 'enter', 'cr-interference', { grid: 'bar' }], [120, 'speed', 'set', 'rate', { value: 0.75 }], [210, 'fx', 'enter', 'cr-chromatic', { grid: 'phrase' }], [300, 'fx', 'exit', 'cr-interference', { grid: 'bar' }]]],
  ['Peak', 6, '016', 'The top of the hour. Everything flash-limited, nothing removed. Practise: the emergency effects bypass, then re-enable.', [
    [0, 'speed', 'set', 'rate', { value: 0.85 }], [20, 'fx', 'enter', 'cr-fragment', { grid: 'bar' }], [180, 'fx', 'enter', 'cr-tearing', { grid: 'phrase' }], [300, 'fx', 'exit', 'cr-chromatic', { grid: 'bar' }]]],
  ['Down', 5, '016', 'Pull back. Practise: pause and resume the show clock.', [
    [0, 'fx', 'exit', 'cr-fragment'], [0, 'fx', 'exit', 'cr-tearing'], [15, 'speed', 'set', 'rate', { value: 0.5 }], [60, 'background', 'enter', 'midnight']]],
  ['Return', 5, '001', 'Back to the first world. Practise: Jump to this cue from the dropdown after a deliberate stop.', [
    [0, 'transition', 'set', 'crossfade', { value: 0.3 }], [0, 'fx', 'exit', 'at-neotokyo'], [20, 'fx', 'enter', 'at-liquid', { grid: 'bar' }], [90, 'fx', 'enter', 'lq-chrome', { grid: 'phrase' }], [180, 'speed', 'set', 'rate', { value: 0.5 }]]],
  ['Long wave', 6, '001', 'A slow swell. Practise: rehearse recovery here: reload the page and resume from the saved position (it comes back paused).', [
    [0, 'fx', 'exit', 'lq-chrome', { grid: 'bar' }], [30, 'fx', 'enter', 'lq-morph', { grid: 'phrase' }], [180, 'speed', 'set', 'rate', { value: 0.65 }]]],
  ['Last build', 4, '001', 'The final climb.', [
    [0, 'fx', 'enter', 'lq-feedback', { grid: 'bar' }], [120, 'speed', 'set', 'rate', { value: 0.8 }], [200, 'fx', 'exit', 'lq-morph', { grid: 'bar' }]]],
  ['Close', 3, '001', 'Landing. The show ends in a blackout of its own; the operator can lift it.', [
    [0, 'fx', 'exit', 'lq-feedback', { grid: 'bar' }], [10, 'speed', 'set', 'rate', { value: 0.3 }], [60, 'branding', 'exit', ''], [165, 'blackout', 'on', 'blackout']]],
];

let show = t.newShow('Liquid Hour demonstration (rehearsal structure)');
for (const [name, minutes, planned, notes, events] of PLAN) {
  const preset = planned === '016' ? second : planned; // the second world's cinematic (016 unless --second says otherwise)
  let cue = { ...t.newCue(name, minutes * 60), presetId: preset, notes };
  if (variations[preset] ?? variations[planned]) cue = { ...cue, variationId: variations[preset] ?? variations[planned] };
  show = t.addCue(show, cue);
  const id = show.cues.at(-1).id;
  for (const [atSec, kind, action, target, extra = {}] of events) {
    show = t.addEvent(show, id, { kind, action, target, time: { atSec, ...(extra.grid ? { grid: { unit: extra.grid, count: 1 } } : {}) }, ...(extra.value !== undefined ? { value: extra.value } : {}), enabled: true });
  }
}
show = { ...show, loop: false };
process.stdout.write(`${t.serializeShow(show)}\n`);
