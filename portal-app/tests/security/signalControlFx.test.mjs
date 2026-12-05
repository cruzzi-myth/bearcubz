// The FX engine's logic: registry integrity, safe loading of saved chains, audio modulation, flash limits, the
// performance budget, overlay validation and shader/registry consistency. Runs without a browser.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert, report } from './runner.mjs';

/** These modules import one another, so they are bundled (the shared runner only transpiles single files). */
async function bundle(relative) {
  const entry = new URL(`../../src/features/signal-control/${relative}`, import.meta.url).pathname;
  const out = join(mkdtempSync(join(tmpdir(), 'sc-fx-')), 'module.mjs');
  writeFileSync(out, execFileSync('npx', ['--yes', 'esbuild', entry, '--bundle', '--format=esm'], { encoding: 'utf8' }));
  return import(pathToFileURL(out).href);
}
const [registry, rackLib, resolve, budget, shaders, graphics] = await Promise.all(['fx/registry.ts', 'fx/rack.ts', 'fx/resolve.ts', 'fx/budget.ts', 'fx/shaders.ts', 'lib/graphics.ts'].map(bundle));
const { EFFECTS, effectById, targetRange, modTargets, FX_SOURCES, CURVES } = registry;
const { defaultRack, normalizeRack, parseRackFile, serializeRack, patchEffect, moveEffect, resetEffect, assignment } = rackLib;

