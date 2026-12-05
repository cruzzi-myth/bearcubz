// Graphic Overlay Studio logic: the overlay model, the flash limiter across overlays, modulation, resource limits,
// quick overlays, generator drawing, the asset library, the bundle file and the SVG policy. Runs without a browser.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert, report } from './runner.mjs';

async function bundle(relative) {
  const entry = new URL(`../../src/features/signal-control/${relative}`, import.meta.url).pathname;
  const out = join(mkdtempSync(join(tmpdir(), 'sc-ov-')), 'module.mjs');
  writeFileSync(out, execFileSync('npx', ['--yes', 'esbuild', entry, '--bundle', '--format=esm'], { encoding: 'utf8' }));
  return import(pathToFileURL(out).href);
}
const [G, R, Gen, Draw, A, Svg, Fx, Analysis] = await Promise.all(['lib/graphics.ts', 'lib/overlayResolve.ts', 'lib/generators.ts', 'engine/generatorDraw.ts', 'lib/overlayAssets.ts', 'lib/svgPolicy.ts', 'fx/resolve.ts', 'lib/analysis.ts'].map(bundle));

// ---------------------------------------------------------------- the overlay model
const old = G.normalizeOverlay({ id: 'ov-before-stage-c', kind: 'shape', name: 'Ring', layer: 'L4', visible: true, opacity: 0.5, x: 40, y: 60, scale: 30, rotation: 10, blend: 'screen', variant: 'ring', color: '#112233', glow: false });
assert('an overlay saved before Stage C loads unchanged and gains neutral new controls', old.opacity === 0.5 && old.variant === 'ring' && old.speed === 1 && old.audio === 1 && old.limit === 1 && old.tint.amount === 0 && old.mods.length === 0);
assert('all ten generators exist with a name, controls and a shape', Gen.GENERATOR_IDS.length === 10 && Gen.GENERATOR_IDS.every((id) => { const d = Gen.generatorById(id); return d && d.name && d.params.length >= 4 && ['frame', 'square', 'strip'].includes(d.shape); }));
assert('every generator’s defaults survive its own validation unchanged', Gen.GENERATORS.every((d) => { const a = Gen.normalizeGeneratorValues(d, {}); return JSON.stringify(a) === JSON.stringify(Gen.normalizeGeneratorValues(d, a)) && d.params.every((p) => p.id in a); }));
const made = Gen.GENERATOR_IDS.map((id, i) => G.newOverlay('generator', `ov-gen-${String(i).padStart(4, '0')}`, { generator: id }));
assert('a new generator overlay is valid, and drives energy from sound only where it suggests a source', made.every((o) => G.normalizeOverlay(o)) && made.every((o) => o.mods.length === (Gen.generatorById(o.generator).energySource ? 1 : 0)));
assert('a generator this version does not have is dropped, not swapped for another', G.normalizeOverlay({ ...made[0], generator: 'plasma-from-the-future' }) === null);
const hostileValues = Gen.normalizeGeneratorValues(Gen.generatorById('typography'), { text: 'x'.repeat(500), font: 'url(evil)', size: 99, glow: 'yes', colorA: 'javascript:1', extra: '<script>', uppercase: 1 });
assert('generator settings are rebuilt value by value', hostileValues.text.length === 80 && hostileValues.font === 'display' && hostileValues.size === 1 && hostileValues.glow === 0.5 && hostileValues.colorA === '#4ae3ff' && !('extra' in hostileValues) && hostileValues.uppercase === true);
const hostile = G.normalizeOverlay({ ...made[0], speed: 900, audio: -3, energy: 'x', limit: 7, tint: { color: 'url(x)', amount: 9, mode: 'evil' }, blend: 'url(x)', mods: [
  { target: 'opacity', source: 'bass', min: -4, max: 9, amount: 3, sensitivity: 99, smoothing: 2, curve: 'eval' }, { target: 'opacity', source: 'mid', min: 0, max: 1 }, { target: 'fragment', source: 'bass' }, { target: 'scale', source: 'network' }, null,
] });
assert('speed, sensitivity, tint, blend and links are clamped or dropped', hostile.speed === 4 && hostile.audio === 0 && hostile.energy === 0.4 && hostile.limit === 1 && hostile.tint.color === '#7928ff' && hostile.tint.amount === 1 && hostile.tint.mode === 'colorize' && hostile.blend === 'screen' && hostile.mods.length === 1 && hostile.mods[0].min === 0 && hostile.mods[0].max === 1 && hostile.mods[0].sensitivity === 4 && hostile.mods[0].curve === 'linear');
assert('normal, additive, screen, multiply and further blend modes are offered', ['normal', 'add', 'screen', 'multiply', 'overlay', 'lighten', 'darken', 'soft-light', 'color-dodge', 'difference'].every((b) => G.OVERLAY_BLENDS.includes(b) && G.OVERLAY_BLEND_CSS[b]));
assert('modulation sources cover sub-bass, bass, mid, treble, amplitude, beat, manual BPM and manual control', ['sub', 'bass', 'mid', 'high', 'level', 'beat', 'bpm', 'manual'].every((s) => G.OVERLAY_SOURCES.includes(s)));
assert('generator overlays are capped in a look', G.normalizeOverlays(Array.from({ length: 24 }, (_, i) => G.newOverlay('generator', `ov-cap-${String(i).padStart(4, '0')}`, { generator: 'grid' }))).length === G.MAX_GENERATOR_OVERLAYS);

