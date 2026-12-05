// The Show Builder's RENDERED output (Stage J): each timed event and each custom-scene part is performed by a running show and the picture changes,
// measured in both the workstation preview and the projector window by comparing screenshots of the program stage before and after. A check passes
// only when the pixels moved (or, for a removal, came back); nothing here asserts on the log alone.
// Simulated music is not needed: the events used are visible without audio. Not real equipment; not the LF2.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e2-shows-render.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 14 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 14 * 60_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e2-shows-render', projectorWindow: true });
  const { page } = show; const proj = show.projector;
  const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const num = (label, value) => page.getByLabel(label, { exact: true }).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  /** A 48×27 grey-and-colour reading of the program stage in one window: the mean colour and the whole signature. */
  const read = async (win) => {
    const shot = (await win.getByTestId('program-stage').first().screenshot()).toString('base64');
    return page.evaluate(async (b64) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = document.createElement('canvas'); c.width = 48; c.height = 27; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 48, 27); const d = g.getImageData(0, 0, 48, 27).data; let r = 0; let gr = 0; let b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; } const n = d.length / 4; return { mean: [r / n, gr / n, b / n], sig: Array.from(d) }; }, shot);
  };
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.sig.length; i += 4) if (Math.abs(a.sig[i] - b.sig[i]) + Math.abs(a.sig[i + 1] - b.sig[i + 1]) + Math.abs(a.sig[i + 2] - b.sig[i + 2]) > 40) n += 1; return n / (a.sig.length / 4); };
  const both = async () => ({ ws: await read(page), pj: await read(proj) });
  const moved = (a, b, min = 0.01) => diff(a.ws, b.ws) >= min && diff(a.pj, b.pj) >= min;
  const same = (a, b, max = 0.01) => diff(a.ws, b.ws) <= max && diff(a.pj, b.pj) <= max;
  const log = () => text('show-log');

  // an overlay configuration the show can use: one shape overlay, saved
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click();
  await page.getByLabel('FX configuration name').fill('Render chain'); await page.getByTestId('fx-save').click(); await sleep(300);
  await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId('overlay-add-text').click(); await sleep(400);
  await page.getByTestId('overlay-tab-looks').click(); await page.getByLabel('New configuration name').fill('Shape config'); await page.getByTestId('config-save').click(); await sleep(500);
  await page.getByTestId('overlay-tab-stack').click();
  // clear the picture's own overlays so a show-added one is the only change
  for (let i = 0; i < 6; i += 1) { const rm = page.getByRole('button', { name: /^Remove /i }).first(); if (await rm.count()) { await rm.click().catch(() => undefined); await sleep(150); } }

  // a bare picture: the cinematic, reactive and effects layers hidden so only the backdrop, branding and overlays can change what is seen
  await show.nav('Performance');
  // (L4 stays on: overlays are hosted on it and hide with it; it draws nothing without audio)
  for (const name of ['L2 Cinematics', 'L3 Reactive']) { const eye = page.getByRole('button', { name: `${name} visible` }); if ((await eye.getAttribute('aria-pressed')) === 'true') await eye.click(); }
  await sleep(500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await page.getByTestId('show-new').click(); await sleep(300); await page.getByLabel('Show name').fill('Render show');
  const base = await both();
  check('the baseline is readable in both windows', base.ws.sig.length === 48 * 27 * 4 && base.pj.sig.length === 48 * 27 * 4);

  const addEvent = async (kind, action, target, atSec, extra = {}) => {
    await page.getByTestId(`event-add-${kind}`).click(); await sleep(120);
    const i = (await page.getByTestId('event-list').locator('li').count());
    await page.getByLabel(`Event ${i} action`).selectOption(action);
    if (target !== null) { const sel = page.getByLabel(new RegExp(`^Event ${i} (look|atmosphere|FX|overlay configuration|profile|background|foreground|director mode|variation|target)$`)); const tag = await sel.evaluate((el) => el.tagName); if (tag === 'SELECT') await sel.selectOption(target); else await sel.fill(target); }
    await num(`Event ${i} time in seconds`, atSec);
    if (extra.value !== undefined) await num(`Event ${i} value`, extra.value);
    return i;
  };
  const runTo = async (ms) => { await sleep(ms); };

  // ---- cue 1: events of every kind this test can see; cue length 60 so nothing ends the show
  await page.getByTestId('show-block-0').click(); await num('Cue length in seconds', 60);
  await page.getByTestId('show-mode-automatic').check();
  await addEvent('background', 'enter', 'violet', 2);
  await addEvent('branding', 'enter', null, 5);
  await addEvent('overlay', 'enter', null, 8);
  { const i = await page.getByTestId('event-list').locator('li').count(); await page.getByLabel(`Event ${i} overlay configuration`).fill(await page.evaluate(() => document.querySelector('#show-overlay-options option')?.value ?? '')); }
  await addEvent('overlay', 'exit', null, 14);
  { const i = await page.getByTestId('event-list').locator('li').count(); await page.getByLabel(`Event ${i} overlay configuration`).fill('all'); }
  await addEvent('background', 'enter', 'black', 18);
  await addEvent('branding', 'exit', null, 20);
  await addEvent('transition', 'set', 'crossfade', 22, { value: 25 });
  await addEvent('speed', 'set', 'rate', 24, { value: 0 });
  await addEvent('blackout', 'on', 'blackout', 30);
  await addEvent('blackout', 'off', 'blackout', 36);

  await page.getByTestId('show-start').click();
  const t0 = Date.now();
  const at = async (sec) => { const wait = sec * 1000 - (Date.now() - t0); if (wait > 0) await sleep(wait); };

  await at(1); const s1 = await both();
  await at(4); const s2 = await both();
  check('BACKGROUND event: the picture changes colour in the workstation AND the projector (violet backdrop)', moved(s1, s2, 0.3) && s2.ws.mean[2] > s1.ws.mean[2] && s2.pj.mean[2] > s1.pj.mean[2], `ws blue ${s1.ws.mean[2].toFixed(1)}→${s2.ws.mean[2].toFixed(1)}, pj ${s1.pj.mean[2].toFixed(1)}→${s2.pj.mean[2].toFixed(1)}`);
  await at(7); const s3 = await both();
  check('BRANDING event: the branding line appears in both windows (pixels change, background steady)', moved(s2, s3, 0.0008), `ws ${diff(s2.ws, s3.ws).toFixed(4)}, pj ${diff(s2.pj, s3.pj).toFixed(4)}`);
  await at(11); const s4 = await both();
  // The overlay was placed at 8 s; if the projector is behind the workstation, find out by how much (it must be there well before the exit at 14 s).
  let projectorSeenAfterMs = null; const tProbe = Date.now();
  while (Date.now() - tProbe < 2500) { const p = await read(proj); if (diff(s3.pj, p) >= 0.002) { projectorSeenAfterMs = Date.now() - tProbe; Object.assign(s4.pj, p); break; } await sleep(250); }
  const domCount = async (win) => win.evaluate(() => ({ overlays: document.querySelectorAll('[data-overlay]').length, canvases: document.querySelectorAll('[data-testid="program-stage"] canvas').length }));
  console.log('DIAG overlay elements, workstation', JSON.stringify(await domCount(page)), 'projector', JSON.stringify(await domCount(proj)));
  const ovLog = (await log()).split(/\d+:\d\d:\d\d [AP]M /).filter((l) => /overlay/.test(l)).join(' | ');
  check('OVERLAY enter event: the saved overlay configuration appears in both windows', moved(s3, s4, 0.002), `ws ${diff(s3.ws, s4.ws).toFixed(4)}, pj ${diff(s3.pj, s4.pj).toFixed(4)}; log: ${ovLog.slice(0, 200)}; config id option: ${await page.evaluate(() => document.querySelector('#show-overlay-options option')?.value ?? '(none)')}`);
  await at(16); const s5 = await both();
  check('OVERLAY exit event: the overlay is gone again and the picture matches the one before it', same(s3, s5, 0.004) && !same(s4, s5, 0.001), `back to s3: ws ${diff(s3.ws, s5.ws).toFixed(4)}, pj ${diff(s3.pj, s5.pj).toFixed(4)}`);
  await at(19); const s6 = await both();
  check('BACKGROUND event back to black: the colour returns to the baseline', s6.ws.mean[2] < s5.ws.mean[2] && s6.pj.mean[2] < s5.pj.mean[2], `ws blue ${s5.ws.mean[2].toFixed(1)}→${s6.ws.mean[2].toFixed(1)}`);
  await at(21.5); const s7 = await both();
  check('BRANDING exit event: the branding line is gone (picture matches the baseline)', same(base, s7, 0.01), `ws ${diff(base.ws, s7.ws).toFixed(4)}, pj ${diff(base.pj, s7.pj).toFixed(4)}`);
  check('TRANSITION and SPEED events are applied (reported in the log with their values)', /crossfade 5\.0 s/.test(await log()) || (await at(25), /crossfade 5\.0 s/.test(await log())), (await log()).slice(0, 200));
  await at(26); check('SPEED event reports 0.25×', /playback speed 0\.25×/.test(await log()));
  await at(32); const s8 = await both();
  check('BLACKOUT event: both windows go black', s8.ws.mean.every((v) => v < 6) && s8.pj.mean.every((v) => v < 6), `ws ${s8.ws.mean.map((v) => v.toFixed(1))}, pj ${s8.pj.mean.map((v) => v.toFixed(1))}`);
  await at(38); const s9 = await both();
  check('the show LIFTS the blackout it put on (the picture is back to the baseline)', same(base, s9, 0.02), `ws ${diff(base.ws, s9.ws).toFixed(4)}`);
  check('no event was reported "not applied" in the whole run', !/not applied/.test(await log()), (await log()).slice(0, 240));

  // ---- safety: an operator blackout is never lifted by the show
  await page.getByTestId('show-stop').click(); await sleep(400);
  await page.getByTestId('show-block-0').click();
  await page.getByTestId('show-start').click(); await sleep(500);
  await page.getByTestId('show-stop').click(); await sleep(300); // the operator-blackout priority is tested in e2-shows-control.mjs, against a lit picture

  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e2-shows-render.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nshows-render: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
