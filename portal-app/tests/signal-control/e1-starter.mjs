// The ten original starter effects (tests/signal-control/starter-effects/*.fs, written for Signal Control, CC0): each is imported through
// the real Custom Effects workflow, passes the off-air check, is added to the chain on its own and must CHANGE the picture in both the
// workstation and the projector window, then is taken out again. This is the evidence that GLSL effects really import, render and
// run here; nothing from a third party is involved.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-starter.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const DIR = join(dirname(fileURLToPath(import.meta.url)), 'starter-effects');
const files = readdirSync(DIR).filter((f) => f.endsWith('.fs')).sort();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
try {
  check('there are ten starter effects', files.length === 10, files.join(', '));
  show = await openShow({ ids, name: 'e1-starter', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);
  const switchedOff = [];
  for (const [win, label] of [[page, 'workstation'], [projector, 'projector']]) win.on('console', (m) => { if (/switched off|could not run/i.test(m.text())) switchedOff.push(`${label}: ${m.text().slice(0, 140)}`); });
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await sleep(500);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  // The video is paused so the picture is still: any change measured afterwards is the effect, not the movie moving on.
  await page.getByRole('button', { name: 'Pause', exact: true }).click(); await sleep(1500);
  /** The program picture as 64×36 pixels, and the mean absolute difference between two of them (0 to 255). */
  const pixels = async (win) => { const shot = (await win.getByTestId('program-stage').first().screenshot()).toString('base64'); return page.evaluate(async (b64) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = document.createElement('canvas'); c.width = 64; c.height = 36; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 64, 36); return [...g.getImageData(0, 0, 64, 36).data]; }, shot); };
  const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return s / (a.length / 4) / 3; };

  await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browser').waitFor(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('custom-input').setInputFiles(files.map((f) => ({ name: f, mimeType: 'text/plain', buffer: readFileSync(join(DIR, f)) })));
  await until(async () => (await page.locator('[data-testid^="custom-x-"]').count()) >= 10, 120_000, 500);
  const statuses = await page.locator('[data-testid^="custom-x-"]').evaluateAll((els) => els.map((e) => ({ name: e.querySelector('strong')?.textContent, status: e.dataset.status, text: e.textContent.replace(/\s+/g, ' ').slice(0, 220) })));
  check('all ten pass the off-air check (compile, draw, timing)', statuses.length === 10 && statuses.every((s) => s.status === 'tested'), statuses.filter((s) => s.status !== 'tested').map((s) => `${s.name}: ${s.text}`).join(' | '));
  const ms = statuses.map((s) => Number(/([\d.]+) ms at 1080p/.exec(s.text)?.[1] ?? 0));
  check('every one is timed at 1080p and none is slow (each under 8 ms on this machine)', ms.every((m) => m < 8), ms.join(', '));
  await page.getByTestId('fx-browse').click(); await sleep(300);
  const still = [diff(await pixels(page), await pixels(page)), diff(await pixels(projector), await pixels(projector))];
  check('with the video paused and no effect the picture does not change by itself (the control for the measurements below)', still[0] < 1 && still[1] < 1, still.map((x) => x.toFixed(2)).join(' / '));

  const cards = [];
  for (const s of statuses) cards.push(s.name);
  for (const name of cards.sort()) {
    await page.getByTestId('fx-reset-all').click(); await sleep(700);
    const before = [await pixels(page), await pixels(projector)];
    await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browser').waitFor(); await page.getByTestId('fxb-tab-custom').click();
    const card = page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]', { hasText: name });
    await card.getByRole('button', { name: new RegExp(`^Add ${name}`) }).click();
    const joined = await until(async () => (await passes(page)) === 1 && (await passes(projector)) === 1, 12_000, 150);
    await sleep(1200);
    const after = [await pixels(page), await pixels(projector)];
    const d = [diff(before[0], after[0]), diff(before[1], after[1])];
    check(`${name}: one pass in each window and the picture changes in both (mean change ${d.map((x) => x.toFixed(1)).join(' / ')} of 255)`, joined && d[0] > 1.5 && d[1] > 1.5);
    await page.getByTestId('fx-browse').click(); await sleep(200);
  }
  await page.getByTestId('fx-reset-all').click();
  check('nothing was switched off by a failure in either window', switchedOff.length === 0, switchedOff.join(' | '));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-starter.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nstarter effects: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