// ---------------------------------------------------------------- resolving
const levels = (v, extra = {}) => ({ sub: v, bass: v, mid: v, high: v, level: v, beat: v, detectedBpm: null, spectrum: Array(64).fill(v), waveform: Array(128).fill(v - 0.5), ...extra });
const control = { ...R.DEFAULT_OVERLAY_CONTROL };
const input = (items, over = {}) => ({ items, control, flashSafety: true, audioDepth: 1, levels: null, bpm: 120, beatAnchorMs: 0, manual: 0, fadeSec: 0.25, strobing: false, nowMs: 1_000_000, ...over });
const card = (id, patch = {}) => G.newOverlay('shape', `ov-${id}-0000`, { opacity: 0.8, scale: 100, speed: 1, ...patch });
/** Runs `seconds` of 30 Hz ticks and returns every frame. */
function run(items, seconds, over = () => ({}), memory = R.newOverlayResolveMemory(), ledger = Analysis.newFlashGovernor(), start = 1_000_000) {
  const frames = [];
  for (let i = 0; i < Math.round(seconds * 30); i += 1) {
    const nowMs = start + i * 33;
    frames.push(R.resolveOverlayFrame(input(items, { nowMs, ...over(i, nowMs) }), memory, ledger));
  }
  return frames;
}
const settled = run([card('a')], 1).at(-1).live['ov-a-0000'];
assert('an overlay fades in to its own opacity, then holds it', Math.abs(settled.alpha - 0.8) < 0.001 && run([card('a')], 0.1)[0].live['ov-a-0000'].alpha < 0.2);
assert('the animation clock advances with speed and holds still at speed 0', Math.abs(run([card('s', { speed: 2 })], 1).at(-1).live['ov-s-0000'].phase - 1.9) < 0.15 && run([card('z', { speed: 0 })], 1).at(-1).live['ov-z-0000'].phase === 0);
const linked = card('m', { opacity: 0.1, mods: [G.overlayMod('opacity', 'bass', 0.1, 0.9, { smoothing: 0 }), G.overlayMod('rotation', 'manual', -90, 90, { smoothing: 0 })] });
assert('with no audio input an audio link leaves the manual value alone; the manual fader still works', (() => { const f = run([linked], 1, () => ({ manual: 1 })).at(-1).live['ov-m-0000']; return Math.abs(f.alpha - 0.1) < 0.001 && f.rotation === 90; })());
assert('manual BPM drives a link without any audio input', new Set(run([card('b', { scale: 20, mods: [G.overlayMod('scale', 'bpm', 1, 2, { smoothing: 0 })] })], 1.2).map((f) => f.live['ov-b-0000'].scale.toFixed(1))).size > 3);
assert('audio sensitivity 0 ignores the sound', run([{ ...linked, audio: 0 }], 1, () => ({ levels: levels(1) })).at(-1).live['ov-m-0000'].alpha === run([linked], 1).at(-1).live['ov-m-0000'].alpha);
assert('the intensity limit and the master intensity both hold', Math.abs(run([card('l', { opacity: 1, limit: 0.3 })], 1).at(-1).live['ov-l-0000'].alpha - 0.3) < 0.001 && Math.abs(run([card('i', { opacity: 1 })], 1, () => ({ control: { ...control, intensity: 0.25 } })).at(-1).live['ov-i-0000'].alpha - 0.25) < 0.001);

