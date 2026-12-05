// Who is in charge during a show (Stage J.5), in the real app: Hybrid mode steps back while a hand is on the controls, keeps the schedule,
// and on return applies only the LATEST word on each thing (no burst of obsolete steps); Manual mode never moves on by itself; Automatic keeps
// going; blackout set by the operator is never lifted by the show; the operator's own control wins at any moment.
// Short real-time cues (seconds). Simulated; no hardware. The Director's interplay is covered by the unit tests only.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e2-shows-control.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 8 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 8 * 60_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e2-shows-control', projectorWindow: false });
  const { page } = show;
  const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const num = (label, value) => page.getByLabel(label, { exact: true }).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const stage = async () => { const shot = (await page.getByTestId('program-stage').first().screenshot()).toString('base64'); return page.evaluate(async (b64) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = document.createElement('canvas'); c.width = 32; c.height = 18; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 32, 18); const d = g.getImageData(0, 0, 32, 18).data; let b = 0; for (let i = 2; i < d.length; i += 4) b += d[i]; return b / (d.length / 4); }, shot); };
  const addEvent = async (action, target, atSec) => { await page.getByTestId('event-add-background').click(); await sleep(120); const i = await page.getByTestId('event-list').locator('li').count(); await page.getByLabel(`Event ${i} action`).selectOption(action); await page.getByLabel(`Event ${i} background`).selectOption(target); await num(`Event ${i} time in seconds`, atSec); };

  // a bare picture, so the backdrop colour is what moves
  await show.nav('Performance');
  for (const name of ['L2 Cinematics', 'L3 Reactive']) { const eye = page.getByRole('button', { name: `${name} visible` }); if ((await eye.getAttribute('aria-pressed')) === 'true') await eye.click(); }
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await page.getByTestId('show-new').click(); await sleep(300); await page.getByTestId('show-block-0').click(); await num('Cue length in seconds', 90);
  await addEvent('enter', 'violet', 4); await addEvent('enter', 'black', 8); await addEvent('enter', 'midnight', 12); await addEvent('enter', 'violet', 40);
  const black = await stage();

  // ---- HYBRID: a hand on the controls holds the schedule back
  await page.getByTestId('show-mode-hybrid').check(); await page.getByTestId('show-start').click();
  const t0 = Date.now(); const at = async (sec) => { const wait = sec * 1000 - (Date.now() - t0); if (wait > 0) await sleep(wait); };
  await at(1.5);
  await show.nav('Performance'); await page.getByRole('button', { name: 'L5 Branding visible' }).click(); // the operator's hand: the branding layer
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await at(14); const during = await stage();
  check('while a hand is on the controls the scheduled background changes are HELD BACK (the backdrop has not changed)', Math.abs(during - black) < 2 && /held back/.test(await text('show-state')), `${(await text('show-state'))}; blue ${black.toFixed(1)} → ${during.toFixed(1)}`);
  check('the show clock kept running meanwhile (the schedule is not lost)', /0:1[3-9]/.test(await text('show-elapsed')), await text('show-elapsed'));
  await until(async () => !/held back/.test(await text('show-state')), 26_000, 500);
  await sleep(1200);
  const log = await text('show-log');
  check('on return only the LATEST word was applied: the earlier steps were dropped as obsolete, not replayed', /dropped as obsolete/.test(log) && !/background enter violet: background changed \[on the clock\]\s.*background enter black: background changed \[on the clock\]/.test(log), log.slice(0, 260));
  const after = await stage();
  check('the final backdrop is the latest one the schedule asked for (midnight, not the first violet)', after > black + 3 && after < 60 && (await text('show-log')).includes('background enter midnight'), `blue ${black.toFixed(1)} → ${after.toFixed(1)}`);
  await page.getByTestId('show-stop').click(); await sleep(300);

  // ---- AUTOMATIC keeps going with a hand on the controls
  await page.getByTestId('show-mode-automatic').check(); await page.getByTestId('show-start').click(); const a0 = Date.now();
  await sleep(1500); await show.nav('Performance'); await page.getByRole('button', { name: 'L5 Branding visible' }).click(); await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await sleep(Math.max(0, 6500 - (Date.now() - a0))); const auto = await stage();
  check('in Automatic mode a hand on the controls does not hold the schedule (the 4 s violet change happened)', auto > black + 3, `blue ${black.toFixed(1)} → ${auto.toFixed(1)}`);
  await page.getByTestId('show-stop').click(); await sleep(300);

  // ---- MANUAL never moves on by itself
  await page.getByTestId('show-block-0').click(); await num('Cue length in seconds', 4);
  await page.getByTestId('cue-add').click(); await sleep(200);
  await page.getByTestId('show-mode-manual').check(); await page.getByTestId('show-start').click(); await sleep(7000);
  check('in Manual mode the show waits at the end of cue 1 (does not start cue 2)', /1 of 2/.test(await text('show-cue')) && /waiting for Next/.test(await text('show-log')), `${await text('show-cue')}`);
  await page.getByTestId('show-stop').click(); await sleep(300);

  // ---- BLACKOUT the operator set is never lifted by the show
  // The picture must be visibly NOT black without a blackout (a violet backdrop from t = 0.5 s), or "it stayed black" proves nothing.
  await page.getByTestId('show-block-0').click(); await num('Cue length in seconds', 30);
  for (let n = await page.getByTestId('event-list').locator('li').count(); n > 0; n -= 1) await page.getByLabel('Remove event 1').click();
  await addEvent('enter', 'violet', 0.5);
  await page.getByTestId('event-add-blackout').click(); await sleep(150);
  const bi = await page.getByTestId('event-list').locator('li').count(); await page.getByLabel(`Event ${bi} action`).selectOption('off'); await num(`Event ${bi} time in seconds`, 6);
  await page.getByTestId('show-mode-automatic').check(); await page.getByTestId('show-start').click(); await sleep(2500);
  const lit = await stage();
  check('before the operator acts, the picture is lit (so a black picture later means something)', lit > 10, `blue ${lit.toFixed(1)}`);
  await show.nav('Performance'); await page.getByTestId('blackout').click(); await sleep(500);
  const pressed = (await page.getByTestId('blackout').getAttribute('aria-pressed')) === 'true'; const dark = await stage();
  check('the operator’s blackout button puts the picture to black during a show', pressed && dark < 3, `pressed ${pressed}, blue ${dark.toFixed(1)}`);
  await sleep(6500); // the show’s own “blackout off” event fires at 6 s
  const stillPressed = (await page.getByTestId('blackout').getAttribute('aria-pressed')) === 'true'; const stillDark = await stage();
  check('the show’s blackout-off event does NOT lift the operator’s blackout (still pressed, still black)', stillPressed && stillDark < 3, `pressed ${stillPressed}, blue ${stillDark.toFixed(1)}`);
  await page.getByTestId('blackout').click(); await sleep(500);
  check('the operator can lift their own blackout, and the picture returns', (await page.getByTestId('blackout').getAttribute('aria-pressed')) === 'false' && (await stage()) > 10);
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  check('the log says the show released only its own scheduled blackout and did not touch the operator’s', /scheduled blackout off \(the operator.s own blackout is not touched\)/.test(await text('show-log')), (await text('show-log')).slice(0, 160));
  await page.getByTestId('show-stop').click(); await sleep(300);

  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e2-shows-control.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nshows-control: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
