// Large animated pictures through the real converter in real Chrome: 20, 25, 50, 100, 150 and 250 MB, under the Balanced and
// the Original profile. For each: time, output size, peak memory of Chrome (sum of resident memory of every process the test
// started: an upper bound, because shared pages are counted in each), whether it plays and loops, whether transparency
// survives, how closely sampled frames match the GIF, and whether the page stayed responsive meanwhile.
//   node tests/signal-control/e1-bigmedia.mjs <work dir> [sizes in MB, comma separated] [profile list]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';
import { writeBigGif } from './big-gif.mjs';

const [work, sizesArg = '20,25,50,100,150,250', profilesArg = 'balanced,original'] = process.argv.slice(2);
if (!work) throw new Error('usage: e1-bigmedia.mjs <work dir> [sizes] [profiles]');
mkdirSync(join(work, 'big'), { recursive: true });
const PROFILES = {
  balanced: { maxSide: 1920, maxFps: 30, quantizer: 20, keepAlpha: true },
  original: { maxSide: 4096, maxFps: 0, quantizer: 12, keepAlpha: true },
  performance: { maxSide: 1280, maxFps: 30, quantizer: 32, keepAlpha: true },
};
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build-big') });
const { page, give } = harness;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

const residentMB = () => {
  try {
    const out = execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 20_000_000 });
    let kb = 0;
    for (const line of out.split('\n')) if (line.includes('playwright_chromiumdev_profile')) kb += Number(line.trim().split(/\s+/)[0]) || 0;
    return Math.round(kb / 1024);
  } catch { return 0; }
};