/** Counts flashes: rises of more than the flash step in what the eye gets (opacity × area weight), summed over a window. */
function maxRisesPerSecond(frames, ids, items) {
  const starts = [];
  const state = new Map(ids.map((id) => [id, { trough: 0, peak: 0, rising: false }]));
  for (const frame of frames) {
    for (const id of ids) {
      const v = (frame.live[id]?.alpha ?? 0) * R.flashWeight(R.coverage(items.find((o) => o.id === id), frame.live[id]?.scale ?? 1));
      const s = state.get(id);
      if (s.rising) { if (v < s.peak - R.FLASH_STEP) { s.rising = false; s.trough = v; } else s.peak = Math.max(s.peak, v); }
      else { s.trough = Math.min(s.trough, v); if (v > s.trough + R.FLASH_STEP + 0.002) { s.rising = true; s.peak = v; starts.push(frame.atMs); } }
    }
  }
  // Rises that begin together are one flash.
  const grouped = starts.sort((a, b) => a - b).filter((t, i, all) => i === 0 || t - all[i - 1] > R.RISE_GROUP_MS);
  return grouped.reduce((most, t) => Math.max(most, grouped.filter((u) => u >= t && u < t + 1000).length), 0);
}
const strobeCard = (id, source = 'bass') => card(id, { opacity: 0, mods: [G.overlayMod('opacity', source, 0, 1, { smoothing: 0, sensitivity: 4 })] });
const hammer = (i) => ({ levels: levels(i % 4 < 2 ? 1 : 0) }); // full swing at 7.5 Hz
const one = [strobeCard('h')];
assert('hammering audio cannot flash one full-frame overlay more than 3 times a second', maxRisesPerSecond(run(one, 6, hammer), ['ov-h-0000'], one) <= 3);
assert('…and with flash safety on its swing stays within the safe amount', Math.max(...run(one, 4, hammer).map((f) => f.live['ov-h-0000'].alpha)) <= R.SAFE_LARGE_SWING + 0.001);
assert('with flash safety off the same links follow the sound fully (the control is real)', Math.max(...run(one, 2, (i) => ({ ...hammer(i), flashSafety: false })).map((f) => f.live['ov-h-0000'].alpha)) > 0.9);
const many = ['a1', 'b1', 'c1', 'd1', 'e1', 'f1'].map((id, i) => strobeCard(id, ['sub', 'bass', 'mid', 'high', 'level', 'beat'][i]));
const staggered = (i) => ({ levels: { ...levels(0), sub: i % 6 === 0 ? 1 : 0, bass: i % 6 === 1 ? 1 : 0, mid: i % 6 === 2 ? 1 : 0, high: i % 6 === 3 ? 1 : 0, level: i % 6 === 4 ? 1 : 0, beat: i % 6 === 5 ? 1 : 0 } });
assert('six overlays taking turns still add up to at most 3 new rises a second', maxRisesPerSecond(run(many, 8, staggered), many.map((o) => o.id), many) <= 3);
const under = [card('bright', { opacity: 1 }), strobeCard('flicker')];
assert('a steady bright overlay cannot hide another one flickering', maxRisesPerSecond(run(under, 6, hammer), ['ov-flicker-0000'], under) <= 3);
const toggled = [card('t', { opacity: 1 })];
const spam = (() => { const memory = R.newOverlayResolveMemory(); const ledger = Analysis.newFlashGovernor(); const frames = []; for (let i = 0; i < 180; i += 1) frames.push(R.resolveOverlayFrame(input(Math.floor(i / 3) % 2 ? toggled : [], { nowMs: 5_000_000 + i * 33, fadeSec: 0.2 }), memory, ledger)); return frames; })();
assert('switching an overlay on and off as fast as keys allow cannot exceed 3 rises a second', maxRisesPerSecond(spam, ['ov-t-0000'], toggled) <= 3);
// As the browser does it: the overlay stays in the look and is hidden and shown at uneven moments, ticks arrive
// unevenly, and each click adds a resolve of its own.
const flicked = card('v', { opacity: 1 });
let clickSeed = 3;
const roll = () => ((clickSeed = (clickSeed * 48271) % 2147483647) / 2147483647);
/** Every separate rise on one overlay, with none merged: for a single overlay each one is a flash. */
function strictRises(frames) {
  const s = { trough: 0, peak: 0, rising: false };
  const starts = [];
  for (const { at, v } of frames) {
    if (s.rising) { if (v < s.peak - R.FLASH_STEP) { s.rising = false; s.trough = v; } else s.peak = Math.max(s.peak, v); }
    else { s.trough = Math.min(s.trough, v); if (v > s.trough + R.FLASH_STEP + 0.002) { s.rising = true; s.peak = v; starts.push(at); } }
  }
  return starts.reduce((most, t) => Math.max(most, starts.filter((u) => u >= t && u < t + 1000).length), 0);
}
let worstToggle = 0;
for (let trial = 0; trial < 300; trial += 1) {
  const memory = R.newOverlayResolveMemory(); const ledger = Analysis.newFlashGovernor(); const frames = [];
  let visible = true; let t = 0; let nextClick = 1500;
  while (t < 12_000) {
    const step = 20 + Math.floor(roll() * 30);
    const click = nextClick <= t + step;
    t = click ? nextClick : t + step;
    if (click) { visible = !visible; nextClick = t + 40 + Math.floor(roll() * 260); }
    const frame = R.resolveOverlayFrame(input([{ ...flicked, visible }], { nowMs: 9_000_000 + t }), memory, ledger);
    frames.push({ at: t, v: frame.live[flicked.id]?.alpha ?? 0 });
  }
  worstToggle = Math.max(worstToggle, strictRises(frames));
}
assert(`hiding and showing a full-frame overlay at 300 random timings never exceeds 3 rises a second (worst seen: ${worstToggle})`, worstToggle <= 3);
// Harsher: ticks from 1 to 60 ms apart (extra resolves on clicks arrive almost together), clicks as close as 1 ms,
// changing fade times, and the opacity slider jumping about. Several overlays at once on one shared allowance.
let harshWorst = 0;
for (let trial = 0; trial < 600; trial += 1) {
  const memory = R.newOverlayResolveMemory(); const ledger = Analysis.newFlashGovernor(); const frames = [];
  let visible = true; let level = 1; let fadeSec = 0.25; let t = 0; let nextChange = 400;
  while (t < 8000) {
    const step = roll() < 0.35 ? 1 + Math.floor(roll() * 9) : 16 + Math.floor(roll() * 44);
    t += step;
    if (t >= nextChange) {
      if (roll() < 0.75) visible = !visible; else level = roll();
      fadeSec = roll() < 0.7 ? 0.25 : 0.2 + roll();
      nextChange = t + 1 + Math.floor(roll() * roll() * 320);
    }
    const frame = R.resolveOverlayFrame(input([{ ...flicked, visible, opacity: level }], { nowMs: 20_000_000 + t, fadeSec }), memory, ledger);
    frames.push({ at: t, v: frame.live[flicked.id]?.alpha ?? 0 });
  }
  harshWorst = Math.max(harshWorst, strictRises(frames));
}
assert(`600 trials of ragged ticks, rapid clicks and slider jumps never exceed 3 rises a second (worst seen: ${harshWorst})`, harshWorst <= 3);
// A signal that wanders at random, for a long time, through every kind of dip and recovery.
let seed = 7;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const noisy = [strobeCard('n')];
let held = 0;
const worstRandom = maxRisesPerSecond(run(noisy, 120, (i) => { if (random() < 0.3) held = random(); return { levels: levels(held) }; }), ['ov-n-0000'], noisy);
assert(`two minutes of random sound never exceed 3 rises a second (worst seen: ${worstRandom})`, worstRandom <= 3);
const growing = [card('g', { opacity: 1, scale: 30, mods: [G.overlayMod('scale', 'bass', 0.25, 2.5, { smoothing: 0, sensitivity: 4 })] })];
assert('pumping the size is limited like pumping brightness', maxRisesPerSecond(run(growing, 6, hammer), ['ov-g-0000'], growing) <= 3);
const ledger = Analysis.newFlashGovernor();
ledger.lastRiseAtMs = 1_000_000 - 100;
assert('an effect-chain flash a moment earlier delays an overlay rise: one shared allowance', R.resolveOverlayFrame(input([card('w', { opacity: 1, fadeSec: 0.2 })]), R.newOverlayResolveMemory(), ledger).live['ov-w-0000'].alpha <= R.FLASH_STEP + 0.001);
assert('while the strobe runs, overlay audio cannot brighten anything', Math.max(...run(one, 2, (i) => ({ ...hammer(i), strobing: true })).map((f) => f.live['ov-h-0000'].alpha)) < 0.001);
assert('the effect chain tells overlays when its strobe is running', Fx.EMPTY_FRAME.strobing === false);