// ---- registry
const REQUIRED = ['hue', 'saturation', 'duotone', 'bloom', 'rgbsplit', 'ripple', 'displace', 'wave', 'kaleidoscope', 'mirror', 'pixelate', 'grain', 'scanlines', 'feedback', 'zoom', 'particles', 'vignette', 'glitch', 'exposure', 'strobe'];
assert('all 20 directive effects are registered (plus frequency colour)', REQUIRED.every((id) => effectById(id)) && EFFECTS.length === 21);
assert('every effect is versioned, built-in, costed and described', EFFECTS.every((e) => e.version >= 1 && e.adapter === 'builtin-glsl' && e.cost >= 1 && e.cost <= 5 && e.hint.length > 10));
assert('parameter defaults are inside their ranges', EFFECTS.every((e) => e.params.every((p) => (p.type === 'float' ? p.default >= p.min && p.default <= p.max : p.type === 'choice' ? p.options.includes(p.default) : p.type === 'color' ? /^#[0-9a-f]{6}$/i.test(p.default) : typeof p.default === 'boolean'))));
assert('every effect has exactly one shader, and no shader is orphaned', EFFECTS.filter((e) => e.id !== 'bloom').every((e) => shaders.EFFECT_SHADERS[e.id]) && Object.keys(shaders.EFFECT_SHADERS).every((id) => effectById(id)) && !shaders.EFFECT_SHADERS.bloom);
assert('every p_ uniform a shader declares is a real parameter (or resolver value)', Object.entries(shaders.EFFECT_SHADERS).every(([id, code]) => [...code.matchAll(/uniform\s+\w+\s+p_(\w+);/g)].every((m) => effectById(id).params.some((p) => p.id === m[1]) || (id === 'glitch' && m[1] === 'step') || (id === 'strobe' && m[1] === 'level'))));
assert('no shader contains an unbounded loop', Object.values(shaders).concat(Object.values(shaders.EFFECT_SHADERS)).filter((v) => typeof v === 'string').every((code) => !/\bwhile\b|\bdo\s*\{|for\s*\(\s*;/.test(code)));
assert('the seven required modulation sources and the response curves exist', ['sub', 'bass', 'mid', 'high', 'level', 'beat', 'bpm'].join() === FX_SOURCES.join() && CURVES.length >= 4);
assert('every effect can link audio to its intensity and mix', EFFECTS.every((e) => modTargets(e).some((t) => t.id === 'intensity') && modTargets(e).some((t) => t.id === 'mix')));
assert('speed is only offered where it does something', targetRange(effectById('mirror'), 'speed') === null && targetRange(effectById('grain'), 'speed') !== null);

// ---- rack
const start = defaultRack();
assert('the default chain holds every effect once, with three enabled but silent until audio', start.effects.length === 21 && new Set(start.effects.map((e) => e.id)).size === 21 && start.effects.filter((e) => e.enabled).every((e) => e.intensity === 0) && start.effects.filter((e) => e.enabled).map((e) => e.id).sort().join() === 'exposure,freqcolor,ripple');
assert('strobe is never enabled by default', !start.effects.find((e) => e.id === 'strobe').enabled);
const hostile = normalizeRack({ effects: [
  { id: 'hue', enabled: true, intensity: 99, speed: -4, mix: 'x', params: { angle: 1e9, extra: 'alert(1)' }, mods: [{ target: 'angle', source: 'bass', sensitivity: 100, min: -999, max: 999, amount: 3, curve: 'zap' }, { target: 'angle', source: 'mid', min: 0, max: 1 }, { target: '__proto__', source: 'bass' }, { target: 'mix', source: 'eval' }] },
  { id: 'hue', enabled: false }, { id: 'evil-shader', fragment: 'void main(){}' }, null, { id: 'strobe', enabled: true, params: { rate: 40, tint: 'red' } },
] });
const hue = hostile.rack.effects[0];
assert('a hostile file is rebuilt value by value', hue.id === 'hue' && hue.intensity === 1 && hue.speed === 0 && hue.mix === 1 && hue.params.angle === 180 && !('extra' in hue.params) && hue.mods.length === 1 && hue.mods[0].sensitivity === 4 && hue.mods[0].min === -180 && hue.mods[0].max === 180 && hue.mods[0].amount === 1 && hue.mods[0].curve === 'linear');
assert('unknown effects are dropped and reported; duplicates ignored; the rest appended off', hostile.rack.effects.length === 21 && /unknown/.test(hostile.warnings.join()) && !hostile.rack.effects.some((e) => e.id === 'evil-shader') && hostile.rack.effects.filter((e) => e.enabled).length === 2);
assert('a strobe rate can never be loaded above 3 a second', hostile.rack.effects.find((e) => e.id === 'strobe').params.rate === 2.7);
const newer = normalizeRack({ effects: [{ id: 'hue', v: 99, enabled: true }] });
assert('an effect saved by a newer version is switched off, not guessed at', !newer.rack.effects[0].enabled && /newer version/.test(newer.warnings[0]));
let rack = patchEffect(start, 'kaleidoscope', { enabled: true, intensity: 0.8, params: { segments: 9 } });
rack = moveEffect(rack, 'kaleidoscope', -1);
const roundTrip = parseRackFile(serializeRack(rack, 'Night'));
assert('save and load round-trips settings and order', roundTrip.ok && roundTrip.name === 'Night' && JSON.stringify(roundTrip.rack) === JSON.stringify(rack) && roundTrip.rack.effects.findIndex((e) => e.id === 'kaleidoscope') === start.effects.findIndex((e) => e.id === 'kaleidoscope') - 1);
assert('other files are refused', !parseRackFile('{').ok && !parseRackFile('{"effects":[]}').ok && !parseRackFile(JSON.stringify({ kind: 'signal-control.fx-rack', schema: 2, effects: [] })).ok && !parseRackFile('x'.repeat(300_000)).ok);
assert('reset restores one effect and keeps its place', JSON.stringify(resetEffect(patchEffect(start, 'ripple', { enabled: false, intensity: 1, mods: [] }), 'ripple')) === JSON.stringify(start));

// ---- modulation
const levels = { sub: 0.2, bass: 0.8, mid: 0.4, high: 0.1, level: 0.5, beat: 1, detectedBpm: null, spectrum: [], waveform: [] };
const base = { rack: start, bypass: false, strobeArmed: false, flashSafety: true, audioDepth: 1, levels: null, playing: true, bpm: 120, beatAnchorMs: 0, palette: ['#05050b', '#00bfff'], wantGlow: 0, wantPulse: 0, nowMs: 10_000 };
assert('with no audio input the default chain does nothing at all', resolve.resolveFrame(base, resolve.newResolveMemory()).passes.length === 0);
const run = (input, ms = 1500, memory = resolve.newResolveMemory()) => { let frame; for (let t = 0; t <= ms; t += 33) frame = resolve.resolveFrame({ ...input, nowMs: input.nowMs + t }, memory); return frame; };
const loud = run({ ...base, levels });
assert('with audio the default chain moves: ripple, frequency colour, exposure', ['ripple', 'freqcolor', 'exposure'].every((id) => loud.passes.some((p) => p.id === id)) && loud.tintMix[0] > 0.5);
assert('reactive intensity scales audio links down to nothing', run({ ...base, levels, audioDepth: 0 }).passes.length === 0 && run({ ...base, levels, audioDepth: 0.5 }).passes.find((p) => p.id === 'freqcolor').intensity < loud.passes.find((p) => p.id === 'freqcolor').intensity);
const mapped = { ...assignment('intensity', 'bass', 0.2, 0.6, { smoothing: 0 }) };
assert('minimum and maximum bound the mapped value', resolve.modulate(0, 0, mapped, 1) === 0.2 && Math.abs(resolve.modulate(0, 1, mapped, 1) - 0.6) < 1e-9);
assert('the modulation intensity blends between manual and mapped', Math.abs(resolve.modulate(1, 0, { ...mapped, amount: 0.5 }, 1) - 0.6) < 1e-9);
assert('with nothing to listen to a parameter stays manual', resolve.modulate(0.7, null, mapped, 1) === 0.7);
assert('response curves shape the signal', resolve.applyCurve(0.5, 'linear') === 0.5 && resolve.applyCurve(0.5, 'ease-in') === 0.25 && resolve.applyCurve(0.5, 'ease-out') === 0.75 && resolve.applyCurve(0.25, 's-curve') < 0.25 && resolve.applyCurve(0.49, 'gate') === 0 && resolve.applyCurve(0.51, 'gate') === 1);
assert('sensitivity scales and clips the signal', resolve.shapeSignal(0, 0.4, { sensitivity: 2, smoothing: 0 }, 33) === 0.8 && resolve.shapeSignal(0, 0.9, { sensitivity: 4, smoothing: 0 }, 33) === 1);
const fast = resolve.shapeSignal(resolve.shapeSignal(0, 1, { sensitivity: 1, smoothing: 0.5 }, 16.5), 1, { sensitivity: 1, smoothing: 0.5 }, 16.5);
assert('smoothing behaves the same at 30 and 60 updates a second', Math.abs(fast - resolve.shapeSignal(0, 1, { sensitivity: 1, smoothing: 0.5 }, 33)) < 1e-9);
assert('the BPM source needs no audio but stops when paused', resolve.sourceSignal('bpm', base) !== null && resolve.sourceSignal('bpm', { ...base, playing: false }) === null && resolve.sourceSignal('bass', base) === null);
assert('bypass empties the chain and the L4 pulses at once', (() => { const f = run({ ...base, levels, bypass: true, wantPulse: 1, wantGlow: 1 }, 300); return f.passes.length === 0 && f.pulse === 0 && f.glow === 0; })());
const duo = run({ ...base, rack: patchEffect(start, 'duotone', { enabled: true }) }, 100);
assert('duotone takes the preset palette', duo.passes.find((p) => p.id === 'duotone').values.highlight[2] === 1 && duo.passes.find((p) => p.id === 'duotone').values.shadow[2] < 0.1);
const order = run({ ...base, rack: moveEffect(patchEffect(patchEffect(start, 'wave', { enabled: true }), 'displace', { enabled: true }), 'wave', -1) }, 100).passes.map((p) => p.id);
assert('passes run in rack order', order.indexOf('wave') < order.indexOf('displace'));
const paused = resolve.newResolveMemory();
const waveOn = { ...base, rack: patchEffect(start, 'wave', { enabled: true }) };
const phaseAt = run(waveOn, 500, paused).passes[0].phase;
assert('animation freezes while the show is paused', run({ ...waveOn, playing: false, nowMs: 20_000 }, 500, paused).passes[0].phase === phaseAt);

// ---- flash safety
/** Count brightness rises (>= 0.05 climbs after a fall) in the busiest second of a series. */
function worstFlashes(series, threshold = 0.05) {
  const starts = []; let low = series[0].v; let high = series[0].v; let rising = false;
  for (const { t, v } of series) {
    if (!rising) { low = Math.min(low, v); if (v - low >= threshold) { rising = true; high = v; starts.push(t); } }
    else { high = Math.max(high, v); if (high - v >= threshold) { rising = false; low = v; } }
  }
  return Math.max(0, ...starts.map((s) => starts.filter((t) => t >= s && t < s + 1000).length));
}
const armed = patchEffect(patchEffect(start, 'strobe', { enabled: true, intensity: 1, params: { rate: 3, depth: 1 } }), 'exposure', { enabled: true, intensity: 0, mods: [assignment('intensity', 'bass', 0, 1, { smoothing: 0 })] });
assert('an enabled strobe does nothing until armed', !run({ ...base, rack: armed }, 1000).passes.some((p) => p.id === 'strobe'));
const lift = (f) => Math.max(f.pulse, f.glow, ...f.passes.map((p) => (p.id === 'strobe' ? p.values.level * p.intensity : p.id === 'exposure' ? p.intensity * (p.values.stops / 1.2) : 0)), 0);
const hammer = (flashSafety) => { const memory = resolve.newResolveMemory(); const out = []; for (let t = 0; t < 8000; t += 33) { const kick = Math.floor(t / 70) % 2; out.push({ t, v: lift(resolve.resolveFrame({ ...base, rack: armed, strobeArmed: true, flashSafety, levels: { ...levels, bass: kick, beat: kick }, bpm: 200, wantPulse: kick, wantGlow: 1 - kick, nowMs: 50_000 + t }, memory)) }); } return out; };
const safe = worstFlashes(hammer(true));
assert(`strobe, beat pulse, bass glow and a 7 Hz exposure kick together give at most 3 rises a second with safety on (got ${safe})`, safe <= 3);
// The failure the browser measurement found: smaller (2%) rises, at many timing offsets between strobe and beat.
let worstSmall = 0;
for (let trial = 0; trial < 40; trial += 1) {
  const memory = resolve.newResolveMemory(); const series = []; const beatMs = 480 + trial;
  const both = patchEffect(patchEffect(start, 'strobe', { enabled: true, intensity: 1, params: { rate: 2.7, depth: 1 } }), 'exposure', { enabled: true, intensity: 0, params: { stops: 1.2 }, mods: [assignment('intensity', 'beat', 0, 1, { smoothing: 0 })] });
  for (let t = 0; t < 12_000; t += 33) {
    const beat = Math.max(0, 1 - ((t + trial * 13) % beatMs) / 260);
    const f = resolve.resolveFrame({ ...base, rack: both, strobeArmed: true, levels: { ...levels, bass: beat, beat }, wantGlow: beat, wantPulse: 1 - beat, nowMs: 100_000 + t }, memory);
    const ex = f.passes.find((p) => p.id === 'exposure'); const st = f.passes.find((p) => p.id === 'strobe');
    const gain = ex ? Math.pow(2, ex.intensity * ex.values.stops * 0.65 * 2.2) : 1;
    series.push({ t, v: Math.min(1, 0.12 * gain * Math.pow(st ? 1 - st.values.level * st.intensity : 1, 2.2)) + 0.12 * (f.glow + f.pulse) * 0.22 });
  }
  worstSmall = Math.max(worstSmall, worstFlashes(series, 0.02));
}
assert(`across 40 timing offsets, strobe beside beat exposure, glow and pulse never gives more than 3 rises of 2% a second (worst ${worstSmall})`, worstSmall <= 3);
// The same limiter under a machine that is struggling: irregular frame times, stalls of 150 to 300 ms and catch-up bursts. The decision
// clock must still never allow more than 3 rises in any second at 2%, 5% or 10%; the rendering measurement in the browser is judged against this.
{
  let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const worst = { 0.02: 0, 0.05: 0, 0.1: 0 };
  for (let trial = 0; trial < 120; trial += 1) {
    const memory = resolve.newResolveMemory(); const series = []; const beatMs = 330 + Math.floor(rnd() * 300);
    const both = patchEffect(patchEffect(start, 'strobe', { enabled: true, intensity: 1, params: { rate: 2.7, depth: 1 } }), 'exposure', { enabled: true, intensity: 0, params: { stops: 1.2 }, mods: [assignment('intensity', 'beat', 0, 1, { smoothing: 0 })] });
    let t = 0;
    while (t < 12_000) {
      const roll = rnd();
      t += roll < 0.04 ? 150 + rnd() * 150 : roll < 0.12 ? 2 + rnd() * 6 : 10 + rnd() * 40; // a stall, a burst of quick frames, or an ordinary frame
      const beat = Math.max(0, 1 - ((t + trial * 7) % beatMs) / 260);
      const f = resolve.resolveFrame({ ...base, rack: both, strobeArmed: true, levels: { ...levels, bass: beat, beat }, wantGlow: beat, wantPulse: 1 - beat, nowMs: 200_000 + t }, memory);
      const ex = f.passes.find((p) => p.id === 'exposure'); const st = f.passes.find((p) => p.id === 'strobe');
      const gain = ex ? Math.pow(2, ex.intensity * ex.values.stops * 0.65 * 2.2) : 1;
      series.push({ t, v: Math.min(1, 0.12 * gain * Math.pow(st ? 1 - st.values.level * st.intensity : 1, 2.2)) + 0.12 * (f.glow + f.pulse) * 0.22 });
    }
    for (const th of [0.02, 0.05, 0.1]) worst[th] = Math.max(worst[th], worstFlashes(series, th));
  }
  assert(`under 120 runs of irregular frame timing (stalls, bursts) the limiter never allows more than 3 rises a second at 2%, 5% or 10% (worst ${worst[0.02]} / ${worst[0.05]} / ${worst[0.1]})`, worst[0.02] <= 3 && worst[0.05] <= 3 && worst[0.1] <= 3);
}
const paused_ = run({ ...base, rack: patchEffect(patchEffect(patchEffect(start, 'strobe', { enabled: true }), 'bloom', { enabled: true }), 'exposure', { enabled: true, intensity: 0.8, mods: [] }), strobeArmed: true, wantGlow: 1, wantPulse: 1 }, 600);
const open_ = run({ ...base, rack: patchEffect(patchEffect(patchEffect(start, 'strobe', { enabled: true }), 'bloom', { enabled: true }), 'exposure', { enabled: true, intensity: 0.8, mods: [] }), strobeArmed: false, wantGlow: 1, wantPulse: 1 }, 600);
assert('other brightness pulses pause only while the armed strobe runs with safety on', !paused_.passes.some((p) => p.id === 'exposure' || p.id === 'bloom') && paused_.glow === 0 && paused_.pulse === 0 && open_.passes.some((p) => p.id === 'exposure') && open_.passes.some((p) => p.id === 'bloom') && open_.glow > 0);

const strobeOnly = patchEffect(start, 'strobe', { enabled: true, intensity: 1, params: { rate: 3, depth: 1 } });
const alone = (flashSafety, rate) => { const memory = resolve.newResolveMemory(); const out = []; for (let t = 0; t < 8000; t += 33) { const f = resolve.resolveFrame({ ...base, rack: patchEffect(strobeOnly, 'strobe', { params: { rate } }), strobeArmed: true, flashSafety, nowMs: 90_000 + t }, memory); out.push({ t, v: f.passes.find((p) => p.id === 'strobe')?.values.level ?? 0 }); } return out; };
assert('the strobe never exceeds 3 flashes a second, safety on or off', worstFlashes(alone(true, 3)) <= 3 && worstFlashes(alone(false, 3)) <= 3);
assert('with safety on the strobe depth is limited', Math.max(...alone(true, 2).map((s) => s.v)) <= resolve.SAFE_STROBE_DEPTH + 1e-9 && Math.max(...alone(false, 2).map((s) => s.v)) > 0.9);
const red = resolve.tameRed([1, 0, 0]);
assert('a saturated red flash colour is desaturated', red[0] / (red[0] + red[1] + red[2]) <= 0.701 && JSON.stringify(resolve.tameRed([0.7, 0.65, 1])) === JSON.stringify([0.7, 0.65, 1]));
const held = resolve.holdSafely({ ...loud, passes: [{ id: 'strobe' }, { id: 'exposure' }, { id: 'hue' }], glow: 1, pulse: 1, guard: false }, loud.atMs + 2000);
assert('a projector that loses the workstation keeps the look but drops everything that flashes', held.passes.map((p) => p.id).join() === 'hue' && held.glow === 0 && held.pulse === 0 && held.guard === true);

// ---- every uniform a shader reads is actually supplied
const everything = { schema: 1, effects: start.effects.map((e) => ({ ...e, enabled: true, intensity: 0.5, mods: e.id === 'ripple' ? e.mods : [] })) };
const full = run({ ...base, rack: everything, strobeArmed: true, flashSafety: false, levels }, 200); // safety on would pause two of them beside the strobe
assert('with all effects on, each pass carries a value for every p_ uniform its shader declares', full.passes.length === 21 && full.passes.filter((p) => p.id !== 'bloom').every((p) => [...shaders.EFFECT_SHADERS[p.id].matchAll(/uniform\s+\w+\s+p_(\w+);/g)].every((m) => p.values[m[1]] !== undefined)));
const steps = (flashSafety, speed) => { const memory = resolve.newResolveMemory(); const rackG = patchEffect(start, 'glitch', { enabled: true, speed }); const out = []; for (let t = 0; t < 5000; t += 33) out.push(resolve.resolveFrame({ ...base, rack: rackG, flashSafety, nowMs: 700_000 + t }, memory).passes.find((p) => p.id === 'glitch').values.step); return out.filter((v, i) => i && v !== out[i - 1]).length / 5; };
assert(`the glitch pattern animates, under 3 changes a second with safety on even at 3x speed (${steps(true, 3)}/s; ${steps(false, 3)}/s with safety off)`, steps(true, 3) >= 2 && steps(true, 3) <= 3 && steps(false, 3) > 3);

// ---- performance budget
const settings = { auto: true, targetFps: 45, maxHeight: 1080 };
let state = budget.newBudgetState();
let now = 0;
const feed = (ms, seconds, running = true) => { for (let elapsed = 0; elapsed < seconds * 1000; elapsed += ms) { now += ms; budget.observeFrame(state, ms, now, settings, running); } };
/** Effects that are the cause: slow while they run, fast once the last step removes them. */
const costly = (seconds, slow = 40) => { for (let elapsed = 0; elapsed < seconds * 1000;) { const bypassed = budget.LEVELS[state.level].bypass; const ms = bypassed ? 16.7 : slow; now += ms; elapsed += ms; budget.observeFrame(state, ms, now, settings, !bypassed); } };
feed(16.7, 6);
assert('on budget nothing is degraded', state.level === 0);
feed(40, 2);
assert('sustained slow frames step quality down one level at a time', state.level === 1);
let reached = 0;
for (let i = 0; i < 200 && reached < budget.MAX_LEVEL; i += 1) { costly(0.1); reached = Math.max(reached, state.level); }
assert('when the effects are the cause it can reach the last step (plain video)', reached === budget.MAX_LEVEL);
costly(8);
assert('recovery waits for sustained headroom', state.level === budget.MAX_LEVEL);
costly(4);
assert('then climbs back one step', state.level === budget.MAX_LEVEL - 1);
costly(3);
assert('a relapse returns to plain video and doubles the wait before trying again', state.level === budget.MAX_LEVEL && state.restoreAfterMs === 20_000 && !state.external);
state = budget.newBudgetState(); feed(33.4, 6, false); feed(33.4, 20);
assert('a 30 Hz projector is recognised as its natural pace: effects are left alone', state.level === 0 && state.idleMs === 33.4);
state = budget.newBudgetState();
let deepest = 0;
for (let i = 0; i < 300; i += 1) { feed(40, 0.1, !budget.LEVELS[state.level].bypass); deepest = Math.max(deepest, state.level); }
assert('if frames stay slow with the effects gone, it concludes they are not the cause and restores them', deepest === budget.MAX_LEVEL && state.level === 0 && state.external);
feed(40, 20);
assert('…and does not strip them again straight away', state.level === 0);
state = budget.newBudgetState(); feed(40, 8, false);
assert('slow frames with effects idle degrade nothing', state.level === 0);
feed(900, 5);
assert('hidden or throttled windows are ignored', state.level === 0);
assert('automatic degradation can be switched off; settings are sanitised', budget.observeFrame({ ...budget.newBudgetState(), level: 3 }, 40, 1, { ...settings, auto: false }, true).level === 0 && budget.sanitizeBudget({ targetFps: 1000, maxHeight: 9 }).targetFps === 45 && budget.sanitizeBudget({ maxHeight: 720 }).maxHeight === 720);

// ---- overlays and imported artwork
const text = graphics.newOverlay('text', 'ov-abcd1234');
assert('every overlay has opacity, position, scale, rotation, visibility and blend', graphics.OVERLAY_KINDS.every((kind) => { const o = graphics.newOverlay(kind, 'ov-abcd1234'); return ['opacity', 'x', 'y', 'scale', 'rotation', 'visible', 'blend', 'layer'].every((k) => k in o); }));
const rebuilt = graphics.normalizeOverlays([{ ...text, opacity: 9, x: -999, rotation: 720, blend: 'hack', text: 'a'.repeat(500), color: 'url(x)' }, { kind: 'image', id: 'ov-img00001', assetId: '../../etc' }, { ...text }, { kind: 'iframe', id: 'ov-bad00001' }]);
assert('overlays are rebuilt safely', rebuilt.length === 1 && rebuilt[0].opacity === 1 && rebuilt[0].x === -50 && rebuilt[0].rotation === 180 && rebuilt[0].blend === 'normal' && rebuilt[0].text.length === 80 && rebuilt[0].color === '#ffffff');
assert('overlay count and video decoders are capped', graphics.normalizeOverlays(Array.from({ length: 60 }, (_, i) => graphics.newOverlay('text', `ov-many${String(i).padStart(4, '0')}`))).length === 24 && graphics.normalizeOverlays(Array.from({ length: 8 }, (_, i) => graphics.newOverlay('video', `ov-vid${String(i).padStart(4, '0')}`, { assetId: 'gfx-abcd1234' }))).length === 3);
const bytes = (...parts) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p)] : p)));
assert('files are identified by content', graphics.sniffAsset(bytes([0x89], 'PNG\r\n'), 100).mime === 'image/png' && graphics.sniffAsset(bytes([0x1a, 0x45, 0xdf, 0xa3], 'xxxxxxxx'), 100).mime === 'video/webm' && graphics.sniffAsset(bytes('<svg xmlns="http://www.w3.org/2000/svg">'), 100).mime === 'image/svg+xml' && graphics.sniffAsset(bytes('<?xml version="1.0"?>\n<!-- logo -->\n<svg viewBox="0 0 1 1">'), 100).ok && !graphics.sniffAsset(bytes('<html><script>1</script>'), 100).ok && !graphics.sniffAsset(bytes('MZ not an image'), 100).ok);
assert('size limits apply by kind: still 50 MB, GIF 250 MB, WebM 2 GB, MP4 5 GB, SVG 1 MB', graphics.sniffAsset(bytes([0x89], 'PNG'), 30_000_000).ok && !graphics.sniffAsset(bytes([0x89], 'PNG'), 60_000_000).ok && graphics.sniffAsset(bytes('GIF89a'), 250_000_000).ok && !graphics.sniffAsset(bytes('GIF89a'), 300_000_000).ok && graphics.sniffAsset(bytes([0x1a, 0x45, 0xdf, 0xa3], 'xxxxxxxx'), 2_000_000_000).ok && graphics.sniffAsset(bytes([0, 0, 0, 0x18], 'ftypmp42'), 5_000_000_000).ok && !graphics.sniffAsset(bytes([0, 0, 0, 0x18], 'ftypmp42'), 6_000_000_000).ok && !graphics.sniffAsset(bytes('<svg >'), 2_000_000).ok);
const bad = ['<svg><script>alert(1)</script></svg>', '<svg onload="x()"></svg>', '<svg><foreignObject/></svg>', '<svg><a href="javascript:x"/></svg>', '<svg><image href="https://evil.example/x.png"/></svg>', '<svg><use xlink:href="//evil.example/s.svg#a"/></svg>', '<!DOCTYPE svg [<!ENTITY a "b">]><svg/>', '<svg><style>@import "x.css";</style></svg>', '<svg><rect fill="url(http://evil.example/p)"/></svg>'];
assert('active or externally-linking SVG is refused', bad.every((s) => graphics.svgProblem(s) !== null));
assert('ordinary vector art is accepted', graphics.svgProblem('<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="1" height="1"/><use href="#g"/><image href="data:image/png;base64,AAAA"/></svg>') === null);
assert('branding and palettes are validated', graphics.normalizeBranding({ opacity: 9, position: 'centre', blend: 'x', text: 'Hi' }, { visible: false, opacity: 0.8, blend: 'screen', text: '', position: 'bottom-right', logo: false }).opacity === 1 && graphics.normalizePalette(['#000000']) === undefined && graphics.normalizePalette(['#000000', 'red', '#ffffff']).length === 2);
// ---- workload profiles (RC2): only the render settings, every profile is a valid setting, and the default is Balanced exactly as RC1 behaved
{
  const P = budget.WORKLOAD_PROFILES;
  assert('three profiles: Performance, Balanced, Ultra', Object.keys(P).join() === 'performance,balanced,ultra');
  assert('each profile survives sanitising unchanged (it is a valid setting)', Object.keys(P).every((k) => JSON.stringify(budget.sanitizeBudget(P[k].settings)) === JSON.stringify(P[k].settings)));
  assert('Balanced is the default, and the default is what RC1 ran (1080p effects, 45 fps target, automatic)', budget.profileOf(budget.DEFAULT_BUDGET) === 'balanced' && budget.DEFAULT_BUDGET.maxHeight === 1080 && budget.DEFAULT_BUDGET.targetFps === 45 && budget.DEFAULT_BUDGET.auto === true);
  assert('a setting saved by RC1 (no preview height) reads back as Balanced', budget.profileOf(budget.sanitizeBudget({ auto: true, targetFps: 45, maxHeight: 1080 })) === 'balanced');
  assert('a hand-made mixture is reported as custom, not as a profile', budget.profileOf({ ...P.balanced.settings, maxHeight: 720 }) === 'performance' ? false : budget.profileOf({ ...P.balanced.settings, targetFps: 30 }) === null);
  assert('the profiles only differ in render controls: automatic stays on in all three', Object.values(P).every((p) => p.settings.auto === true));
  assert('Performance never renders more than Balanced, and Ultra never less', P.performance.settings.maxHeight <= P.balanced.settings.maxHeight && P.performance.settings.previewHeight <= P.balanced.settings.previewHeight && P.ultra.settings.maxHeight >= P.balanced.settings.maxHeight);
}

report('signalControlFx');
