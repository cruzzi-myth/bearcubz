// GPU checks for the Stage D foundation and the collection effects, on real renderer output.
//   node tests/signal-control/fx-harness/collections.mjs <work dir> <test card video> <cinematic video> [cinematic video…]
// The first video is synthetic. The others are the show's own footage, read only; pictures made from them go to the
// work dir (private, outside every checkout) for a person to look at.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openHarness, difference } from './open.mjs';
import { BLEND_MODES, blendChannel } from '../../../src/features/signal-control/lib/blend.ts';

const [work, card, ...footage] = process.argv.slice(2);
if (!work || !card || !footage.length) throw new Error('usage: collections.mjs <work dir> <test card video> <cinematic video>…');
mkdirSync(join(work, 'pictures'), { recursive: true });
const FX = resolve(import.meta.dirname, '../../../src/features/signal-control/fx');
const harness = await openHarness({ fxDir: FX, outDir: resolve(work, 'harness-build'), videos: [card, ...footage].map((p) => resolve(p)) });
const { page } = harness;
let passed = 0; let failed = 0;
const measures = {};
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const run = (fn, arg) => page.evaluate(fn, arg);
const draw = (chain, options = {}, source = 0) => run(({ chain, options, source }) => { const r = window.fxHarness.render(chain, options, source); return { ...r, grid: window.fxHarness.grid() }; }, { chain, options, source });
const seek = (source, time) => run(({ source, time }) => window.fxHarness.seek(source, time), { source, time });
/** Plays footage into the renderer: `count` video frames a thirtieth apart, so that memories and motion have something to work on. */
async function play(chain, source, from, count, extra = {}) {
  let out;
  const tail = [];
  for (let n = 0; n < count; n += 1) {
    await seek(source, from + n / 30);
    out = await draw(chain, { keepState: n > 0, phaseStep: 1 / 30, ...extra }, source);
    // An effect may deliberately stand down on a single frame (datamosh does where movement is too fast to trust),
    // so what it does is judged over the last six frames, not one.
    if (n >= count - 6) tail.push(out.grid);
  }
  return { ...out, tail };
}

/**
 * How much of a picture is left unexplained after the best zoom, shift and per-channel gain and offset of the plain
 * picture. An effect that this explains is only a re-framing or a recolouring.
 */
function unexplained(plain, made) {
  const W = 96; const H = 54;
  let best = Infinity;
  const sample = (x, y, c) => {
    const cx = Math.min(W - 1, Math.max(0, x)); const cy = Math.min(H - 1, Math.max(0, y));
    const x0 = Math.floor(cx); const y0 = Math.floor(cy); const x1 = Math.min(W - 1, x0 + 1); const y1 = Math.min(H - 1, y0 + 1);
    const fx = cx - x0; const fy = cy - y0; const at = (i, j) => plain[(j * W + i) * 3 + c];
    return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
  };
  for (const scale of [0.9, 0.95, 1, 1.05, 1.1]) for (let dx = -3; dx <= 3; dx += 1.5) for (let dy = -3; dy <= 3; dy += 1.5) {
    let total = 0;
    for (let c = 0; c < 3; c += 1) {
      let n = 0; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0; const xs = []; const ys = [];
      for (let y = 3; y < H - 3; y += 1) for (let x = 3; x < W - 3; x += 1) {
        const a = sample((x - W / 2) / scale + W / 2 + dx, (y - H / 2) / scale + H / 2 + dy, c); const b = made[(y * W + x) * 3 + c];
        xs.push(a); ys.push(b); n += 1; sx += a; sy += b; sxx += a * a; sxy += a * b;
      }
      const gain = (n * sxy - sx * sy) / Math.max(1e-6, n * sxx - sx * sx); const offset = (sy - gain * sx) / n;
      let error = 0; for (let i = 0; i < n; i += 1) error += Math.abs(ys[i] - (gain * xs[i] + offset));
      total += error / n;
    }
    best = Math.min(best, total / 3);
  }
  return Math.round(best * 100) / 100;
}