// bypass, fading, limits
const bypassed = (() => { const memory = R.newOverlayResolveMemory(); const ledger2 = Analysis.newFlashGovernor(); run([card('x')], 1, () => ({}), memory, ledger2); return R.resolveOverlayFrame(input([card('x')], { nowMs: 1_001_000, control: { ...control, bypass: true } }), memory, ledger2); })();
assert('overlay bypass is immediate, not a fade', bypassed.live['ov-x-0000'].alpha === 0 && bypassed.leaving.length === 0);
const changing = (() => { const memory = R.newOverlayResolveMemory(); const ledger3 = Analysis.newFlashGovernor(); run([card('out1')], 1, () => ({}), memory, ledger3); return run([card('in01')], 5, () => ({ fadeSec: 4 }), memory, ledger3, 1_001_000); })();
const mid = changing[60];
assert('on a preset change the old overlay leaves as the new one arrives, over the transition', mid.leaving.length === 1 && mid.live['ov-out1-0000'].alpha > 0.2 && mid.live['ov-out1-0000'].alpha < 0.6 && mid.live['ov-in01-0000'].alpha > 0.2 && changing.at(-1).leaving.length === 0);
const gens = Array.from({ length: 5 }, (_, i) => G.newOverlay('generator', `ov-lim-${String(i).padStart(4, '0')}`, { generator: 'grid' }));
assert('resource limits hold back the overlays above the limit, and only those', JSON.stringify(Object.keys(R.heldByLimits(gens, { maxGenerators: 3, maxVideos: 2 }))) === JSON.stringify([gens[3].id, gens[4].id]) && run(gens, 1, () => ({ control: { ...control, maxGenerators: 3 } })).at(-1).live[gens[4].id].alpha === 0);
assert('a hidden overlay does not use up a limit', Object.keys(R.heldByLimits([{ ...gens[0], visible: false }, gens[1]], { maxGenerators: 1, maxVideos: 0 })).length === 0);
const swap = (() => { const memory = R.newOverlayResolveMemory(); const ledger4 = Analysis.newFlashGovernor(); run(gens.slice(0, 3), 1, () => ({ control: { ...control, maxGenerators: 3 } }), memory, ledger4); return run(gens.slice(3), 0.2, () => ({ control: { ...control, maxGenerators: 3 }, fadeSec: 3 }), memory, ledger4, 1_001_000).at(-1); })();
assert('fading generators never take a window over its limit during a change', swap.leaving.length <= 1);
assert('limits and intensity from storage are clamped', JSON.stringify(R.sanitizeOverlayControl({ maxGenerators: 99, maxVideos: -1, intensity: 7, fps: 144, bypass: 'yes' })) === JSON.stringify({ bypass: false, intensity: 1, maxGenerators: 12, maxVideos: 0, fps: 30 }));
const bands = G.newOverlay('generator', 'ov-bands-0001', { generator: 'scan', speed: 4, params: { ...Gen.normalizeGeneratorValues(Gen.generatorById('scan'), {}), count: 6, sweep: 1 } });
assert('animation speed is capped so repeating bands never pass faster than 2.7 a second', (() => { const f = run([bands], 1).at(-1).live[bands.id]; return f.rate * Gen.generatorById('scan').bandHz(bands.params) <= Gen.MAX_BAND_HZ + 1e-9 && f.rate > 0; })());
const jumpy = run([G.newOverlay('generator', 'ov-spec-00001', { generator: 'spectrum' })], 1, (i) => ({ levels: levels(i % 2 ? 1 : 0) }));
assert('with flash safety on, spectrum bars cannot jump the full height between ticks', jumpy.slice(1).every((f, i) => Math.abs(f.spectrum[0] - jumpy[i].spectrum[0]) <= 0.21) && run([G.newOverlay('generator', 'ov-spec-00002', { generator: 'spectrum' })], 0.2).at(-1).spectrum === null);
const live0 = { alpha: 0.7, still: 0.2, scale: 1.1, dx: 3, dy: 0, rotation: 5, phase: 10, rate: 2, energy: 0.5 };
assert('a projector that loses the workstation keeps moving but drops audio brightness', R.holdOverlay(live0, 0, 500).alpha === 0.7 && R.holdOverlay(live0, 0, 500).phase === 11 && R.holdOverlay(live0, 0, 5000).alpha === 0.2 && R.holdOverlay(live0, 0, 5000).phase === 20 && R.holdOverlay(live0, 0, 5000).scale === 1);

