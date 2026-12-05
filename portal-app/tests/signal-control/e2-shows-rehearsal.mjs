// Off-air VISUAL rehearsal (Stage J.6) in the real app. The rehearsal plays a show in its own window on its own channel. Every check that something
// changed in the rehearsal window is paired with a check that the LIVE projector window and the live workstation picture did NOT change, and that the
// live show and live blackout are untouched. Pixels, not logs. Simulated; no hardware.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e2-shows-rehearsal.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 10 * 60_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e2-shows-rehearsal', projectorWindow: true });
  const { page } = show; const live = show.projector;
  const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const num = (label, value) => page.getByLabel(label, { exact: true }).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const read = async (win) => {
    const shot = (await win.getByTestId('program-stage').first().screenshot()).toString('base64');
    return page.evaluate(async (b64) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = document.createElement('canvas'); c.width = 48; c.height = 27; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 48, 27); const d = g.getImageData(0, 0, 48, 27).data; let b = 0; for (let i = 2; i < d.length; i += 4) b += d[i]; return { blue: b / (d.length / 4), sig: Array.from(d) }; }, shot);
  };
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.sig.length; i += 4) if (Math.abs(a.sig[i] - b.sig[i]) + Math.abs(a.sig[i + 1] - b.sig[i + 1]) + Math.abs(a.sig[i + 2] - b.sig[i + 2]) > 40) n += 1; return n / (a.sig.length / 4); };
  const addEvent = async (kind, action, target, atSec) => {
    await page.getByTestId(`event-add-${kind}`).click(); await sleep(120); const i = await page.getByTestId('event-list').locator('li').count();
    await page.getByLabel(`Event ${i} action`).selectOption(action);
    if (target !== null) { const sel = page.getByLabel(new RegExp(`^Event ${i} (background|overlay configuration|target)$`)); if ((await sel.evaluate((el) => el.tagName)) === 'SELECT') await sel.selectOption(target); else await sel.fill(target); }
    await num(`Event ${i} time in seconds`, atSec);
  };

  // a saved text overlay configuration, then a bare live picture (cinematic and reactive layers hidden) so the backdrop and overlay are what can change
  await show.nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId('overlay-add-text').click(); await sleep(400);
  await page.getByTestId('overlay-tab-looks').click(); await page.getByLabel('New configuration name').fill('Rehearsal text'); await page.getByTestId('config-save').click(); await sleep(500);
  await page.getByTestId('overlay-tab-stack').click();
  for (let i = 0; i < 6; i += 1) { const rm = page.getByRole('button', { name: /^Remove /i }).first(); if (await rm.count()) { await rm.click().catch(() => undefined); await sleep(150); } }
  await show.nav('Performance');
  for (const name of ['L2 Cinematics', 'L3 Reactive']) { const eye = page.getByRole('button', { name: `${name} visible` }); if ((await eye.getAttribute('aria-pressed')) === 'true') await eye.click(); }
  await sleep(500);

  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await page.getByTestId('show-new').click(); await sleep(300); await page.getByLabel('Show name').fill('Rehearsal show');
  await page.getByTestId('show-block-0').click(); await num('Cue length in seconds', 30);
  await addEvent('background', 'enter', 'violet', 3);
  await addEvent('overlay', 'enter', null, 7);
  { const i = await page.getByTestId('event-list').locator('li').count(); await page.getByLabel(`Event ${i} overlay configuration`).fill(await page.evaluate(() => document.querySelector('#show-overlay-options option')?.value ?? '')); }
  await addEvent('blackout', 'on', null, 14);
  await page.getByTestId('cue-add').click(); await sleep(200); await num('Cue length in seconds', 20); await page.getByLabel('Cue name').fill('Second');
  await page.getByTestId('show-block-0').click();

  const liveBefore = await read(live); const wsBefore = await read(page);

  // ---- open the rehearsal window
  const popupPromise = page.context().waitForEvent('page', { timeout: 15_000 });
  await page.getByTestId('rehearsal-open').click(); const rwin = await popupPromise; await rwin.waitForLoadState('domcontentloaded').catch(() => undefined);
  await rwin.getByTestId('program-stage').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  check('the rehearsal opens in its OWN window, titled and bannered as not on air', /not on air/i.test(await rwin.title()) && /REHEARSAL: NOT ON AIR/.test(await rwin.getByTestId('sc-rehearsal-banner').innerText().catch(() => '')), await rwin.title());
  check('the live projector is still the only projector (its title is unchanged)', /SIGNAL OUTPUT/.test(await live.title()), await live.title());
  const rBase = await read(rwin);

  // ---- rehearse the whole show
  await page.getByTestId('rehearsal-play').click(); const t0 = Date.now(); const at = async (s) => { const w = s * 1000 - (Date.now() - t0); if (w > 0) await sleep(w); };
  await at(1.5);
  check('the rehearsal reports it is playing, and the LIVE show is still stopped', /playing/.test(await text('rehearsal-state')) && (await text('show-state')) === 'stopped', `${await text('rehearsal-state')} / live ${await text('show-state')}`);
  await at(5); const r1 = await read(rwin); const l1 = await read(live); const w1 = await read(page);
  check('BACKGROUND event: the REHEARSAL picture turns violet', r1.blue > rBase.blue + 8, `blue ${rBase.blue.toFixed(1)} → ${r1.blue.toFixed(1)}`);
  check('…and the LIVE projector and the live workstation picture did NOT change', diff(liveBefore, l1) < 0.005 && diff(wsBefore, w1) < 0.005 && Math.abs(l1.blue - liveBefore.blue) < 2, `projector ${diff(liveBefore, l1).toFixed(4)}, workstation ${diff(wsBefore, w1).toFixed(4)}`);
  await at(10); const r2 = await read(rwin); const l2 = await read(live);
  check('OVERLAY event: the saved overlay appears in the rehearsal window', diff(r1, r2) > 0.002, `${diff(r1, r2).toFixed(4)}`);
  check('…and still nothing changed on the live projector', diff(liveBefore, l2) < 0.005, `${diff(liveBefore, l2).toFixed(4)}`);
  await at(16); const r3 = await read(rwin); const l3 = await read(live);
  check('BLACKOUT event: the rehearsal window goes black', r3.blue < 3 && diff(r2, r3) > 0.02, `blue ${r3.blue.toFixed(1)}`);
  check('…and the live projector is NOT blacked out (still its own picture), the live blackout button is off', diff(liveBefore, l3) < 0.005 && (await (async () => { await show.nav('Performance'); const v = await page.getByTestId('blackout').getAttribute('aria-pressed'); await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click(); return v === 'false'; })()), `${diff(liveBefore, l3).toFixed(4)}`);

  // ---- transport inside the rehearsal
  await page.getByTestId('rehearsal-pause').click(); await sleep(300); const frozen = await text('rehearsal-cue'); await sleep(1500);
  check('Pause freezes the rehearsal clock', /paused/.test(await text('rehearsal-state')) && (await text('rehearsal-cue')) === frozen, frozen);
  await page.getByTestId('rehearsal-resume').click(); await page.getByTestId('rehearsal-next').click(); await sleep(800);
  check('Next moves the rehearsal to cue 2', /2: Second/.test(await text('rehearsal-cue')), await text('rehearsal-cue'));
  await page.getByTestId('rehearsal-stop').click(); await sleep(300);
  check('Stop ends it, and the live show was never started', /idle/.test(await text('rehearsal-state')) && (await text('show-state')) === 'stopped', await text('rehearsal-state'));

  // ---- one cue, looping
  await page.getByTestId('show-block-0').click(); await page.getByTestId('rehearsal-play-cue').click(); await sleep(1500);
  check('“Rehearse this cue” plays just that cue (it loops: a 3 s event comes round again)', /playing/.test(await text('rehearsal-state')) && /1: /.test(await text('rehearsal-cue')), await text('rehearsal-cue'));
  await page.getByTestId('rehearsal-stop').click();

  // ---- closing leaves the live side exactly as it was
  await page.getByTestId('rehearsal-close').click(); await sleep(800);
  const lEnd = await read(live); const wEnd = await read(page);
  check('after closing the rehearsal the live projector and workstation are exactly as they were', diff(liveBefore, lEnd) < 0.005 && diff(wsBefore, wEnd) < 0.005, `${diff(liveBefore, lEnd).toFixed(4)} / ${diff(wsBefore, wEnd).toFixed(4)}`);
  check('the rehearsal state is off again', /off/.test(await text('rehearsal-state')));

  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e2-shows-rehearsal.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nshows-rehearsal: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
