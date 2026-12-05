// The effect browser in the real app: collections, a picture for every effect, off-air previews, and proof that making
// pictures and playing previews does not disturb the program in the workstation or on the projector.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/d2-fx-browser.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
// A stuck step must end the run (and its test accounts), not hang it.
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 600_000);
watchdog.unref?.();
const metrics = {};
try {
  show = await openShow({ ids, name: 'fx-browser', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));

  /** Frames the program's video shows per second and the longest wait between two, over `ms`. */
  // Uses the video element's own playback counters, which are kept whether or not the window is in front (a callback per
  // frame is not delivered to a window that is behind another).
  const pace = (p, ms) => p.evaluate(async (span) => {
    const v = [...document.querySelectorAll('video')].find((x) => x.readyState >= 2 && !x.paused);
    if (!v || !v.getVideoPlaybackQuality) return null;
    const a = v.getVideoPlaybackQuality(); const t0 = performance.now(); const time0 = v.currentTime;
    // Longest stretch in which the video's clock did not move: a stall.
    let worst = 0; let still = performance.now(); let last = v.currentTime;
    while (performance.now() - t0 < span) {
      await new Promise((r) => setTimeout(r, 25));
      if (v.currentTime !== last) { last = v.currentTime; still = performance.now(); } else worst = Math.max(worst, performance.now() - still);
    }
    const b = v.getVideoPlaybackQuality(); const seconds = (performance.now() - t0) / 1000;
    return { fps: Math.round(((b.totalVideoFrames - a.totalVideoFrames) / seconds) * 10) / 10, dropped: b.droppedVideoFrames - a.droppedVideoFrames, worstGapMs: Math.round(worst), advanced: Math.round((v.currentTime - time0) * 100) / 100 };
  }, ms);

  await page.getByTestId('fx-reset-all').click();
  await sleep(600);
  // A loop seam swaps the video element mid-measurement and makes the counters meaningless: measure again until one is clean.
  const steady = async (p) => { for (let n = 0; n < 4; n += 1) { const m = await pace(p, 5000); if (m && m.fps > 10 && m.advanced > 0) return m; } return null; };
  const baseline = { workstation: await steady(page), projector: await steady(projector) };
  metrics.baseline = baseline;
  const passesBefore = { workstation: await passes(page), projector: await passes(projector) };

  // No stills yet: they are made now, in the background, while the program plays.
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.includes('fx-previews')) localStorage.removeItem(k); });
  await page.getByTestId('fx-browse').click();
  await page.getByTestId('fx-browser').waitFor();
  const during = Promise.all([pace(page, 12_000), pace(projector, 12_000)]);
  const tabs = await page.getByTestId('fx-browser').getByRole('tab').allInnerTexts();
  check('the browser has the groups: Original FX, Liquid Dynamics, Signal Corruption, Atmosphere Studio, Future collections', tabs.length === 6 && /Original FX · 21/.test(tabs[0]) && /Liquid Dynamics · 10/.test(tabs[1]) && /Signal Corruption · 10/.test(tabs[2]) && /Atmosphere Studio · 12/.test(tabs[3]) && /Custom Effects · 0/.test(tabs[4]) && /Future collections/.test(tabs[5]), tabs.join(' | '));
  const total = 53;
  const done = await until(async () => new RegExp(`${total} of ${total} ready`).test((await page.getByTestId('fxb-status').innerText()) ?? ''), 180_000, 500);
  const [dw, dp] = await during;
  metrics.duringGeneration = { workstation: dw, projector: dp };
  check(`a picture was made for all ${total} effects`, done, await page.getByTestId('fxb-status').innerText());
  check('while they were made the program kept its frame rate and never stalled (workstation)', dw && baseline.workstation && dw.fps >= baseline.workstation.fps * 0.9 && dw.worstGapMs < 250, JSON.stringify({ baseline: baseline.workstation, during: dw }));
  check('…and the same on the projector', dp && baseline.projector && dp.fps >= baseline.projector.fps * 0.9 && dp.worstGapMs < 250, JSON.stringify({ baseline: baseline.projector, during: dp }));
  check('the program chain was untouched by the previews', (await passes(page)) === passesBefore.workstation && (await passes(projector)) === passesBefore.projector, JSON.stringify({ before: passesBefore, now: { workstation: await passes(page), projector: await passes(projector) } }));

  // every tab: the right cards, each with a real picture
  const seen = {};
  for (const [tab, count] of [['core', 21], ['liquid', 10], ['corruption', 10], ['atmosphere', 12]]) {
    await page.getByTestId(`fxb-tab-${tab}`).click();
    await sleep(300);
    const cards = await page.locator('.sc-fxb__card').evaluateAll((li) => li.map((e) => ({ id: e.dataset.testid.slice(4), src: e.querySelector('img')?.src ?? null, w: e.querySelector('img')?.naturalWidth ?? 0 })));
    check(`${tab}: ${count} effects, each with a picture`, cards.length === count && cards.every((c) => c.src && c.w > 0), `${cards.length} cards, ${cards.filter((c) => c.src && c.w > 0).length} pictures`);
    for (const c of cards) seen[c.id] = c.src;
  }
  const distinct = new Set(Object.values(seen)).size;
  metrics.distinctPictures = distinct;
  check('the pictures differ from one another (no effect shows another effect’s picture)', distinct >= 48, `${distinct} different of ${Object.keys(seen).length}`);

  // off-air preview: plays in the browser, never in the program
  await page.getByTestId('fxb-tab-liquid').click();
  const before = { workstation: await passes(page), projector: await passes(projector) };
  await page.getByRole('button', { name: 'Preview Flowing displacement', exact: true }).click();
  await sleep(1500);
  check('a preview plays in the browser panel', await page.getByTestId('fxb-viewer').isVisible() && (await page.getByRole('button', { name: 'Stop preview of Flowing displacement' }).count()) === 1);
  const mid = { workstation: await passes(page), projector: await passes(projector) };
  check('and the program and the projector are not touched while it plays', JSON.stringify(mid) === JSON.stringify(before), JSON.stringify({ before, mid }));
  const live = await Promise.all([pace(page, 4000), pace(projector, 4000)]);
  check('program frame rate holds while a preview plays', live[0] && live[1] && live[0].fps >= baseline.workstation.fps * 0.9 && live[1].fps >= baseline.projector.fps * 0.9, JSON.stringify({ workstation: live[0], projector: live[1] }));
  await page.getByRole('button', { name: 'Stop preview of Flowing displacement' }).click();
  check('Stop ends it', await until(async () => !(await page.getByTestId('fxb-viewer').isVisible()), 3000, 100));
  await page.getByTestId('fxb-tab-core').click();
  check('a flashing effect (Strobe) has a still picture only, no moving preview', await page.getByRole('button', { name: 'Preview Controlled strobe', exact: true }).isDisabled());

  // adding from the browser reaches the chain and both windows
  await page.getByTestId('fxb-tab-liquid').click();
  await page.getByRole('button', { name: 'Add Flowing displacement from the browser', exact: true }).click();
  await until(async () => (await passes(projector)) > before.projector, 6000, 100);
  check('Add from the browser puts the effect in the chain and both windows draw it', (await page.getByTestId('fx-lq-flow').count()) === 1 && (await passes(page)) > before.workstation && (await passes(projector)) > before.projector);
  await page.getByTestId('fxb-tab-future').click();
  check('Future collections lists what is coming and offers nothing to switch on', (await page.getByTestId('fxb-future').count()) === 1 && (await page.locator('.sc-fxb__card').count()) === 0);

  // after a restart: the browser is where it was and the pictures are there at once
  await page.reload();
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fxb-tab-future').waitFor({ timeout: 10_000 });
  const instant = await page.getByTestId('fxb-status').innerText();
  check('after a restart the browser is still open and the pictures come from the saved copies', new RegExp(`${total} of ${total} ready`).test(instant), instant);
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'd2-fx-browser.json'), JSON.stringify({ metrics, results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\neffect browser: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