// quick overlays
const base = [card('base1'), card('base2')];
const composed = R.composeStack(base, [{ key: 'five', order: 5, items: [card('q-five')] }, { key: 'two', order: 2, items: [card('base1')] }]);
assert('quick overlays sit above the look, lowest key first, with ids of their own', composed.map((o) => o.id).join() === 'ov-base1-0000,ov-base2-0000,ov-qtwo-base1-0000,ov-qfive-q-five-0000' && composed.every((o) => G.normalizeOverlay(o)));
assert('switching one quick overlay off leaves the others’ ids, so their animation carries on', R.composeStack(base, [{ key: 'five', order: 5, items: [card('q-five')] }]).at(-1).id === composed.at(-1).id);
assert('the stack never grows past its limit', R.composeStack(Array.from({ length: 24 }, (_, i) => card(`full${i}`)), [{ key: 'one', order: 1, items: [card('extra')] }]).length === 24);

// ---------------------------------------------------------------- drawing
/** A stand-in canvas that records every call. */
function recorder() {
  const calls = [];
  const gradient = { addColorStop: (...a) => calls.push(['stop', ...a]) };
  const ctx = new Proxy({ globalCompositeOperation: 'source-over', font: '' }, {
    get: (t, k) => (k in t ? t[k] : k === 'createLinearGradient' ? (...a) => { calls.push([k, ...a]); return gradient; } : k === 'measureText' ? (s) => ({ width: s.length * 20 }) : (...a) => { calls.push([k, ...a]); }),
    set: (t, k, v) => { t[k] = v; calls.push(['set', k, typeof v === 'object' ? 'gradient' : v]); return true; },
  });
  return { ctx, calls };
}
const sound = Draw.testSignal(1.25);
const frameFor = (id, over = {}) => ({ w: 960, h: 540, phase: 12.5, energy: 0.5, beat: 0, spectrum: sound.spectrum, waveform: sound.waveform, values: Gen.normalizeGeneratorValues(Gen.generatorById(id), {}), detail: 1, ...over });
const paint = (id, over) => { const r = recorder(); Draw.drawGenerator(id, r.ctx, frameFor(id, over)); return r.calls; };
const marks = (calls) => calls.filter((c) => ['fill', 'stroke', 'fillRect', 'fillText', 'strokeText'].includes(c[0])).length;
for (const id of Gen.GENERATOR_IDS) {
  const first = paint(id);
  const same = JSON.stringify(first) === JSON.stringify(paint(id));
  const later = Gen.generatorById(id).needsAudio ? paint(id, { phase: 15.5, spectrum: Draw.testSignal(3.1).spectrum, waveform: Draw.testSignal(3.1).waveform }) : paint(id, { phase: 15.5 });
  const finite = first.every((c) => c.every((a) => typeof a !== 'number' || Number.isFinite(a)) && c.every((a) => typeof a !== 'string' || !/NaN|undefined|Infinity/.test(a)));
  assert(`${id}: draws, is identical for identical input (so both windows match), and keeps changing over time`, marks(first) > 0 && same && finite && JSON.stringify(first) !== JSON.stringify(later));
}
assert('the audio generators draw nothing at all without an input', ['spectrum', 'radial', 'waveform'].every((id) => marks(paint(id, { spectrum: null, waveform: null })) === 0 && Gen.generatorById(id).needsAudio));
assert('every generator survives the extremes of its settings', Gen.GENERATORS.every((d) => [0, 1].every((end) => {
  const values = Object.fromEntries(d.params.map((p) => [p.id, p.type === 'float' ? (end ? p.max : p.min) : p.type === 'choice' ? p.options[end ? p.options.length - 1 : 0] : p.type === 'bool' ? Boolean(end) : p.type === 'text' ? (end ? 'a|b|c|d' : '') : p.default]));
  const calls = paint(d.id, { values, w: end ? 1280 : 2, h: end ? 720 : 2, energy: end, detail: end ? 1 : 0.35 });
  return calls.every((c) => c.every((a) => typeof a !== 'number' || Number.isFinite(a)));
})));
const alphas = (calls) => calls.filter((c) => c[0] === 'set' && /Style$/.test(c[1]) && typeof c[2] === 'string').map((c) => c[2].match(/,([\d.]+)\)$/)?.[1]).join();
assert('energy and beat never change brightness: only shape and movement', ['particles', 'rings', 'grid', 'trails', 'scan', 'waveform'].every((id) => alphas(paint(id, { energy: 0, beat: 0 })) === alphas(paint(id, { energy: 1, beat: 1 }))));
assert('trails never revisit the same path within an hour', (() => { const seen = new Set(); for (let t = 0; t < 3600; t += 1) seen.add(Draw.trailPoint(0, t, 0).map((v) => v.toFixed(5)).join()); return seen.size === 3600; })());
assert('the lower performance level draws less', marks(paint('particles', { detail: 0.35 })) < marks(paint('particles')) * 0.5);

