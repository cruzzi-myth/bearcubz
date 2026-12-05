// Real Chrome, real converter: synthetic edge cases and a read-only sample of real GIFs. Each result is played back and
// compared frame by frame with what the GIF itself decodes to, over a known background colour.
//   node tests/signal-control/gif-convert.mjs <work dir> [<folder of real GIFs, read only> <inventory.json>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';
import { makeGif, movingSquare } from './gif-make.mjs';

const [work, realFolder, inventoryPath] = process.argv.slice(2);
if (!work) throw new Error('usage: gif-convert.mjs <work dir> [<real gif folder> <inventory.json>]');
mkdirSync(join(work, 'synthetic'), { recursive: true });
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
let passed = 0; let failed = 0;
const rows = [];
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };

/** Converts one file and compares it with its source. `limits` are the fidelity limits for this kind of picture. */
async function run(label, path, expect = {}) {
  const bytes = await give(label, path);
  let converted = await page.evaluate((n) => window.gifHarness.convert(n), label);
  if (converted.error) { rows.push({ label, bytes, error: converted.error }); check(`${label}: converts`, expect.error === converted.error.code, JSON.stringify(converted.error)); return converted; }
  // What the app does before it accepts a conversion: play it and seek in it; if that fails, make it again with every
  // frame as a key frame, which always plays.
  let fallback = false;
  let played = await page.evaluate((n) => window.gifHarness.playTest(n), label);
  if (!played.ok) {
    fallback = true;
    converted = await page.evaluate((n) => window.gifHarness.convert(n, { tuning: { keyInterval: 1 } }), label);
    played = await page.evaluate((n) => window.gifHarness.playTest(n), label);
  }
  if (!played.ok) { check(`${label}: plays and seeks, even with every frame a key frame`, false, played.log.join(' | ')); rows.push({ label, error: 'unplayable', log: played.log }); return converted; }
  // The way the show plays it: looping, for a few seconds.
  const loop = await page.evaluate((n) => window.gifHarness.loopTest(n, 4), label);
  check(`${label}: loops for 4 s without a decoder error`, loop.ok && loop.dropped === 0, JSON.stringify(loop));
  const fidelity = await page.evaluate((n) => window.gifHarness.fidelity(n), label);
  const worstMean = Math.max(...fidelity.rows.map((r) => r.mean));
  const row = { label, sourceBytes: bytes, ...converted, fidelity, worstMean, fallback };
  if (fallback) console.log(`  (needed the all-key-frame fallback: ${Math.round(converted.outputBytes / 1024)} KB)`);
  rows.push(row);
  const ok = expect.error === undefined;
  check(`${label}: converts and plays`, ok, `${converted.codedWidth}×${converted.codedHeight}, ${converted.frames} frames, ${converted.durationSec}s, alpha ${converted.hasAlpha}, ${converted.wallMs} ms, ${Math.round(converted.outputBytes / 1024)} KB from ${Math.round(bytes / 1024)} KB`);
  const worstSoft = Math.max(...fidelity.rows.map((r) => r.soft));
  // Raw difference (every pixel) for flat synthetic pictures; the softened difference for real, dithered ones, where fine
  // colour noise is not something 4:2:0 video can hold.
  const judged = expect.soft !== undefined ? worstSoft : worstMean;
  const limit = expect.soft ?? expect.mean ?? 2.5;
  check(`${label}: every sampled frame matches the GIF (${expect.soft !== undefined ? 'softened' : 'raw'} mean difference ≤ ${limit} of 255)`, judged <= limit, JSON.stringify(fidelity.rows.map((r) => `${r.frame}@${r.at}ms: raw ${r.mean} / soft ${r.soft} / worst ${r.worst}`)));
  check(`${label}: the video is a whole number of passes of the animation, at least 2 s`, converted.durationSec >= 2 - 1e-6 && Math.abs(converted.durationSec / converted.loopSec - converted.repeats) < 1e-6 && Math.abs(fidelity.durationSec - converted.durationSec) < 0.05, `${converted.durationSec}s = ${converted.repeats} × ${converted.loopSec}s; player says ${fidelity.durationSec}s`);
  if (expect.alpha !== undefined) check(`${label}: transparency ${expect.alpha ? 'kept' : 'absent'}`, converted.hasAlpha === expect.alpha, `source ${converted.sourceHadAlpha}, video ${converted.hasAlpha}`);
  if (expect.even !== undefined) check(`${label}: odd size padded to even without cropping (${converted.width}×${converted.height} → ${converted.codedWidth}×${converted.codedHeight})`, converted.codedWidth === converted.width + (converted.width & 1) && converted.codedHeight === converted.height + (converted.height & 1));
  await page.evaluate((n) => window.gifHarness.release(n), label);
  return converted;
}

