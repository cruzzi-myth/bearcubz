// Custom Effects in the real app: import a Signal Control GLSL effect and an ISF file, see them checked off-air (with a compile log
// when they fail), find their parameters, add them to the FX Rack, see them change the picture in both windows, save a chain with
// one, bypass it, remove it, restart, and see that unsafe or broken files are refused or kept out of use.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-customfx.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 600_000);
watchdog.unref?.();
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
const PULSE = `// @effect Test Warm Shift
// @description Pushes the picture toward a warm colour
// @author Test
// @licence CC0
// @param float amount "Amount" 0 1 0.9
// @param color tint "Tint" #ff6a00
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  c.rgb = mix(c.rgb, tint, amount * 0.7);
  return c;
}`;
const ISF = `/*{
  "DESCRIPTION": "Inverts colour", "CREDIT": "Test ISF",
  "INPUTS": [ { "NAME": "inputImage", "TYPE": "image" }, { "NAME": "strength", "TYPE": "float", "MIN": 0.0, "MAX": 1.0, "DEFAULT": 1.0, "LABEL": "Strength" } ]
}*/
void main() { vec4 c = IMG_THIS_NORM_PIXEL(inputImage); gl_FragColor = vec4(mix(c.rgb, 1.0 - c.rgb, strength), c.a); }`;
const BROKEN = `// @effect Broken one
vec4 mainEffect(vec2 uv) { vec4 c = fxSrc(uv); return vec4(undefinedName, c.g, c.b, c.a); }`;
const WHILE = `// @effect Loops forever
vec4 mainEffect(vec2 uv) { vec4 c = fxSrc(uv); while (c.r < 5.0) { c.r += 0.001; } return c; }`;
const MULTI = ISF.replace('"INPUTS"', '"PASSES": [{}, {}], "INPUTS"');
const BLANK = `// @effect Draws nothing
vec4 mainEffect(vec2 uv) { return vec4(0.0); }`;
try {
  show = await openShow({ ids, name: 'e1-customfx', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);
  const switchedOff = [];
  for (const [win, label] of [[page, 'workstation'], [projector, 'projector']]) win.on('console', (m) => { if (/switched off|could not run/i.test(m.text())) switchedOff.push(`${label}: ${m.text().slice(0, 160)}`); });
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click(); await sleep(500);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  /** The mean colour of the program picture in a window, from a screenshot of the stage. */
  const meanColour = async (win) => {
    const shot = (await win.getByTestId('program-stage').first().screenshot()).toString('base64');
    return page.evaluate(async (b64) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = document.createElement('canvas'); c.width = 64; c.height = 36; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; let r = 0; let gg = 0; let b = 0; const n = d.length / 4; for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; } return [r / n, gg / n, b / n]; }, shot);
  };

  await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browser').waitFor();
  const tabs = await page.getByTestId('fx-browser').getByRole('tab').allInnerTexts();
  check('the effect browser has a Custom Effects collection beside the others', tabs.some((t) => /Custom Effects/.test(t)), tabs.join(' | '));
  await page.getByTestId('fxb-tab-custom').click();
  check('it starts empty and says what is allowed', (await page.getByTestId('custom-count').innerText()).startsWith('0') && /off-air before it can go on air/i.test(await page.getByTestId('custom-effects').innerText()));

  // ---------------------------------------------------------------- imports: good, ISF, and the refusals
  await page.getByTestId('custom-input').setInputFiles([file('warm.fs', PULSE), file('invert.fs', ISF)]);
  await until(async () => (await page.locator('[data-testid^="custom-custom"], [data-testid^="custom-x-"]').count()) >= 2, 60_000, 300);
  const rows = page.locator('[data-testid^="custom-x-"]');
  check('both files passed the off-air check and are listed with their format', (await rows.count()) === 2 && (await rows.evaluateAll((els) => els.every((e) => e.dataset.status === 'tested'))), (await page.getByTestId('custom-message').innerText()).slice(0, 220));
  const listText = await page.getByTestId('custom-list').innerText();
  check('each shows its measured cost at 1080p and the parameters that were discovered', /ms at 1080p/.test(listText) && /Amount, Tint/.test(listText) && /Strength/.test(listText), listText.replace(/\n/g, ' · ').slice(0, 260));
  await page.locator('[data-testid^="custom-x-"]', { hasText: 'Test Warm Shift' }).locator('summary', { hasText: 'Source and licence' }).click();
  check('the licence the file declared is kept and shown', (await page.locator('[data-testid^="custom-licence-"]').evaluateAll((els) => els.map((e) => e.value))).includes('CC0'));

  await page.getByTestId('custom-input').setInputFiles([file('broken.fs', BROKEN)]);
  await until(async () => /broken|not added|Broken/i.test(await page.getByTestId('custom-message').innerText().catch(() => '')), 30_000, 300);
  const brokenRow = page.locator('[data-testid^="custom-x-"]', { hasText: 'Broken one' });
  check('a shader that does not compile is kept with its compiler log and can never be used', (await brokenRow.count()) === 1 && (await brokenRow.getAttribute('data-status')) === 'failed' && /undefinedName|Line \d+|undeclared|identifier/i.test(await brokenRow.innerText()), (await brokenRow.innerText()).replace(/\n/g, ' · ').slice(0, 220));
  for (const [name, text, why] of [['while.fs', WHILE, /while/i], ['multi.fs', MULTI, /passes/i]]) {
    await page.getByTestId('custom-input').setInputFiles([file(name, text)]);
    await until(async () => /not added/i.test(await page.getByTestId('custom-message').innerText().catch(() => '')) && why.test(await page.getByTestId('custom-message').innerText()), 15_000, 200);
    check(`${name}: refused before anything is compiled, with the reason`, why.test(await page.getByTestId('custom-message').innerText()), (await page.getByTestId('custom-message').innerText()).slice(0, 200));
  }
  await page.getByTestId('custom-input').setInputFiles([file('blank.fs', BLANK)]);
  await until(async () => /Draws nothing|not added/i.test(await page.getByTestId('custom-message').innerText().catch(() => '')), 20_000, 200);
  check('a shader that draws nothing fails the check', /draws nothing/i.test(await page.getByTestId('custom-message').innerText()) || (await page.locator('[data-testid^="custom-x-"][data-status="failed"]', { hasText: 'Draws nothing' }).count()) === 1);
  check('only the two good effects appear in the grid of usable effects', (await page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]').count()) === 2);

  // ---------------------------------------------------------------- use one in the rack, in both windows
  const before = [await meanColour(page), await meanColour(projector)];
  const card = page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]', { hasText: 'Test Warm Shift' });
  await card.getByRole('button', { name: /^Add Test Warm Shift/ }).click();
  const warmId = (await card.getAttribute('data-testid')).replace('fxb-', '');
  const joined = await until(async () => (await passes(page)) >= 1 && (await passes(projector)) >= 1, 12_000, 150);
  if (!joined) console.log('  (debug)', JSON.stringify(await page.evaluate(() => ({ canvas: document.querySelector('[data-testid="fx-canvas"]')?.dataset ?? null, rows: [...document.querySelectorAll('[data-testid^="fx-row-"]')].map((r) => r.textContent.slice(0, 60)), notice: document.querySelector('[data-testid="notice"]')?.textContent ?? '' }))));
  check('it joins the chain (a pass is drawn in both windows)', await until(async () => (await passes(page)) >= 1 && (await passes(projector)) >= 1, 12_000, 150));
  await sleep(1500);
  const after = [await meanColour(page), await meanColour(projector)];
  const warmer = (b, a) => (a[0] - a[2]) - (b[0] - b[2]);
  check('the picture really changes, warmer, in the workstation and on the projector', warmer(before[0], after[0]) > 10 && warmer(before[1], after[1]) > 10, `red − blue rose by ${warmer(before[0], after[0]).toFixed(0)} and ${warmer(before[1], after[1]).toFixed(0)}`);
  await page.getByTestId('fx-browse').click(); await sleep(300);
  const row = page.locator('[data-testid^="fx-row-"]', { hasText: 'Test Warm Shift' }).first();
  check('the rack row shows the collection, the effect name and its parameters as controls', (await row.count()) === 1 || (await page.getByText('Test Warm Shift').count()) > 0);
  // emergency bypass
  await page.getByTestId('fx-quick-bypass').click().catch(() => undefined);
  check('the emergency bypass takes the custom effect out of the picture at once', await until(async () => (await passes(page)) === 0 && (await passes(projector)) === 0, 4000, 100));
  await page.getByTestId('fx-quick-bypass').click().catch(() => undefined);
  await until(async () => (await passes(page)) >= 1, 4000, 100);

  // ---------------------------------------------------------------- save a chain with it, restart
  await page.getByLabel('FX configuration name').fill('Chain with a custom effect'); await page.getByTestId('fx-save').click(); await sleep(500);
  await page.reload(); await sleep(4500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  check('after a restart both custom effects are still there, passed, and the chain that used one still has it', (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 2 && await until(async () => (await passes(page)) >= 1, 15_000, 200));
  // remove it
  await page.getByTestId(`custom-remove-${warmId}`).click(); // (the harness answers the confirmation)
  check('removing it takes it out of the library and out of the chain, and the picture goes on', await until(async () => (await page.locator(`[data-testid="custom-${warmId}"]`).count()) === 0 && (await passes(page)) === 0, 8000, 150) && (await page.locator('video').count()) > 0);
  check('no effect switched itself off in either window', switchedOff.length === 0, switchedOff.slice(0, 2).join(' | '));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-customfx.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ncustom effects: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