// ---------------------------------------------------------------- the asset library
const variation = (n, patch = {}) => ({ id: `av-var-${n}000`, label: `V${n}`, fileName: `logo${n}.png`, mime: 'image/png', kind: 'image', bytes: 10, width: 4, height: 4, durationSec: 0, frames: 1, fingerprint: String(n).repeat(64).slice(0, 64), source: { kind: 'copy', blobId: `blob-aaaa-${n}000` }, addedAt: '', ...patch });
const asset = A.normalizeAsset({ id: 'gfx-asset-0001', name: 'Logo', category: 'Branding', variations: [variation(1), variation(2)], activeId: 'av-var-2000', order: 1 });
assert('an asset keeps its variations and which one is chosen', asset.variations.length === 2 && A.variationFor(asset).id === 'av-var-2000' && A.variationFor(asset, 'av-var-1000').id === 'av-var-1000' && A.variationFor(asset, 'av-gone-0000') === null);
assert('unsafe sources are refused: paths that climb out, full paths, other buckets, odd types', [{ kind: 'folder', path: '../secrets.png' }, { kind: 'folder', path: '/etc/passwd' }, { kind: 'cloud', path: 'other/thing.png' }, { kind: 'url', path: 'https://x' }].every((source) => A.normalizeVariation(variation(3, { source })) === null) && A.normalizeVariation(variation(3, { mime: 'text/html' })) === null);
assert('a file name cannot carry a folder', !/[\\/]/.test(A.normalizeVariation(variation(4, { fileName: '../../a/b.png' })).fileName));
let n = 0;
const copy = A.duplicateAsset(asset, 'gfx-asset-0002', () => `av-copy-${(n += 1)}000`, 'Logo 2', 2, '');
assert('a duplicate has its own ids and shares the stored bytes', copy.id !== asset.id && copy.variations[1].id === copy.activeId && copy.variations.every((v, i) => v.id !== asset.variations[i].id) && A.blobsInUse([asset, copy]).size === 2);
const uses = [card('u1', {}), G.newOverlay('image', 'ov-uses-0001', { assetId: asset.id, variationId: 'av-var-1000' })];
assert('removing an asset removes its overlays; removing a variation falls back to the chosen one', A.withoutAsset(uses, asset.id).length === 1 && A.withoutAssetVariation(uses, asset.id, 'av-var-1000')[1].variationId === undefined);
assert('names stay unique', A.uniqueName('Logo', ['logo', 'Logo 2']) === 'Logo 3');
const configs = [1, 2].map((i) => A.normalizeConfig({ id: `oc-conf-${i}000`, name: `C${i}`, items: [card(`c${i}`)], quickSlot: i }));
assert('a quick key belongs to one configuration at a time', (() => { const changed = A.withQuickSlot(configs, 'oc-conf-1000', 2); return changed.length === 2 && changed.find((c) => c.id === 'oc-conf-1000').quickSlot === 2 && changed.find((c) => c.id === 'oc-conf-2000').quickSlot === null; })());
assert('configurations are validated, including quick keys', A.normalizeConfig({ id: 'x', name: 'y' }) === null && A.normalizeConfig({ id: 'oc-conf-9000', quickSlot: 12, items: [{ kind: 'nope' }] }).quickSlot === null);

