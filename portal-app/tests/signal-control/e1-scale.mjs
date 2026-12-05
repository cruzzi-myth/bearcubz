// E.12: the library at 50, 100, 250, 500 and 1,000 assets, in the real app, while a cinematic keeps playing. The assets are
// small generated animations (all different), so the test measures the library, not the owner's media. Measured at each size:
// import time, the page's JavaScript heap, how many cards and pictures are in the page, how long a search takes to answer,
// and whether playback held its frame rate while the last batch imported.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-scale.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 25 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 1_500_000);
watchdog.unref?.();
const STAGES = [50, 100, 250, 500, 1000];
const measured = [];
let made = 0;
/** `count` different small animated GIFs: no two share a size, so no two are duplicates. */
const batch = (count) => Array.from({ length: count }, () => {
  const n = made++;
  const w = 16 + (n % 64); const h = 12 + (Math.floor(n / 64) % 32); const frames = 3 + (Math.floor(n / 2048) % 6);
  return { name: `texture_${String(n).padStart(4, '0')}.gif`, mimeType: 'image/gif', buffer: Buffer.from(movingSquare(w, h, frames, { delaysCs: [5 + (n % 5)], transparent: n % 3 === 0 })) };
});
try {
  show = await openShow({ ids, name: 'e1-scale', projectorWindow: false });
  const { page } = show;
  await show.take('002');
  await sleep(2500);
  const pace = (ms) => page.evaluate(async (span) => {
    const v = [...document.querySelectorAll('video')].find((x) => x.readyState >= 2 && !x.paused);
    if (!v?.getVideoPlaybackQuality) return null;
    const a = v.getVideoPlaybackQuality(); const t0 = performance.now(); let worst = 0; let last = v.currentTime; let still = t0;
    while (performance.now() - t0 < span) { await new Promise((r) => setTimeout(r, 25)); if (v.currentTime !== last) { last = v.currentTime; still = performance.now(); } else worst = Math.max(worst, performance.now() - still); }
    const b = v.getVideoPlaybackQuality();
    return { fps: Math.round(((b.totalVideoFrames - a.totalVideoFrames) / ((performance.now() - t0) / 1000)) * 10) / 10, worstGapMs: Math.round(worst) };
  }, ms);
  const heap = () => page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6));
  await show.nav('Library');
  if (!(await page.getByTestId('ual-grid').count())) await page.getByTestId('ual-toggle').click();
  await page.getByTestId('ual-grid').waitFor();
  // A loop seam inside the sample swaps the video element and makes the counters meaningless: measure again until one is clean.
  let baselineFps = null;
  for (let n = 0; n < 5 && !(baselineFps && baselineFps.fps > 10); n += 1) baselineFps = await pace(4000);
  measured.push({ stage: 0, heapMB: await heap(), fps: baselineFps });
  let have = 0;
  for (const target of STAGES) {
    const add = target - have;
    const files = batch(add);
    const started = Date.now();
    await page.getByTestId('ual-input').setInputFiles(files);
    await page.getByTestId('ual-start').click();
    // playback is measured while this batch imports
    // (A loop seam inside the sample can spoil one reading; the sample is repeated until it is clean or the import ends.)
    const playing = target === STAGES.at(-1) ? (async () => { let m = null; for (let n = 0; n < 6 && !(m && m.fps > 10); n += 1) m = await pace(4000); return m; })() : null;
    await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 600_000, 500);
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const during = playing ? await playing : null;
    await page.getByTestId('ual-clear').click().catch(() => undefined);
    have = target;
    const total = await page.getByTestId('ual-count').innerText();
    const counted = Number(/(\d+) assets?/.exec(total)?.[1] ?? 0);
    const cards = await page.locator('[data-testid^="ual-ua-"]').count();
    const imgs = await page.locator('[data-testid="ual-grid"] img').count();
    const t0 = Date.now();
    await page.getByLabel('Search the visual asset library').fill(`texture_${String(target - 1).padStart(4, '0')}`.replace('texture_', 'Texture '));
    await until(async () => /^1 shown/.test(await page.getByTestId('ual-shown').innerText()), 15_000, 20);
    const searchMs = Date.now() - t0;
    await page.getByLabel('Search the visual asset library').fill('');
    await until(async () => (await page.getByTestId('ual-shown').innerText()).startsWith(`${counted} shown`), 15_000, 20);
    const row = { stage: target, importSeconds: seconds, perAssetMs: Math.round((seconds * 1000) / add), records: counted, cardsInPage: cards, picturesInPage: imgs, searchMs, heapMB: await heap(), fpsDuringImport: during };
    measured.push(row);
    console.log(JSON.stringify(row));
    check(`${target}: every one of the ${target} assets was recorded`, counted >= target, `${counted} records`);
    check(`${target}: the page draws only a screenful of cards (${cards}), never all of them`, cards <= 60 && imgs <= 60, `${cards} cards, ${imgs} pictures`);
    check(`${target}: a search answers within 300 ms`, searchMs < 300, `${searchMs} ms`);
  }
  const last = measured.at(-1);
  check('importing the last 500 while a cinematic plays kept the frame rate (at least 90% of before) with no stall over 250 ms', last.fpsDuringImport && baselineFps && last.fpsDuringImport.fps >= baselineFps.fps * 0.9 && last.fpsDuringImport.worstGapMs < 250, JSON.stringify({ before: baselineFps, during: last.fpsDuringImport }));
  check('the page’s JavaScript memory at 1,000 assets stays under 400 MB', last.heapMB < 400, `${last.heapMB} MB (JS heap, as Chrome reports it)`);
  await page.getByRole('button', { name: /^Show \d+ more/ }).click();
  check('"Show more" adds another screenful without drawing everything', (await page.locator('[data-testid^="ual-ua-"]').count()) <= 120);
  await page.reload();
  await sleep(4000);
  await show.nav('Library');
  if (!(await page.getByTestId('ual-grid').count())) await page.getByTestId('ual-toggle').click();
  await until(async () => /^1\d{3} assets/.test(await page.getByTestId('ual-count').innerText()), 30_000, 300);
  check('after a restart all 1,000 are still in the library', /^1\d{3} assets/.test(await page.getByTestId('ual-count').innerText()), await page.getByTestId('ual-count').innerText());
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-scale.json'), JSON.stringify({ measured, results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
  writeFileSync(join(work, 'e1-scale.json'), JSON.stringify({ measured, results }, null, 1));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nlibrary at scale: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