try {
  const capability = await page.evaluate(() => window.gifHarness.capability());
  check('this Chrome can convert', capability.ok === true, JSON.stringify(capability));
  if (!capability.ok) throw new Error('cannot convert here');
  // A page-side probe: how late do timers fire while the conversion runs (the workstation shares the thread with nothing here,
  // because conversion runs in a worker in the app; this measures the harness page, which converts on the page, so it is a
  // worst case for responsiveness).
  await page.evaluate(() => { window.__late = 0; let last = performance.now(); setInterval(() => { const now = performance.now(); window.__late = Math.max(window.__late, now - last - 50); last = now; }, 50); });

  for (const mb of sizesArg.split(',').map(Number)) {
    for (const transparent of [false, true]) {
      if (transparent && ![25, 100, 250].includes(mb)) continue;
      const path = join(work, 'big', `big-${mb}${transparent ? '-alpha' : ''}.gif`);
      // The generator's size is a prediction; aim just under the round number so that "250 MB" is a file the limit accepts.
      // BIG_W / BIG_H / BIG_DELAY_CS make a larger or faster picture (for the scaling and frame-rate cases).
      if (!existsSync(path)) writeBigGif(path, { targetBytes: Math.floor(mb * 1024 * 1024 * (mb >= 250 ? 0.985 : 1)), width: Number(process.env.BIG_W ?? 640), height: Number(process.env.BIG_H ?? 360), delayCs: Number(process.env.BIG_DELAY_CS ?? 4), transparent, seed: mb });
      const size = statSync(path).size;
      for (const profileName of profilesArg.split(',')) {
        const label = `${mb}mb${transparent ? '-alpha' : ''}-${profileName}`;
        const sizeMB = Math.round(size / 1048576);
        const baseline = residentMB();
        await give(label, path);
        let peak = baseline;
        const sampler = setInterval(() => { peak = Math.max(peak, residentMB()); }, 400);
        await page.evaluate(() => { window.__late = 0; });
        const converted = await page.evaluate(([n, p]) => window.gifHarness.convert(n, { profile: p }), [label, PROFILES[profileName]]);
        clearInterval(sampler);
        peak = Math.max(peak, residentMB());
        const late = await page.evaluate(() => window.__late);
        if (converted.error) { check(`${sizeMB} MB ${transparent ? 'transparent ' : ''}GIF, ${profileName}: converts`, false, JSON.stringify(converted.error)); continue; }
        const played = await page.evaluate((n) => window.gifHarness.playTest(n), label);
        const loop = await page.evaluate((n) => window.gifHarness.loopTest(n, 4), label);
        // A scaled result is compared by shape, not by pixels (the harness compares at the source's own size).
        const scaled = converted.width !== converted.sourceWidth || converted.height !== converted.sourceHeight;
        const fidelity = scaled ? { rows: [], expectedLoopSec: converted.loopSec } : await page.evaluate((n) => window.gifHarness.fidelity(n, 3), label).catch((e) => ({ error: String(e.message).slice(0, 120), rows: [] }));
        if (scaled) {
          const ratio = (converted.sourceWidth / converted.sourceHeight) / (converted.width / converted.height);
          check(`${label}: scaled down keeping the aspect ratio (${converted.sourceWidth}×${converted.sourceHeight} → ${converted.width}×${converted.height})`, Math.abs(ratio - 1) < 0.01 && converted.width % 2 === 0 && converted.height % 2 === 0);
        }
        if (converted.droppedFrames) check(`${label}: ${converted.droppedFrames} frames dropped for the frame-rate ceiling, loop length unchanged`, Math.abs(converted.loopSec - Number(process.env.BIG_DELAY_CS ?? 4) / 100 * (converted.frames + converted.droppedFrames)) < 0.5, `loop ${converted.loopSec}s`);
        const worstSoft = fidelity.rows?.length ? Math.max(...fidelity.rows.map((r) => r.soft)) : null;
        const row = {
          label, sourceMB: sizeMB, frames: converted.frames, dropped: converted.droppedFrames, source: `${converted.sourceWidth}x${converted.sourceHeight}`, output: `${converted.width}x${converted.height}`,
          outputMB: Math.round(converted.outputBytes / 1048576 * 10) / 10, wallSec: Math.round(converted.wallMs / 100) / 10, decodeSec: Math.round(converted.timing.decodeMs / 100) / 10, encodeWaitSec: Math.round(converted.timing.encodeWaitMs / 100) / 10,
          peakResidentMB: peak, baselineResidentMB: baseline, longestTimerLateMs: Math.round(late), alpha: converted.hasAlpha, durationSec: converted.durationSec, loopSec: converted.loopSec, worstSoftDiff: worstSoft, fidelityError: fidelity.error,
        };
        console.log(JSON.stringify(row));
        results.push({ row });
        check(`${sizeMB} MB ${transparent ? 'transparent ' : ''}GIF, ${profileName}: converts, plays, seeks and loops`, played.ok && loop.ok && loop.dropped === 0, `${row.wallSec}s, out ${row.outputMB} MB, peak ${peak} MB`);
        if (transparent) check(`${sizeMB} MB transparent GIF, ${profileName}: transparency kept`, converted.hasAlpha === true && converted.sourceHadAlpha === true, `source ${converted.sourceHadAlpha}, video ${converted.hasAlpha}`);
        if (worstSoft !== null) check(`${sizeMB} MB GIF, ${profileName}: sampled frames match (softened diff ≤ ${profileName === 'balanced' ? 6 : 4})`, worstSoft <= (profileName === 'balanced' ? 6 : 4), `${worstSoft}`);
        check(`${sizeMB} MB GIF, ${profileName}: the loop is as long as the GIF`, Math.abs(converted.loopSec - fidelity.expectedLoopSec) < 0.35, `${converted.loopSec} vs ${fidelity.expectedLoopSec}`);
        await page.evaluate((n) => window.gifHarness.release(n), label);
      }
      if (process.env.KEEP_BIG !== '1') rmSync(path, { force: true });
    }
  }
} catch (error) {
  check('the test ran to the end', false, String(error.message).split('\n')[0]);
} finally {
  writeFileSync(join(work, 'e1-bigmedia.json'), JSON.stringify(results, null, 1));
  await harness.close();
}
const failed = results.filter((r) => r.ok === false);
console.log(`\nbig media: ${results.filter((r) => r.name).length - failed.length}/${results.filter((r) => r.name).length} passed`);
process.exit(failed.length ? 1 : 0);