// bundle file
const artwork = new Blob(['PNGDATA-ONE']);
const withBytes = { ...asset, variations: [{ ...asset.variations[0], embedded: { offset: 0, length: artwork.size } }, asset.variations[1]] };
const config = A.normalizeConfig({ id: 'oc-bund-0001', name: 'Show', items: [G.newOverlay('image', 'ov-bund-0001', { assetId: asset.id, variationId: 'av-var-1000' })], quickSlot: 1 });
const file = A.encodeBundle({ kind: 'signal-control.overlays', schema: 1, exportedAt: 'now', configs: [config], assets: [withBytes], assignments: { '001': config.items, 'bad': config.items } }, [artwork]);
const read = await A.readBundle(file);
assert('a bundle reads back with its configurations, assets, assignments and artwork bytes', read.ok && read.bundle.manifest.configs.length === 1 && read.bundle.manifest.assets[0].variations[0].embedded.length === artwork.size && Object.keys(read.bundle.manifest.assignments).join() === '001' && (await file.slice(read.bundle.dataStart).text()) === 'PNGDATA-ONE');
const cut = await A.readBundle(file.slice(0, file.size - 4));
assert('a cut-short bundle says what is missing instead of reading past the end', cut.ok && cut.bundle.skipped.some((s) => /cut short/.test(s)) && !cut.bundle.manifest.assets[0].variations[0].embedded);
assert('other files are refused', !(await A.readBundle(new Blob(['{"kind":"signal-control.overlays"}']))).ok && !(await A.readBundle(new Blob([`${A.BUNDLE_MAGIC}9999999999\n{}`]))).ok && !(await A.readBundle(new Blob([`${A.BUNDLE_MAGIC}0000000002\n{}`]))).ok);
const fresh = A.planImport(read.bundle.manifest, [], [], (p) => `${p}-new-0000`);
assert('importing into an empty library keeps the ids', fresh.assets[0].id === asset.id && fresh.configs[0].id === config.id && fresh.configs[0].quickSlot === 1);
const again = A.planImport(read.bundle.manifest, [asset], [config], (p) => `${p}-new-0000`);
assert('importing what is already here adds nothing', again.assets.length === 0 && again.configs.length === 0 && again.reusedAssets === 1 && again.reusedConfigs === 1);
let m = 0;
const different = A.planImport(read.bundle.manifest, [{ ...asset, variations: [variation(7)], activeId: 'av-var-7000' }], [{ ...config, name: 'Mine', items: [] }], (p) => `${p}-new-${(m += 1)}000`);
assert('a clash never overwrites: it arrives as a copy, its overlays point at the copy, and a taken quick key stays', different.assets[0].id !== asset.id && different.configs[0].id !== config.id && different.configs[0].items[0].assetId === different.assets[0].id && different.configs[0].items[0].variationId === different.assets[0].variations[0].id && different.assignments['001'][0].assetId === different.assets[0].id && different.configs[0].quickSlot === null);

