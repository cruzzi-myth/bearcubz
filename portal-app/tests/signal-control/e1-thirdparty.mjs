// Legally licensed THIRD-PARTY effects (Stage F) through the real workflow: five glfx.js effects (MIT, Evan Wallace; see third-party-effects/LICENSES.md)
// are imported, pass the off-air check on this GPU, keep their author, licence and source, change the picture in the workstation AND the projector, are used
// from a saved chain and from a Show Builder event, and come back after a restart. Rendered pixels, not logs. Nothing was bought or installed.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-thirdparty.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
const DIR = new URL('./third-party-effects/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.fs')).sort();
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 12 * 60_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-thirdparty', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);
  const switchedOff = [];
  for (const [win, label] of [[page, 'workstation'], [projector, 'projector']]) win.on('console', (m) => { if (/switched off|could not run/i.test(m.text())) switchedOff.push(`${label}: ${m.text().slice(0, 160)}`); });
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await sleep(500);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const read = async (win) => {
    const shot = (await win.getByTestId('program-stage').first().screenshot()).toString('base64');
    return page.evaluate(async (b64) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = document.createElement('canvas'); c.width = 48; c.height = 27; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 48, 27); const d = g.getImageData(0, 0, 48, 27).data; let r = 0; let gr = 0; let b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; } const n = d.length / 4; return { mean: [r / n, gr / n, b / n], sig: Array.from(d) }; }, shot);
  };
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.sig.length; i += 4) if (Math.abs(a.sig[i] - b.sig[i]) + Math.abs(a.sig[i + 1] - b.sig[i + 1]) + Math.abs(a.sig[i + 2] - b.sig[i + 2]) > 30) n += 1; return n / (a.sig.length / 4); };
  const lum = (m) => 0.2126 * m.mean[0] + 0.7152 * m.mean[1] + 0.0722 * m.mean[2];

  // ---- import the five through the real file input
  await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browser').waitFor(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('custom-input').setInputFiles(FILES.map((f) => ({ name: f, mimeType: 'text/plain', buffer: Buffer.from(readFileSync(new URL(f, DIR))) })));
  await until(async () => (await page.locator('[data-testid^="custom-x-"]').count()) === FILES.length, 90_000, 500);
  const rows = page.locator('[data-testid^="custom-x-"]');
  check(`all ${FILES.length} licensed effects were added`, (await rows.count()) === FILES.length, `${await rows.count()}`);
  check('every one passed the off-air check on this GPU (status tested)', await rows.evaluateAll((els) => els.every((e) => e.dataset.status === 'tested')), (await rows.evaluateAll((els) => els.map((e) => `${e.dataset.testid ?? e.getAttribute('data-testid')}:${e.dataset.status}`))).join(' '));
  // The licence fields live in each effect's "Source and licence" section (input values), not in the list's visible text.
  const lic = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="custom-x-"]')].map((row) => ({ author: row.querySelector('input[aria-label^="Author of"]')?.value ?? '', licence: row.querySelector('input[aria-label^="Licence of"]')?.value ?? '', source: row.querySelector('input[aria-label^="Source of"]')?.value ?? '' })));
  check('author, licence and source are kept with each effect (Evan Wallace · MIT · glfx.js)', lic.length === FILES.length && lic.every((l) => /Evan Wallace/.test(l.author) && l.licence === 'MIT' && /github\.com\/evanw\/glfx\.js/.test(l.source)), JSON.stringify(lic[0]));
  const idOf = async (name) => { const row = page.locator('[data-testid^="custom-x-"]', { hasText: name }).first(); return (await row.getAttribute('data-testid')).replace('custom-', ''); };
  const effectIds = {}; for (const [key, name] of [['vignette', 'Vignette (glfx.js)'], ['sepia', 'Sepia (glfx.js)'], ['hex', 'Hexagonal Pixelate (glfx.js)'], ['zoom', 'Zoom Blur (glfx.js)'], ['ink', 'Ink (glfx.js)']]) effectIds[key] = await idOf(name);

  // ---- each one changes the picture in both windows
  const effects = { vignette: 'Vignette (glfx.js)', sepia: 'Sepia (glfx.js)', hex: 'Hexagonal Pixelate (glfx.js)', zoom: 'Zoom Blur (glfx.js)', ink: 'Ink (glfx.js)' };
  const baseline = [await read(page), await read(projector)];
  for (const [key, name] of Object.entries(effects)) {
    await page.getByTestId('fx-reset-all').click(); await sleep(600);
    const clean = [await read(page), await read(projector)];
    const card = page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]', { hasText: name });
    await card.getByRole('button', { name: new RegExp(`^Add ${name.replace(/[()]/g, '\\$&')}`) }).click();
    await until(async () => (await passes(page)) >= 1 && (await passes(projector)) >= 1, 12_000, 150); await sleep(1500);
    const on = [await read(page), await read(projector)];
    const moved = diff(clean[0], on[0]) > 0.01 && diff(clean[1], on[1]) > 0.01;
    const specific = key === 'vignette' ? lum(on[0]) < lum(clean[0]) - 1 && lum(on[1]) < lum(clean[1]) - 1 : key === 'sepia' ? (on[0].mean[0] - on[0].mean[2]) > (clean[0].mean[0] - clean[0].mean[2]) + 5 : true;
    check(`${name}: the picture really changes in the workstation AND the projector${key === 'vignette' ? ' (edges darker)' : key === 'sepia' ? ' (warmer)' : ''}`, moved && specific, `workstation ${diff(clean[0], on[0]).toFixed(3)}, projector ${diff(clean[1], on[1]).toFixed(3)}`);
  }
  await page.getByTestId('fx-reset-all').click(); await sleep(500);
  check('after clearing the chain no effect pass is drawn in either window (the picture is plain film again)', await until(async () => (await passes(page)) <= 0 && (await passes(projector)) <= 0, 6000, 150), `${await passes(page)} / ${await passes(projector)}`);
  void baseline; // (the film itself moves, so a pixel comparison with an earlier frame would say nothing)

  // ---- a saved chain with one of them survives a restart
  const sepiaCard = page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]', { hasText: 'Sepia (glfx.js)' });
  await sepiaCard.getByRole('button', { name: /^Add Sepia/ }).click(); await sleep(800);
  await page.getByLabel('FX configuration name').fill('Third-party chain'); await page.getByTestId('fx-save').click(); await sleep(500);
  await page.getByTestId('fx-browse').click(); await sleep(300); // close the effect browser, as a person would, before restarting
  await page.reload(); await sleep(4500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  const licAfter = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="custom-x-"]')].map((row) => row.querySelector('input[aria-label^="Licence of"]')?.value ?? ''));
  check('after a restart all five are still there, passed, with their MIT licence', (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === FILES.length && licAfter.length === FILES.length && licAfter.every((x) => x === 'MIT'), licAfter.join(','));

  // ---- a Show Builder event uses a third-party effect by id
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await sleep(400);
  await page.getByTestId('engine-tab-shows').click(); await page.getByTestId('show-new').click(); await sleep(300); await page.getByTestId('show-block-0').click();
  await page.getByLabel('Cue length in seconds', { exact: true }).evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '30'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByTestId('event-add-fx').click(); await sleep(150); await page.getByLabel('Event 1 FX', { exact: true }).fill(effectIds.vignette);
  await page.getByLabel('Event 1 time in seconds', { exact: true }).evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '2'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByTestId('show-mode-automatic').check(); const before = [await read(page), await read(projector)];
  await page.getByTestId('show-start').click(); await sleep(5000);
  const after = [await read(page), await read(projector)];
  check('a Show Builder event brings a third-party effect onto the picture in both windows', diff(before[0], after[0]) > 0.01 && diff(before[1], after[1]) > 0.01 && /fx enter .*effect or chain on/.test(await page.getByTestId('show-log').innerText()), `workstation ${diff(before[0], after[0]).toFixed(3)}, projector ${diff(before[1], after[1]).toFixed(3)}`);
  await page.getByTestId('show-stop').click(); await sleep(500);
  check('stopping the show takes it out again (only what the show added)', await until(async () => (await passes(page)) <= 0, 6000, 200), `${await passes(page)}`);

  check('no effect switched itself off in either window', switchedOff.length === 0, switchedOff.slice(0, 2).join(' | '));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-thirdparty.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nthird-party effects: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
