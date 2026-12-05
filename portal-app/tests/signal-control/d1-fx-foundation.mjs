// Stage D.1 in the application itself: the FX Rack with added, copied and held effects, judged in the workstation and
// the projector, with persistence, per-preset chains, files, emergency bypass, GPU buffers and playback under load.
//   node --env-file=<.env.integration> tests/signal-control/d1-fx-foundation.mjs   (SC_BASE: the build under test)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { EFFECTS } from '../../src/features/signal-control/fx/registry.ts';
import { defaultRack } from '../../src/features/signal-control/fx/rack.ts';

const { work } = env();
let passed = 0; let failed = 0; const measures = {};
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const { ids, cleanup } = await identities(work);
let show = null;
try {
  show = await openShow({ ids, name: 'd1' });
  const { page, projector } = show;
  const consoleErrors = [];
  for (const [label, target] of [['workstation', page], ['projector', projector]]) target.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push(`${label}: ${m.text().slice(0, 160)}`); });
  const rackTab = async () => { await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-rack').waitFor(); };
  const canvas = (target) => target.evaluate(() => { const c = document.querySelector('[data-testid="fx-canvas"]'); const [textures, framebuffers, programs, compiling, instances, bytes] = (c?.dataset.resources ?? '').split('/').map(Number); return { passes: Number(c?.dataset.passes ?? -1), active: c?.dataset.active, failed: c?.dataset.failed ?? '', textures, framebuffers, programs, compiling, instances, bytes }; });
  const passesBecome = (target, n, timeout = 8000) => until(async () => (await canvas(target)).passes === n, timeout, 100);
  const rows = () => page.locator('[data-testid="fx-rack"] ol.sc-fx__list > li');
  const row = (key) => page.getByTestId(`fx-${key}`);
  const picture = async () => (await projector.screenshot()).toString('base64');
  const change = (a, b) => page.evaluate(async ([x, y]) => {
    const read = async (d) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${d}`)).blob()); const c = new OffscreenCanvas(192, 108); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 192, 108); return g.getImageData(0, 0, 192, 108).data; };
    const [p, q] = [await read(x), await read(y)]; let total = 0; for (let i = 0; i < p.length; i += 4) total += Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]);
    return Math.round((total / (192 * 108 * 3)) * 100) / 100;
  }, [a, b]);
  const keyX = async () => { await page.locator('.sc-header__title').click(); await page.keyboard.press('x'); };

  await rackTab();
  check(`the rack starts as before: ${EFFECTS.length} core effects and no copies`, (await rows().count()) === EFFECTS.length, await rows().count());
  const offered = await page.getByTestId('fx-add').locator('option').allInnerTexts();
  check('the ten Liquid Dynamics effects are offered under their collection', offered.length === 33 && (await page.getByTestId('fx-add').locator('optgroup[label="Liquid Dynamics"] option').count()) === 10 && (await page.getByTestId('fx-add').locator('optgroup[label="Signal Corruption"] option').count()) === 10 && (await page.getByTestId('fx-add').locator('optgroup[label="Atmosphere Studio"] option').count()) === 12, offered.length);
  await until(async () => (await canvas(projector)).passes === 0, 8000);
  await show.nav('Performance'); await page.getByRole('button', { name: 'Pause', exact: true }).click(); await sleep(1500);
  const plain = await picture();

  await rackTab();
  await page.getByTestId('fx-add').selectOption('lq-flow');
  check('an added effect gets its own row, switched on', (await row('lq-flow').count()) === 1 && await row('lq-flow').getByLabel('Enable Flowing displacement', { exact: true }).isChecked());
  check('…and draws on the projector', await passesBecome(projector, 1), JSON.stringify(await canvas(projector)));
  await sleep(600);
  const flowed = await picture();
  const flowChange = await change(plain, flowed);
  check('…visibly changing the projected picture', flowChange > 2, flowChange);

  await page.getByRole('button', { name: 'Duplicate Flowing displacement', exact: true }).click();
  check('Duplicate makes a second, separately named instance directly after the first', (await row('lq-flow~2').count()) === 1 && (await rows().evaluateAll((list) => { const k = list.map((l) => l.dataset.testid); return k.indexOf('fx-lq-flow~2') === k.indexOf('fx-lq-flow') + 1; })));
  check('both instances run', await passesBecome(projector, 2), JSON.stringify(await canvas(projector)));
  await row('lq-flow~2').locator('button.sc-fx__name').click();
  await page.getByLabel('Flowing displacement 2 blend mode', { exact: true }).selectOption('screen');
  await sleep(700);
  const screened = await picture();
  check('a blend mode on the copy changes the picture', (await change(flowed, screened)) > 2, await change(flowed, screened));
  check('the first instance keeps its own settings', (await row('lq-flow').locator('small').innerText()).includes('screen') === false);

  // ---------------------------------------------------------------- hold to activate, and emergency bypass
  await page.getByLabel('Flowing displacement 2 activation', { exact: true }).selectOption('hold');
  check('an armed hold effect does not draw until held', await passesBecome(projector, 1));
  const hold = page.getByRole('button', { name: 'Hold Flowing displacement 2', exact: true });
  await hold.hover(); await page.mouse.down();
  check('holding the button runs it on the projector', await passesBecome(projector, 2, 3000));
  await page.mouse.up();
  check('letting go stops it', await passesBecome(projector, 1, 3000));
  await hold.hover(); await page.mouse.down();
  await passesBecome(projector, 2, 3000);
  const began = Date.now();
  await page.keyboard.press('x');
  const bypassed = await until(async () => { const c = await canvas(projector); return c.active === 'off' && c.passes === 0; }, 3000, 20);
  measures.bypassMs = Date.now() - began;
  check('X while holding returns the projector to the plain video at once', bypassed, `${measures.bypassMs} ms including polling`);
  await sleep(700);
  check('…which matches the plain picture', (await change(plain, await picture())) < 1.5, await change(plain, await picture()));
  await page.mouse.up();
  await keyX();
  check('restoring afterwards does not bring the held effect back by itself', await passesBecome(projector, 1, 4000) && !(await passesBecome(projector, 2, 1500)));

  // ---------------------------------------------------------------- smooth attack and release, seen on the projector
  await page.getByLabel('Flowing displacement 2 attack', { exact: true }).fill('2000');
  await page.getByLabel('Flowing displacement 2 release', { exact: true }).fill('2000');
  await sleep(400);
  const levels = [];
  await hold.hover(); await page.mouse.down();
  for (let n = 0; n < 6; n += 1) { await sleep(450); levels.push(await change(flowed, await picture())); }
  await page.mouse.up();
  measures.attackSeries = levels;
  check('with a two-second attack the held effect arrives gradually', levels[0] < levels.at(-1) * 0.75 && levels.at(-1) > 2, levels.join(' → '));
  const releasing = (await sleep(700), await canvas(projector)).passes;
  check('with a two-second release it is still fading after letting go, then gone', releasing === 2 && await passesBecome(projector, 1, 4000), releasing);

  // ---------------------------------------------------------------- persistence
  await page.getByRole('button', { name: 'Reset Flowing displacement 2', exact: true }).click();
  await page.getByLabel('Flowing displacement 2 blend mode', { exact: true }).selectOption('difference');
  await row('lq-flow~2').getByLabel('Enable Flowing displacement 2', { exact: true }).check();
  await page.reload();
  await page.getByTestId('fx-rack').waitFor({ timeout: 60_000 });
  await row('lq-flow~2').locator('button.sc-fx__name').click();
  check('after a reload the copy, its blend mode and its switch are still there', (await page.getByLabel('Flowing displacement 2 blend mode', { exact: true }).inputValue()) === 'difference' && await row('lq-flow~2').getByLabel('Enable Flowing displacement 2', { exact: true }).isChecked() && (await rows().count()) === EFFECTS.length + 2, await rows().count());

  await page.getByLabel('FX configuration name').fill('d1 look');
  await page.getByTestId('fx-save').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('fx-export').click()]);
  const exported = join(work, 'd1-export.json'); await download.saveAs(exported);
  const file = JSON.parse(readFileSync(exported, 'utf8'));
  check('an exported chain holds the copy and its blend mode', file.effects.some((e) => e.uid === 'lq-flow~2' && e.blend === 'difference'));
  await page.getByTestId('fx-reset-all').click();
  check('Reset chain returns to the starting setup', await until(async () => (await rows().count()) === EFFECTS.length, 5000));
  await page.getByLabel('Load a saved FX configuration').selectOption('d1 look');
  check('the saved configuration brings the instances back', await until(async () => (await row('lq-flow~2').count()) === 1, 5000));
  await page.getByTestId('fx-reset-all').click();
  await until(async () => (await rows().count()) === EFFECTS.length, 5000);
  await page.getByTestId('fx-import').setInputFiles(exported);
  check('importing the exported file restores them too', await until(async () => (await row('lq-flow~2').count()) === 1, 5000));
  // A file in the format from before Stage D: the 21 effects, none of the new fields.
  const old = defaultRack(); old.effects.find((e) => e.id === 'kaleidoscope').enabled = true;
  const oldPath = join(work, 'd1-old-format.json'); writeFileSync(oldPath, JSON.stringify({ kind: 'signal-control.fx-rack', schema: 1, name: 'old', effects: old.effects }));
  await page.getByTestId('fx-import').setInputFiles(oldPath);
  check('a chain saved before Stage D imports as it was', await until(async () => (await rows().count()) === EFFECTS.length && await row('kaleidoscope').getByLabel('Enable Kaleidoscope', { exact: true }).isChecked(), 5000));
  check('…and runs', await passesBecome(projector, 1));

  // ---------------------------------------------------------------- a preset's own chain
  await page.getByTestId('fx-reset-all').click(); await sleep(500);
  await page.getByLabel('Live preset uses its own FX chain').check();
  await page.getByTestId('fx-add').selectOption('lq-tension');
  await passesBecome(projector, 1);
  await show.take('002'); await sleep(3000);
  const away = await canvas(projector);
  await rackTab();
  check('another preset does not get this preset’s own chain', (await row('lq-tension').count()) === 0 && away.passes === 0, JSON.stringify(away));
  await show.take('001'); await sleep(3000);
  const home = await passesBecome(projector, 1);
  await rackTab();
  check('coming back restores it', home && (await row('lq-tension').count()) === 1);
  await page.getByLabel('Live preset uses its own FX chain').uncheck(); await sleep(500);

  // ---------------------------------------------------------------- every collection effect in the app, and GPU buffers
  await page.getByTestId('fx-reset-all').click(); await sleep(6500);
  const rest = await canvas(projector);
  const collection = ['lq-refraction', 'lq-flow', 'lq-tension', 'lq-chrome', 'lq-turbulence', 'lq-underwater', 'lq-morph', 'lq-viscous', 'lq-feedback', 'lq-audiofluid'];
  // The reload above resumed playback by itself; only a paused show has a Play button.
  await show.nav('Performance');
  if (await page.getByRole('button', { name: 'Play', exact: true }).count()) await page.getByRole('button', { name: 'Play', exact: true }).click();
  await rackTab();
  const ran = [];
  for (const id of collection) {
    await page.getByTestId('fx-add').selectOption(id);
    const ok = await passesBecome(projector, 1, 10_000);
    await sleep(900);
    const c = await canvas(projector);
    ran.push([id, ok === true || Boolean(ok), c.failed]);
    await page.getByTestId('fx-reset-all').click(); await passesBecome(projector, 0, 5000);
  }
  check('all ten Liquid Dynamics effects run on the projector with none failing', ran.every(([, ok, bad]) => ok && !bad), JSON.stringify(ran.filter(([, ok, bad]) => !ok || bad)));
  await sleep(6500);
  const afterAll = await canvas(projector);
  check('after all of them are removed, the projector holds no more GPU buffers than before', afterAll.textures <= rest.textures && afterAll.instances === 0 && afterAll.compiling === 0, JSON.stringify({ before: rest, after: afterAll }));

  // ---------------------------------------------------------------- playback with three of them
  for (const id of ['lq-refraction', 'lq-underwater', 'lq-viscous']) await page.getByTestId('fx-add').selectOption(id);
  await show.nav('Performance');
  await passesBecome(projector, 3, 10_000);
  await sleep(4000);
  const speed = (target) => target.evaluate(() => new Promise((done) => {
    const video = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].find((v) => v.style.zIndex === '2');
    const q0 = video.getVideoPlaybackQuality(); let first = null; let last = null; let drawn = 0; let worst = 0; let before = performance.now(); const began = before; let stop = false;
    const frame = (_n, meta) => { if (stop) return; if (last) worst = Math.max(worst, (meta.expectedDisplayTime - last.at) / Math.max(1, meta.presentedFrames - last.n)); last = { at: meta.expectedDisplayTime, n: meta.presentedFrames }; first ??= last; video.requestVideoFrameCallback(frame); };
    video.requestVideoFrameCallback(frame);
    const loop = (now) => { if (stop) return; drawn += 1; before = now; requestAnimationFrame(loop); }; requestAnimationFrame(loop);
    setTimeout(() => { stop = true; const q1 = video.getVideoPlaybackQuality(); done({ videoFps: Math.round(((last.n - first.n) / (last.at - first.at)) * 10000) / 10, worstVideoFrameMs: Math.round(worst), dropped: q1.droppedVideoFrames - q0.droppedVideoFrames, decoded: q1.totalVideoFrames - q0.totalVideoFrames, drawFps: Math.round(drawn / ((performance.now() - began) / 1000)), budget: Number(document.querySelector('[data-testid="fx-canvas"]').dataset.level) }); }, 20_000);
  }));
  const [host, out] = await Promise.all([speed(page), speed(projector)]);
  measures.threeEffects = { workstation: host, projector: out, resources: await canvas(projector) };
  console.log('three Liquid Dynamics effects, 20 s:', JSON.stringify(measures.threeEffects));
  check('with three of them the projector keeps the video at 29 fps or better, drops under 1%, and quality stays at full', out.videoFps >= 29 && out.dropped <= out.decoded * 0.01 && out.budget === 0, JSON.stringify(out));
  check('no page or console errors', !show.pageErrors.length && !consoleErrors.length, [...show.pageErrors, ...consoleErrors].slice(0, 3).join(' | '));
} catch (error) {
  check('the checks ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
  await show?.page.screenshot({ path: join(work, 'd1-failure.png') }).catch(() => undefined);
  process.exitCode = 1;
} finally {
  await show?.close();
  await cleanup();
  writeFileSync(join(work, 'd1-fx-foundation.json'), JSON.stringify({ passed, failed, measures }, null, 1));
}
console.log(`stage D.1 in the application: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : process.exitCode ?? 0);