// ---------------------------------------------------------------- the SVG policy (parsed-document check)
const el = (name, attrs = {}, children = [], text = '', ns = Svg.SVG_NS) => ({ name, ns, attrs: Object.entries(attrs).map(([k, v]) => ({ name: k, value: v })), text, children });
const svg = (...children) => el('svg', { viewBox: '0 0 10 10' }, children);
const refused = (tree) => Svg.svgTreeProblem(tree) !== null;
assert('ordinary vector art passes, including gradients, local reuse and an editor’s own notes', Svg.svgTreeProblem(svg(el('defs', {}, [el('linearGradient', { id: 'g' }, [el('stop')]), el('path', { id: 'p', d: 'M0 0' })]), el('rect', { fill: 'url(#g)' }), el('use', { href: '#p' }), el('namedview', {}, [], '', 'http://sodipodi.sourceforge.net/DTD/sodipodi-0.0.dtd'), el('style', {}, [], '.a{fill:url(#g)}'))) === null);
assert('scripts and foreign content are refused however they were spelled (the parser names them)', refused(svg(el('script'))) && refused(svg(el('foreignObject'))) && refused(svg(el('div', {}, [], '', 'http://www.w3.org/1999/xhtml'))) && refused(el('html')));
assert('event handlers, script links and outside links are refused', refused(svg(el('rect', { onload: 'x()' }))) && refused(svg(el('image', { href: 'https://example.com/a.png' }))) && refused(svg(el('use', { href: 'other.svg#a' }))) && refused(svg(el('rect', { x: ' java\nscript:alert(1)' }))) && refused(svg(el('set', { attributeName: 'xlink:href', to: '#a' }))));
assert('styles that load or hide things are refused, escapes and comments included', refused(svg(el('style', {}, [], 'rect{fill:u\\72l(https://x/a.png)}'))) && refused(svg(el('style', {}, [], '@im/**/port "x.css";'))) && refused(svg(el('rect', { style: 'fill:url(https://x/a)' }))) && refused(svg(el('rect', { fill: 'url(//x/a.svg#g)' }))) && refused(svg(el('style', {}, [], 'a{background:image-set("x.png" 1x)}'))));
const nest = (id, ref) => el('g', { id }, Array.from({ length: 40 }, () => el('use', { href: `#${ref}` })));
assert('a file that copies itself into millions of shapes is refused', /copies itself/.test(Svg.svgTreeProblem(svg(el('defs', {}, [el('g', { id: 'a' }, [el('rect'), el('rect')]), nest('b', 'a'), nest('c', 'b'), nest('d', 'c')]), el('use', { href: '#d' })))));
assert('a reference loop is refused', /loop/.test(Svg.svgTreeProblem(svg(el('g', { id: 'a' }, [el('use', { href: '#a' })])))));
assert('an enormous blur is refused', refused(svg(el('filter', {}, [el('feGaussianBlur', { stdDeviation: '5000' })]))));

report('signalControlOverlays');
