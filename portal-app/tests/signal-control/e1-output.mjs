// Projector output settings in the real app, two windows: placement (fit, fill, stretch, shift, zoom), light trim (brightness, contrast, gamma,
// colour temperature), alignment patterns drawn on the projector window only, the safe-area guide, the pattern that never survives a restart,
// the projector window carrying no controls, and recovery when the projector window is closed and reopened (the settings come back with it).
// Nothing here says anything about a real projector, display or the LF2.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-output.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 8 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 480_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-output', projectorWindow: true });
  const { page } = show;
  let proj = show.projector;
  await show.take('002'); await sleep(2000);
  const setRange = (label, value) => page.locator(`input[aria-label="${label}"]`).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const frame = () => proj.getByTestId('sc-output-frame').evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, filter: getComputedStyle(el).filter, win: [window.innerWidth, window.innerHeight] }; });
  await show.nav('Engine'); await page.getByTestId('engine-tab-output').click();

  const before = await frame();
  check('at the defaults the projector frame is the usual 16:9 picture, untouched (no filter)', Math.abs(before.w / before.h - 16 / 9) < 0.02 && before.filter === 'none', JSON.stringify(before));
  check('the projector window has no operator controls (no buttons, inputs or selects)', (await proj.locator('button, input, select, textarea').count()) === 0);
  check('the panel reports the projector window as connected, with its size', await until(async () => /connected/.test(await page.getByTestId('output-state').innerText()) && /\d+×\d+/.test(await page.getByTestId('output-size').innerText()), 15_000, 300), `${await page.getByTestId('output-state').innerText()} | ${await page.getByTestId('output-size').innerText()}`);

  // placement
  await page.getByTestId('output-fit-stretch').check(); await sleep(500);
  const st = await frame();
  check('Stretch fills the whole window', Math.abs(st.w - st.win[0]) < 2 && Math.abs(st.h - st.win[1]) < 2, JSON.stringify(st));
  await page.getByTestId('output-fit-fill').check(); await sleep(500);
  const fl = await frame();
  check('Fill covers the window and keeps the 16:9 shape (so it crops)', fl.w >= fl.win[0] - 2 && fl.h >= fl.win[1] - 2 && Math.abs(fl.w / fl.h - 16 / 9) < 0.03, JSON.stringify(fl));
  await page.getByTestId('output-fit-fit').check(); await setRange('Zoom', 0.5); await setRange('Shift sideways', 10); await sleep(500);
  const zs = await frame();
  check('Zoom 50% and a 10% shift place the picture at half size, moved right', Math.abs(zs.w - zs.win[0] * 0.5) < zs.win[0] * 0.05 && zs.x > (zs.win[0] - zs.w) / 2 + zs.win[0] * 0.08, JSON.stringify(zs));

  // MISMATCHED shapes: windows that are not 16:9 (a 16:10 projector, 4:3, a square, a tall one), each mode checked against the exact expected rectangle
  const resetIfNeeded = async () => { if (await page.getByTestId('output-reset').isEnabled()) await page.getByTestId('output-reset').click(); await sleep(300); };
  await resetIfNeeded();
  const expectRect = (win, mode) => { const a = 16 / 9; const wa = win.w / win.h; let w = win.w; let h = win.h; if (mode === 'fit') { if (wa > a) w = win.h * a; else h = win.w / a; } else if (mode === 'fill') { if (wa > a) h = win.w / a; else w = win.h * a; } return { x: (win.w - w) / 2, y: (win.h - h) / 2, w, h }; };
  for (const win of [{ w: 1920, h: 1200, name: '16:10' }, { w: 1024, h: 768, name: '4:3' }, { w: 900, h: 900, name: 'square' }, { w: 700, h: 1100, name: 'tall' }, { w: 2560, h: 1080, name: '21:9' }]) {
    await proj.setViewportSize({ width: win.w, height: win.h }); await sleep(500);
    for (const mode of ['fit', 'fill', 'stretch']) {
      await page.getByTestId(`output-fit-${mode}`).check(); await sleep(450);
      const f = await frame(); const want = expectRect(win, mode);
      const close = Math.abs(f.x - want.x) < 3 && Math.abs(f.y - want.y) < 3 && Math.abs(f.w - want.w) < 3 && Math.abs(f.h - want.h) < 3;
      check(`a ${win.name} window (${win.w}×${win.h}), ${mode}: the picture is placed exactly (${want.w.toFixed(0)}×${want.h.toFixed(0)} at ${want.x.toFixed(0)}, ${want.y.toFixed(0)})${mode === 'fill' && (want.w > win.w + 1 || want.h > win.h + 1) ? ', cropped' : ''}${mode === 'stretch' ? ', distorted by design' : ''}`, close, `got ${f.w.toFixed(0)}×${f.h.toFixed(0)} at ${f.x.toFixed(0)}, ${f.y.toFixed(0)}`);
    }
  }
  check('in a mismatched window "fit" keeps the 16:9 shape and shows the whole picture (no cropping, no distortion)', await (async () => { await proj.setViewportSize({ width: 1024, height: 768 }); await page.getByTestId('output-fit-fit').check(); await sleep(450); const f = await frame(); return Math.abs(f.w / f.h - 16 / 9) < 0.02 && f.w <= 1025 && f.h <= 769; })());
  await proj.setViewportSize({ width: 1920, height: 1080 }); await resetIfNeeded(); await sleep(300);

  // light trim
  await resetIfNeeded();
  const back = await frame();
  check('Reset to defaults returns the frame and removes the filter', Math.abs(back.w - before.w) < 2 && back.filter === 'none', JSON.stringify(back));
  await setRange('Output brightness', 0.7); await setRange('Output contrast', 1.2); await sleep(500);
  check('brightness and contrast reach the projector as a filter', /brightness\(0\.7/.test((await frame()).filter) && /contrast\(1\.2/.test((await frame()).filter), (await frame()).filter);
  await setRange('Output colour temperature', 4000); await setRange('Output gamma', 1.4); await sleep(500);
  check('colour temperature and gamma reach the projector through a colour filter', /url\(/.test((await frame()).filter) && (await proj.locator('#sc-out-trim feColorMatrix').count()) === 1 && (await proj.locator('#sc-out-trim feFuncR').count()) === 1);
  await page.getByTestId('output-reset').click();

  // patterns
  await page.getByTestId('output-pattern-grid').click(); await sleep(500);
  check('a grid pattern is drawn on the projector, and the workstation warns that it is showing', (await proj.getByTestId('sc-output-pattern').count()) === 1 && /showing on the projector/.test(await page.getByTestId('output-pattern-warning').innerText()));
  check('the pattern is not drawn on the workstation’s own preview', (await page.getByTestId('sc-output-pattern').count()) === 0);
  await setRange('Safe area', 8); await sleep(400);
  check('the safe-area guide is drawn with the pattern', (await proj.locator('[data-testid="sc-output-pattern"] rect[stroke-dasharray]').count()) === 1);
  await page.getByTestId('output-pattern-bars').click(); await sleep(400);
  check('colour bars draw eight bars', (await proj.locator('[data-testid="sc-output-pattern"] rect[fill]').count()) >= 8);
  await page.getByTestId('output-pattern-off').first().click(); await sleep(400);
  check('switching the pattern off clears the projector', (await proj.getByTestId('sc-output-pattern').count()) === 0 && (await page.getByTestId('output-pattern-warning').count()) === 0);
  await page.getByTestId('output-pattern-crosshair').click(); await sleep(300);

  // recovery: close and reopen the projector window; the trim comes back, the pattern is still on (the workstation did not restart)
  await setRange('Output brightness', 0.8); await sleep(300);
  await proj.close(); await sleep(1500);
  check('with the projector window closed the panel says it is not open and the workstation carries on', await until(async () => /not open|not responding/.test(await page.getByTestId('output-state').innerText()), 15_000, 300));
  await show.openProjector(); proj = show.projector; await sleep(2500);
  check('a reopened projector window gets the saved trim back', /brightness\(0\.8/.test((await frame()).filter), (await frame()).filter);
  check('and the test pattern that was on', (await proj.getByTestId('sc-output-pattern').count()) === 1);

  // a pattern never survives a restart of the workstation
  await page.reload(); await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-output').click(); await sleep(800);
  check('after a restart no pattern is showing, and the trim is remembered', (await page.getByTestId('output-pattern-warning').count()) === 0 && (await proj.getByTestId('sc-output-pattern').count()) === 0 && Math.abs(Number(await page.locator('input[aria-label="Output brightness"]').inputValue()) - 0.8) < 0.011);
  await page.getByTestId('output-find-displays').click(); await sleep(1200);
  check('Find displays answers (a list, or a plain reason) and never claims more', (await page.getByTestId('output-displays').count()) === 1 || /cannot list displays|not allowed/.test(await page.getByTestId('output-note').innerText().catch(() => '')), await page.getByTestId('output-note').innerText().catch(() => 'a list'));
  await page.getByTestId('output-reset').click();
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-output.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nprojector output: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