try {
  const capability = await page.evaluate(() => window.gifHarness.capability());
  console.log('capability:', JSON.stringify(capability));
  check('this Chrome can convert (ImageDecoder, VP9 encoder, OffscreenCanvas)', capability.ok === true, JSON.stringify(capability));
  if (!capability.ok) throw new Error('nothing more to try');

  // ------------------------------------------------------------------ synthetic edge cases
  const synth = (name, bytes) => { const p = join(work, 'synthetic', name); writeFileSync(p, bytes); return p; };
  await run('opaque 64×48, 12 frames, even delays', synth('opaque.gif', movingSquare(64, 48, 12, { delaysCs: [5] })));
  await run('variable delays 5/20/8/40 cs', synth('variable.gif', movingSquare(96, 64, 16, { delaysCs: [5, 20, 8, 40] })));
  await run('odd size 65×49', synth('odd.gif', movingSquare(65, 49, 10, { delaysCs: [6] })), { even: true });
  await run('transparent 80×60, disposal 2', synth('transparent.gif', movingSquare(80, 60, 14, { delaysCs: [7], transparent: true })), { alpha: true });
  await run('short loop 0.4 s (repeated to fill 2 s)', synth('short.gif', movingSquare(64, 48, 4, { delaysCs: [10] })));
  await run('zero and 1 cs delays (shown as 100 ms by browsers)', synth('zerodelay.gif', makeGif({ width: 48, height: 48, frames: [{ delayCs: 0 }, { delayCs: 1 }, { delayCs: 0 }, { delayCs: 2 }].map((f, i) => ({ ...f, pixel: (x, y) => ((x >> 3) + i) % 3 })) })), { soft: 5 }); // saturated 8-pixel stripes: 4:2:0 colour blurs every edge; timing is what this case tests, colour is judged on real GIFs

  await run('single frame (still held 10 s)', synth('still.gif', makeGif({ width: 60, height: 40, frames: [{ delayCs: 10 }] })), { soft: 9 }); // the same saturated 8-pixel pattern
  await run('larger 640×360, 60 frames', synth('large.gif', movingSquare(640, 360, 60, { delaysCs: [4] })));
  await run('not a picture is refused', synth('text.gif', new TextEncoder().encode('this is not a gif at all')), { error: 'unreadable' });
  await run('cut off in the middle is refused or converted from what is there', synth('cut.gif', movingSquare(64, 48, 20).subarray(0, 900)), { error: 'unreadable' });

  // ------------------------------------------------------------------ a read-only sample of the real collection
  if (realFolder && inventoryPath) {
    const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8')).filter((r) => r.kind === 'gif');
    const pick = (list, order) => list.sort(order)[0];
    const chosen = new Map();
    const add = (why, g) => { if (g && !chosen.has(g.name)) chosen.set(g.name, why); };
    add('smallest file', pick([...inventory], (a, b) => a.size - b.size));
    add('median opaque', [...inventory].filter((g) => !g.transparent).sort((a, b) => a.size - b.size)[Math.floor(inventory.filter((g) => !g.transparent).length / 2)]);
    add('a transparent one', pick(inventory.filter((g) => g.transparent && g.frames > 20), (a, b) => b.frames - a.frames));
    add('variable delays', pick(inventory.filter((g) => g.variableDelays && !g.transparent), (a, b) => b.frames - a.frames));
    add('zero-delay frames', pick(inventory.filter((g) => g.zeroDelayFrames), (a, b) => b.frames - a.frames));
    add('shorter than a second', pick(inventory.filter((g) => g.seconds > 0 && g.seconds < 1), (a, b) => b.frames - a.frames));
    add('disposal 2 and transparent', pick(inventory.filter((g) => g.disposals.includes(2) && g.transparent), (a, b) => b.frames - a.frames));
    add('largest when decoded', pick([...inventory], (a, b) => b.decodedMB - a.decodedMB));
    add('widest', pick([...inventory], (a, b) => b.width - a.width));
    add('16:9', pick(inventory.filter((g) => Math.abs(g.width / g.height - 16 / 9) < 0.05), (a, b) => b.frames - a.frames));
    for (const [name, why] of chosen) {
      const g = inventory.find((x) => x.name === name);
      // Real GIFs are often dithered: fine colour noise that 4:2:0 video cannot hold exactly, so the mean difference is
      // larger than for flat synthetic pictures (measured 2–7 of 255 across quality settings).
      await run(`real (${why}): ${g.width}×${g.height}, ${g.frames} frames, ${g.seconds}s${g.transparent ? ', transparent' : ''}`, join(realFolder, name), { alpha: g.transparent, soft: 3 });
    }
  }
  // JPEG is a still: one picture held for ten seconds. One of the folder's own JPEGs, read only.
  if (realFolder && inventoryPath) {
    const jpeg = JSON.parse(readFileSync(inventoryPath, 'utf8')).find((r) => r.kind === 'not-gif' && /\.jpe?g$/i.test(r.name));
    if (jpeg) await run(`real JPEG still (${jpeg.name})`, join(realFolder, jpeg.name), { soft: 3 });
  }
  check('no page errors', !harness.errors.length, harness.errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the checks ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await harness.close();
  writeFileSync(join(work, 'gif-convert-results.json'), JSON.stringify({ passed, failed, rows }, null, 1));
}
console.log(`gif conversion: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