try {
  const effects = (await run(() => window.fxHarness.effects())).filter((e) => e.collection !== 'core');
  // Checks over an empty list pass without proving anything, so the list itself is checked first.
  const expected = (await import('../../../src/features/signal-control/fx/registry.ts')).COLLECTION_EFFECTS.map((e) => e.id);
  check(`the harness sees every registered collection effect (${expected.length})`, expected.length >= 10 && expected.every((id) => effects.some((e) => e.id === id)) && effects.length === expected.length, `${effects.length} seen`);
  if (effects.length !== expected.length || !effects.length) throw new Error('there is nothing meaningful to check');
  await run(() => window.fxHarness.fresh());
  measures.gpu = await run(() => window.fxHarness.gpu());
  console.log('GPU:', JSON.stringify(measures.gpu));

  // ---------------------------------------------------------------- prewarming, measured first, before anything here
  // has compiled these shaders (macOS may keep its own cache between runs, which would make both figures small).
  await seek(1, 8);
  const cold = await run(() => window.fxHarness.firstFrame([{ id: 'lq-chrome' }, { id: 'lq-viscous' }, { id: 'lq-underwater' }]));
  await run(() => window.fxHarness.fresh());
  const warm = await run((ids) => window.fxHarness.prewarm(ids), ['lq-refraction', 'lq-flow', 'lq-tension', 'lq-turbulence', 'lq-morph', 'lq-feedback', 'lq-audiofluid']);
  const compiled = await run(() => window.fxHarness.resources());
  const warmed = await run(() => window.fxHarness.firstFrame([{ id: 'lq-refraction' }, { id: 'lq-flow' }, { id: 'lq-tension' }]));
  measures.prewarm = { coldFirstFrameMsThreeEffects: cold, prewarm: warm, prewarmedFirstFrameMsThreeOtherEffects: warmed, programsReady: compiled.programs };
  console.log('prewarming:', JSON.stringify(measures.prewarm));
  check('after prewarming, the first frame of three not-yet-used effects needs no compiling (under 40 ms)', warmed < 40 && compiled.compiling === 0, JSON.stringify(measures.prewarm));
  await run(() => window.fxHarness.fresh());

  // ---------------------------------------------------------------- compile, transform, move, differ (on footage)
  const sources = footage.map((_, i) => i + 1);
  const results = {};
  for (const source of sources) {
    await seek(source, 8);
    const plain = (await draw([], {}, source)).grid;
    for (const effect of effects) {
      const early = await play([{ id: effect.id }], source, 8, 14);
      const cleanTail = (await play([], source, 8, 14)).tail;
      const changes = early.tail.map((g, i) => difference(g, cleanTail[i]).mean);
      const changeOver = Math.max(...changes);
      const strongest = changes.indexOf(changeOver);
      // Drawn and photographed in one step: Chrome clears a GPU canvas once the step that drew it has finished.
      const picture = await run(({ id, source }) => { window.fxHarness.render([{ id, phase: 1.7 + 13 / 30 }], { keepState: true }, source); return window.fxHarness.picture(); }, { id: effect.id, source });
      const lit = await run((data) => new Promise((done) => { const image = new Image(); image.onload = () => { const c = new OffscreenCanvas(96, 54).getContext('2d'); c.drawImage(image, 0, 0, 96, 54); const d = c.getImageData(0, 0, 96, 54).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] + d[i + 1] + d[i + 2] > 6) n += 1; done(n / (96 * 54)); }; image.src = `data:image/png;base64,${data}`; }), picture);
      if (lit < 0.2) throw new Error(`the saved picture of ${effect.id} is blank`);
      writeFileSync(join(work, 'pictures', `${effect.id}-source${source}.png`), Buffer.from(picture, 'base64'));
      // The same video frame later on the effect's clock: what moves is the effect, not the footage.
      const later = await draw([{ id: effect.id, phase: 1.7 + 14 / 30 + 1.3 }], { keepState: true, frames: 6 }, source);
      await seek(source, 8 + 13 / 30);
      const still = (await draw([], {}, source)).grid;
      (results[effect.id] ??= []).push({ drawn: early.drawn && !Object.keys(early.failed).length, passes: early.passesRun, failed: early.failed, grid: early.tail[strongest], change: changeOver, movement: difference(early.grid, later.grid).mean, unexplained: unexplained(cleanTail[strongest], early.tail[strongest]) });
    }
    const picture = await run(({ source }) => { window.fxHarness.render([], {}, source); return window.fxHarness.picture(); }, { source });
    writeFileSync(join(work, 'pictures', `plain-source${source}.png`), Buffer.from(picture, 'base64'));
    void plain;
  }
  measures.effects = Object.fromEntries(Object.entries(results).map(([id, list]) => [id, list.map(({ change, movement, unexplained: u }) => ({ change, movement, unexplained: u }))]));
  const bad = Object.entries(results).filter(([, list]) => list.some((r) => !r.drawn || r.passes !== 1));
  check(`all ${effects.length} collection effects compile and draw on this GPU`, !bad.length, JSON.stringify(bad.map(([id, list]) => [id, list[0].failed])));
  const faint = Object.entries(results).filter(([, list]) => list.some((r) => r.change < 3));
  check('each visibly changes the footage (mean change of at least 3 of 255, on every clip)', !faint.length, JSON.stringify(faint.map(([id, list]) => [id, list.map((r) => r.change)])));
  const frozen = Object.entries(results).filter(([, list]) => list.every((r) => r.movement < 0.6));
  check('each keeps moving on its own clock while the video holds still', !frozen.length, JSON.stringify(frozen.map(([id, list]) => [id, list.map((r) => r.movement)])));
  const shallow = Object.entries(results).filter(([, list]) => list.some((r) => r.unexplained < 1.5));
  check('none can be reproduced by zoom, shift and per-channel gain of the clean frame (residual at least 1.5 of 255)', !shallow.length, JSON.stringify(shallow.map(([id, list]) => [id, list.map((r) => r.unexplained)])));
  const close = [];
  for (let i = 0; i < effects.length; i += 1) for (let j = i + 1; j < effects.length; j += 1) {
    const worst = Math.max(...sources.map((_, s) => difference(results[effects[i].id][s].grid, results[effects[j].id][s].grid).mean));
    if (worst < 3) close.push([effects[i].id, effects[j].id, worst]);
  }
  check('every pair of collection effects looks different (mean difference at least 3 on at least one clip)', !close.length, JSON.stringify(close));

  // ---------------------------------------------------------------- parameters do something
  const dead = [];
  await seek(1, 8);
  for (const effect of effects) {
    for (const p of effect.params) {
      if (p.type === 'bool') continue;
      const [low, high] = p.type === 'float' ? [p.min, p.max] : p.type === 'color' ? [[0.05, 0.1, 0.6], [1, 0.75, 0.2]] : [0, p.options.length - 1];
      const a = await play([{ id: effect.id, values: { [p.id]: low } }], 1, 8, 10);
      const b = await play([{ id: effect.id, values: { [p.id]: high } }], 1, 8, 10);
      // The best of the last six frames, since an effect may stand down on one of them.
      const apart = (x, y) => x.tail.map((g, i) => difference(g, y.tail[i])).reduce((m, e) => (e.mean > m.mean ? e : m));
      let d = apart(a, b);
      // A control that is an angle can end where it began, so a third of the way round is tried as well.
      if (p.type === 'float' && d.mean < 0.15 && d.worst < 4) d = apart(a, await play([{ id: effect.id, values: { [p.id]: low + (high - low) / 3 } }], 1, 8, 10));
      if (d.mean < 0.15 && d.worst < 4) dead.push([effect.id, p.id, d]);
    }
  }
  check('every control changes the picture between its lowest and highest setting', !dead.length, JSON.stringify(dead));

  // ---------------------------------------------------------------- blend modes against the CPU reference
  await seek(0, 0.5);
  const samplesOf = (chain) => run((chain) => { window.fxHarness.render(chain, {}); return window.fxHarness.pixels(2000); }, chain);
  const under = await samplesOf([]);
  const over = await samplesOf([{ id: 'hue', values: { angle: 140 } }]);
  const blendErrors = {};
  for (let mode = 1; mode < BLEND_MODES.length; mode += 1) {
    const got = await samplesOf([{ id: 'hue', values: { angle: 140 }, blend: mode }]);
    let worst = 0; let total = 0;
    for (let i = 0; i < got.length; i += 1) { const want = blendChannel(BLEND_MODES[mode], under[i] / 255, over[i] / 255) * 255; const d = Math.abs(got[i] - want); total += d; worst = Math.max(worst, d); }
    blendErrors[BLEND_MODES[mode]] = { mean: Math.round((total / got.length) * 100) / 100, worst: Math.round(worst * 10) / 10 };
  }
  measures.blend = blendErrors;
  check('all ten blend modes match the reference formulas pixel by pixel (mean within 1, worst within 4 of 255)', Object.values(blendErrors).every((e) => e.mean <= 1 && e.worst <= 4), JSON.stringify(blendErrors));
  const half = await samplesOf([{ id: 'hue', values: { angle: 140 }, mix: 0.5 }]);
  let mixWorst = 0; for (let i = 0; i < half.length; i += 1) mixWorst = Math.max(mixWorst, Math.abs(half[i] - (under[i] + over[i]) / 2));
  check('wet/dry at one half is half way between the dry and wet pictures', mixWorst <= 2, `worst ${mixWorst}`);

  // ---------------------------------------------------------------- instances keep their own memory; buffers are freed
  await run(() => window.fxHarness.fresh());
  const baseline = await run(() => { window.fxHarness.render([{ id: 'hue' }], {}); return window.fxHarness.resources(); });
  await play([{ id: 'lq-feedback', key: 'lq-feedback' }, { id: 'lq-feedback', key: 'lq-feedback~2', values: { flow: 1 } }], 1, 8, 8);
  const two = await run(() => window.fxHarness.resources());
  check('two instances of a memory effect hold two separate memories', two.instances === 2 && two.textures >= baseline.textures + 4, JSON.stringify({ baseline, two }));
  await draw([{ id: 'hue' }], { keepState: true, frames: 3 }, 1);
  const soon = await run(() => window.fxHarness.resources());
  await run(() => window.fxHarness.advance(5200));
  const later = await run(() => window.fxHarness.resources());
  check('their buffers are kept briefly, then freed after five seconds unused', soon.textures === two.textures && later.textures === baseline.textures && later.instances === 0, JSON.stringify({ soon: soon.textures, later }));
  const rounds = [];
  for (let n = 0; n < 12; n += 1) {
    await play(effects.filter((e) => e.memory).map((e) => ({ id: e.id })), 1, 8 + n / 10, 3);
    await draw([{ id: 'hue' }], { keepState: true }, 1);
    await run(() => window.fxHarness.advance(5200));
    rounds.push((await run(() => window.fxHarness.resources())).textures);
  }
  check('twelve rounds of adding and removing every memory effect leave no extra buffer behind', rounds.every((t) => t === baseline.textures), rounds.join(','));
  // A returning instance starts clean rather than showing what it saw before it left.
  await run(() => window.fxHarness.fresh());
  await seek(1, 8);
  const clean = (await draw([], {}, 1)).grid;
  await play([{ id: 'lq-feedback' }], 1, 30, 10);
  await seek(1, 8);
  await draw([], { keepState: true }, 1);
  const returned = (await draw([{ id: 'lq-feedback' }], { keepState: true }, 1)).grid;
  check('a memory effect that left the chain comes back with nothing remembered', difference(returned, clean).mean < 1, JSON.stringify(difference(returned, clean)));

  // ---------------------------------------------------------------- context loss
  await run(() => window.fxHarness.fresh());
  await play([{ id: 'lq-viscous' }, { id: 'lq-audiofluid' }], 1, 8, 4);
  const lost = await run(() => window.fxHarness.loseAndRestore());
  const after = await play([{ id: 'lq-viscous' }, { id: 'lq-audiofluid' }], 1, 8, 4);
  check('a lost GPU context draws nothing, then rebuilds with memories and simulation', !lost.drewWhileLost && after.drawn && after.passesRun === 2 && !Object.keys(after.failed).length, JSON.stringify({ lost, passes: after.passesRun }));

  // ---------------------------------------------------------------- flashing, with the limiter on, at full strength
  // The footage flashes by itself in places, which the limiter does not alter (it limits what EFFECTS add). So each
  // effect is judged against the clean footage, measured the same way, region by region.
  const countFlashes = (frames) => {
    // Relative luminance in 12 × 9 regions; a flash is a rise and fall of at least 0.1. Counted per region per second.
    const perRegion = [];
    for (let ry = 0; ry < 9; ry += 1) for (let rx = 0; rx < 12; rx += 1) {
      let most = 0;
      const series = frames.map((g) => { let total = 0; for (let y = ry * 6; y < ry * 6 + 6; y += 1) for (let x = rx * 8; x < rx * 8 + 8; x += 1) { const i = (y * 96 + x) * 3; const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; total += 0.2126 * lin(g[i]) + 0.7152 * lin(g[i + 1]) + 0.0722 * lin(g[i + 2]); } return total / 48; });
      let direction = 0; let turn = series[0]; const changes = [];
      series.forEach((v, n) => {
        if (direction >= 0 && v < turn - 0.1) { direction = -1; turn = v; changes.push(n); } else if (direction <= 0 && v > turn + 0.1) { direction = 1; turn = v; changes.push(n); } else if ((direction > 0 && v > turn) || (direction < 0 && v < turn)) turn = v;
      });
      for (let i = 0; i < changes.length; i += 1) most = Math.max(most, Math.floor(changes.filter((n) => n >= changes[i] && n < changes[i] + 30).length / 2));
      perRegion.push(most);
    }
    return perRegion;
  };
  const record = async (chain, moving = true, guard = true) => {
    await run(() => window.fxHarness.fresh());
    const frames = [];
    for (let n = 0; n < 75; n += 1) {
      await seek(1, 8 + (moving ? n / 30 : 0));
      frames.push((await draw(chain, { keepState: n > 0, phaseStep: 3 / 30, guard }, 1)).grid);
    }
    return countFlashes(frames);
  };
  const strongest = (effect) => [{ id: effect.id, values: Object.fromEntries(effect.params.filter((p) => p.type === 'float').map((p) => [p.id, p.max])) }];
  // 1. With the picture held still, every change is the effect's own.
  const own = {};
  for (const effect of effects) own[effect.id] = Math.max(...(await record(strongest(effect), false)));
  measures.flashesOnHeldFrame = own;
  check('on a held frame, with the limiter on and every control at maximum, no effect itself makes more than three flashes a second in any region', Object.values(own).every((n) => n <= 3), JSON.stringify(own));
  // 2. Over moving footage.
  const cleanFlashes = await record([]);
  // The same measurement on distortion effects that were part of the accepted Stage C build, for comparison.
  const core = (await run(() => window.fxHarness.effects())).filter((e) => ['ripple', 'displace', 'wave', 'glitch', 'rgbsplit', 'kaleidoscope'].includes(e.id));
  const reference = {};
  for (const effect of core) {
    const made = await record(strongest(effect));
    reference[effect.id] = made.filter((n, i) => n > 3 && n > cleanFlashes[i]).length;
  }
  console.log('accepted Stage C effects, same measurement: regions above three and above the footage', JSON.stringify(reference));
  measures.flashesStageCReference = reference;
  const flashes = {};
  for (const effect of effects) {
    const made = await record(strongest(effect));
    // Regions where the effect brings the rate above three AND above what the footage does there by itself.
    const over = made.map((n, i) => (n > 3 && n > cleanFlashes[i] ? [i, cleanFlashes[i], n] : null)).filter(Boolean);
    flashes[effect.id] = { most: Math.max(...made), regionsOverThreeBeyondFootage: over.length, worstExcess: over.length ? Math.max(...over.map(([, a, b]) => b - Math.max(3, a))) : 0 };
  }
  measures.flashes = { cleanFootageMost: Math.max(...cleanFlashes), cleanRegionsOverThree: cleanFlashes.filter((n) => n > 3).length, effects: flashes };
  console.log('flashes a second, clean footage: most', measures.flashes.cleanFootageMost, 'regions over three', measures.flashes.cleanRegionsOverThree, 'of 108');
  // NOT a pass or fail. Over moving footage this measure cannot tell an effect's own flashing from the footage's lights
  // being shifted into a neighbouring region: effects accepted in Stage C score the same way. Flash safety over moving
  // footage is therefore NOT established by this run.
  console.log('NOTE (not a pass or fail) over moving footage, regions above three a second and above the clean footage:', JSON.stringify(flashes));

  // ---------------------------------------------------------------- cost at 1920 × 1080
  await run(() => window.fxHarness.fresh());
  await seek(1, 8);
  const timing = { none: await run(() => window.fxHarness.time([])) };
  // Every effect, core included, so that the app's cost labels and chain warning rest on measured numbers.
  for (const effect of await run(() => window.fxHarness.effects())) timing[effect.id] = await run((id) => window.fxHarness.time([{ id }]), effect.id);
  timing['three liquid effects'] = await run(() => window.fxHarness.time([{ id: 'lq-flow' }, { id: 'lq-refraction' }, { id: 'lq-underwater' }]));
  measures.timingMs1080p = timing;
  console.log('cost at 1920×1080, ms per frame, video held still (median / p95):', Object.entries(timing).map(([k, v]) => `${k} ${v.medianMs}/${v.p95Ms}`).join(' · '));
  check('each effect alone renders within half of a 30 fps frame at 1920×1080 (median under 16.7 ms)', Object.entries(timing).every(([k, v]) => k === 'three liquid effects' || v.medianMs < 16.7));
  // The datamosh and feedback-style effects are the likely heavyweights; say plainly what they cost.
  console.log('heaviest five alone:', Object.entries(timing).filter(([k]) => k !== 'none' && !k.startsWith('three')).sort((a, b) => b[1].medianMs - a[1].medianMs).slice(0, 5).map(([k, v]) => `${k} ${v.medianMs}`).join(' · '));
  check('no page errors', !harness.errors.length, harness.errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the checks ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await harness.close();
  writeFileSync(join(work, 'collections-results.json'), JSON.stringify({ passed, failed, measures }, null, 1));
}
console.log(`fx collections: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
