// Feasibility of the coarse motion estimate (P6) behind viscous trails and datamosh-like processing.
//   node tests/signal-control/fx-harness/motion.mjs <work dir> <speeds as "dx,dy=video;…"> <cinematic video>
// The synthetic videos are a fixed textured picture sliding by a known number of pixels every frame, so the right
// answer is known everywhere. Judged: how often the estimate is right, what it says when nothing moves, and its cost.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openHarness } from './open.mjs';

const [work, list, footage] = process.argv.slice(2);
if (!work || !list || !footage) throw new Error('usage: motion.mjs <work dir> "dx,dy=video;…" <cinematic video>');
mkdirSync(work, { recursive: true });
const clips = list.split(';').map((item) => { const [shift, path] = item.split('='); const [dx, dy] = shift.split(',').map(Number); return { dx, dy, path: resolve(path) }; });
const FX = resolve(import.meta.dirname, '../../../src/features/signal-control/fx');
const RANGE = (await import('../../../src/features/signal-control/fx/shaders.ts')).MOTION_RANGE;
const harness = await openHarness({ fxDir: FX, outDir: resolve(work, 'harness-build'), videos: [...clips.map((c) => c.path), resolve(footage)] });
const { page } = harness;
const report = { clips: [] };
const estimate = async (source, from, key = 'lq-viscous') => {
  await page.evaluate(() => window.fxHarness.fresh());
  for (let n = 0; n < 2; n += 1) {
    await page.evaluate(({ source, t }) => window.fxHarness.seek(source, t), { source, t: from + n / 30 + 0.001 });
    await page.evaluate(({ source, keep, key }) => window.fxHarness.render([{ id: key }], { keepState: keep }, source), { source, keep: n > 0, key });
  }
  return page.evaluate((key) => window.fxHarness.buffer(`i:${key}:motion`), key);
};
try {
  for (const [index, clip] of clips.entries()) {
    const motion = await estimate(index, 0.5);
    // The clips are made by sliding a crop window by (dx, dy) a frame, so what is seen inside it moves the other way:
    // (−dx, −dy) in pixels with y down, which is (−dx/960, +dy/540) in picture space, where y is up.
    const want = [-clip.dx / 960, clip.dy / 540];
    // The two readings are reported too, so a reversed expectation cannot hide behind a percentage.
    const seen = [];
    const tolerance = [1 / 240, 1 / 135]; // one texel of the picture the estimate works on
    let blocks = 0; let right = 0; let trusted = 0; let trustedRight = 0;
    for (let y = 6; y < motion.height - 6; y += 1) for (let x = 6; x < motion.width - 6; x += 1) {
      const i = (y * motion.width + x) * 4;
      const got = [(motion.data[i] / 255 - 0.5) * RANGE, (motion.data[i + 1] / 255 - 0.5) * RANGE];
      const trust = motion.data[i + 2] / 255;
      const still = clip.dx === 0 && clip.dy === 0;
      const ok = still ? trust < 0.2 || (Math.abs(got[0]) <= tolerance[0] && Math.abs(got[1]) <= tolerance[1]) : Math.abs(got[0] - want[0]) <= tolerance[0] && Math.abs(got[1] - want[1]) <= tolerance[1];
      blocks += 1; if (ok) right += 1;
      if (trust >= 0.3) { trusted += 1; if (ok) trustedRight += 1; }
      seen.push(got);
    }
    const middle = (k) => { const s = seen.map((v) => v[k]).sort((a, b) => a - b); return Math.round(s[s.length >> 1] * 100000) / 100000; };
    const entry = { medianEstimate: [middle(0), middle(1)], expected: want.map((v) => Math.round(v * 100000) / 100000), shiftPixelsAt960: [clip.dx, clip.dy], shiftPixelsAt1920: [clip.dx * 2, clip.dy * 2], blocks, correct: Math.round((right / blocks) * 1000) / 10, trusted: Math.round((trusted / blocks) * 1000) / 10, correctAmongTrusted: trusted ? Math.round((trustedRight / trusted) * 1000) / 10 : null };
    report.clips.push(entry);
    console.log(`window slides ${clip.dx},${clip.dy} px a frame (at 960 wide): ${entry.correct}% of blocks right · ${entry.trusted}% trusted, of which ${entry.correctAmongTrusted ?? '—'}% right · median estimate ${JSON.stringify(entry.medianEstimate)}, expected ${JSON.stringify(entry.expected)}`);
  }
  // Real footage: no known answer, so coherence is reported: how often a trusted block agrees with its neighbours.
  const real = await estimate(clips.length, 8);
  let trusted = 0; let coherent = 0; let total = 0;
  const vector = (x, y) => { const i = (y * real.width + x) * 4; return [real.data[i], real.data[i + 1], real.data[i + 2] / 255]; };
  for (let y = 1; y < real.height - 1; y += 1) for (let x = 1; x < real.width - 1; x += 1) {
    const [u, v, t] = vector(x, y); total += 1;
    if (t < 0.3) continue;
    trusted += 1;
    let agree = 0; for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { const [a, b] = vector(x + ox, y + oy); if (Math.abs(a - u) <= 18 && Math.abs(b - v) <= 18) agree += 1; }
    if (agree >= 2) coherent += 1;
  }
  report.footage = { trusted: Math.round((trusted / total) * 1000) / 10, coherentAmongTrusted: trusted ? Math.round((coherent / trusted) * 1000) / 10 : null };
  console.log(`cinematic footage: ${report.footage.trusted}% of blocks trusted, ${report.footage.coherentAmongTrusted}% of those agree with their neighbours`);
  // Cost: the same effect with a new video frame each time, against the picture alone. Seeking is not timed.
  await page.evaluate(() => window.fxHarness.fresh());
  const cost = await page.evaluate(async (source) => {
    const canvas = window.fxHarness.canvas(); canvas.width = 1920; canvas.height = 1080;
    const gl = canvas.getContext('webgl2'); const one = new Uint8Array(4);
    const run = async (chain) => {
      const samples = [];
      for (let n = 0; n < 40; n += 1) {
        await window.fxHarness.seek(source, 8 + n / 30);
        const began = performance.now();
        window.fxHarness.render(chain, { keepState: n > 0 }, source);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
        if (n > 4) samples.push(performance.now() - began);
      }
      samples.sort((a, b) => a - b);
      return { medianMs: Math.round(samples[samples.length >> 1] * 100) / 100, p95Ms: Math.round(samples[Math.floor(samples.length * 0.95)] * 100) / 100 };
    };
    return { plainWithUpload: await run([]), viscousWithMotion: await run([{ id: 'lq-viscous' }]), feedbackWithoutMotion: await run([{ id: 'lq-feedback' }]) };
  }, clips.length);
  report.costMs1080p = cost;
  console.log('cost at 1920×1080 with a new video frame each time (ms, median/p95):', Object.entries(cost).map(([k, v]) => `${k} ${v.medianMs}/${v.p95Ms}`).join(' · '));
  report.errors = harness.errors;
} finally {
  await harness.close();
  writeFileSync(join(work, 'motion-results.json'), JSON.stringify(report, null, 1));
}
