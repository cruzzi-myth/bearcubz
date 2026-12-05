// WebGL2 START-UP FAILURE AND RECOVERY, in the real app. A WebGL2 context can fail to be created for a moment (the GPU process resetting, too many contexts, a
// display change). RC2 remembered that single failure for as long as the window lived ("WebGL2 unavailable" until a reload). This test blocks the creation of WebGL2
// contexts, turns an effect on, checks the window reports it, lifts the block and checks the effect starts by itself. SC_EXPECT_RECOVERY=0 on RC2 shows the old behaviour.
//   SC_BASE SC_SHOW_FOLDER SC_LIBRARY SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-webgl-recovery.mjs
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
const { work } = env(); const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const EXPECT = process.env.SC_EXPECT_RECOVERY !== '0';
const { ids, cleanup } = await identities(work); let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL did not finish within 6 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 360_000); watchdog.unref?.();
const BLOCK = () => { window.__glBlock = true; const orig = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { if (window.__glBlock && type === 'webgl2') return null; return orig.call(this, type, ...rest); }; };
try {
  show = await openShow({ ids, name: 'e1-webgl-recovery', projectorWindow: true, initScripts: [BLOCK] });
  const { page, projector } = show;
  const state = (target) => target.evaluate(() => { const c = document.querySelector('[data-testid="fx-canvas"]'); return { unavailable: c?.dataset.unavailable ?? 'none', passes: Number((c?.dataset.resources ?? '').split('/')[0] ? 1 : 0), res: c?.dataset.resources ?? '' }; });
  await show.nav('Performance'); await page.getByRole('button', { name: 'Pause', exact: true }).click().catch(() => undefined); await sleep(1000);
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-rack').waitFor();
  await page.getByTestId('fx-add').selectOption('lq-flow');
  const failed = await until(async () => (await state(projector)).unavailable === 'yes', 15_000, 300);
  check('with WebGL2 context creation blocked, the window reports effects as unavailable (the picture stays plain)', failed, JSON.stringify(await state(projector)));
  const t0 = Date.now(); await page.evaluate(() => { window.__glBlock = false; }); await projector.evaluate(() => { window.__glBlock = false; });
  const back = await until(async () => (await state(projector)).unavailable === 'no', 40_000, 500);
  check(EXPECT ? 'when context creation works again, the effect starts BY ITSELF (no reload)' : 'RC2 behaviour for comparison: it stays unavailable until reload', EXPECT ? back : !back, `${back ? `${Date.now() - t0} ms` : 'still unavailable after 40 s'}; ${JSON.stringify(await state(projector))}`);
  if (EXPECT) { await sleep(1500); const s = await state(projector); check('the effect is really drawing (resources allocated)', /^\d+\/\d+\//.test(s.res) && Number(s.res.split('/')[0]) > 0, s.res); }
  await until(async () => (await page.evaluate(() => [...document.querySelectorAll('[data-testid="fx-canvas"]')].every((c) => c.dataset.unavailable === 'no'))), 30_000, 500).catch(() => false);
  // ---- rendering-profile switching: the stage canvases must keep their WebGL2 context (the cause found in RC2: the draw loop restarted and lost it)
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await show.nav('Performance'); await sleep(800);
  const stageNow = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="fx-canvas"]')].map((c) => c.dataset.unavailable ?? 'none'));
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-rack').waitFor();
  const seen = [];
  for (const key of ['performance', 'ultra', 'balanced']) {
    await page.getByTestId(`workload-${key}`).check().catch(async () => { await page.getByLabel(new RegExp(`${key} workload`, 'i')).check(); });
    await sleep(1800); seen.push(`${key}: main ${JSON.stringify(await stageNow())} projector ${JSON.stringify(await state(projector))}`);
  }
  for (const h of ['360', '720', '540']) { await page.getByLabel('Workstation preview resolution').selectOption(h).catch(() => undefined); await sleep(1500); seen.push(`preview ${h}: ${JSON.stringify(await stageNow())}`); }
  const okAll = seen.every((l) => !/"yes"|unavailable":"yes"/.test(l));
  check('switching the rendering profile (Performance, Ultra, Balanced) and the preview resolution never makes effects unavailable', okAll, seen.join(' | ').slice(0, 400));
  await show.nav('Performance'); await sleep(1200);
  check('the effect is still drawing on the projector after all those switches', (await state(projector)).unavailable === 'no' && /^\d+\/\d+\//.test((await state(projector)).res) && Number((await state(projector)).res.split('/')[0]) > 0, JSON.stringify(await state(projector)));
  const errs = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e)); check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / ')); }
finally { await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); }
const failedN = results.filter((r) => !r.ok); console.log(`\nwebgl recovery: ${results.length - failedN.length}/${results.length} passed`); process.exit(failedN.length ? 1 : 0);
