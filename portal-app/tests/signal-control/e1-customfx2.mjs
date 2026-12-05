// Custom Effects, the rest of the operator workflow: an ANIMATED off-air preview (private context, own parameters, never the
// show), two instances of one custom effect in the chain, a blend mode on one of them, an audio link on a parameter (driven by
// the SIMULATED test signal), both windows drawing both instances, and nothing switched off.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-customfx2.mjs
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
const ANIM = `// @effect Test Animated Pulse
// @description A tint that breathes with time
// @author Test
// @licence CC0
// @param float amount "Amount" 0 1 0.8
// @param color tint "Tint" #00c8ff
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  float w = 0.5 + 0.5 * sin(uPhase * 3.0);
  c.rgb = mix(c.rgb, tint, amount * w);
  return c;
}`;
try {
  show = await openShow({ ids, name: 'e1-customfx2', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);
  const switchedOff = [];
  for (const [win, label] of [[page, 'workstation'], [projector, 'projector']]) win.on('console', (m) => { if (/switched off|could not run/i.test(m.text())) switchedOff.push(`${label}: ${m.text().slice(0, 160)}`); });
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click(); await sleep(500);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));

  await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browser').waitFor(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('custom-input').setInputFiles([file('animated.fs', ANIM)]);
  await until(async () => (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 1, 60_000, 300);
  check('an animated effect passes the off-air check', (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 1);

  // ------------------------------------------------------------ animated preview
  const toggle = page.locator('[data-testid^="custom-preview-toggle-"]').first();
  check('the effect offers an animated off-air preview', (await toggle.count()) === 1 && (await page.locator('[data-testid^="custom-preview-canvas-"]').count()) === 0);
  await toggle.click();
  const canvas = page.locator('[data-testid^="custom-preview-canvas-"]').first();
  await canvas.waitFor();
  const shots = [];
  for (let i = 0; i < 4; i += 1) { shots.push((await canvas.screenshot()).toString('base64')); await sleep(500); }
  check('the preview moves: its picture changes over time', new Set(shots).size >= 3, `${new Set(shots).size} different pictures in 4`);
  check('and it is a private preview: the program picture has no effect pass yet', (await passes(page)) === 0 && (await passes(projector)) === 0, `${await passes(page)} / ${await passes(projector)}`);
  const slider = page.locator('input[aria-label^="Preview Test Animated Pulse"]').first();
  const before = (await canvas.screenshot()).toString('base64');
  await slider.evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(700);
  const flat = [(await canvas.screenshot()).toString('base64'), (await (async () => { await sleep(400); return canvas.screenshot(); })()).toString('base64')];
  check('a parameter can be tried in the preview (at zero Amount the picture stops changing)', before !== flat[0] && flat[0] === flat[1]);
  await toggle.click();
  check('stopping the preview removes it', await until(async () => (await page.locator('[data-testid^="custom-preview-canvas-"]').count()) === 0, 4000, 100));

  // ------------------------------------------------------------ two instances, blend mode, audio link
  const card = page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]', { hasText: 'Test Animated Pulse' });
  await card.getByRole('button', { name: /^Add Test Animated Pulse/ }).click();
  await page.getByTestId('fx-browse').click(); await sleep(400);
  check('it joins the chain in both windows', await until(async () => (await passes(page)) >= 1 && (await passes(projector)) >= 1, 12_000, 150));
  const head = (n) => page.locator('.sc-fx__name', { hasText: new RegExp(`^${n}(?!\\d| \\d)`) }).first();
  await page.locator('.sc-fx__name', { hasText: /Test Animated Pulse/ }).first().click();
  await page.getByRole('button', { name: 'Duplicate Test Animated Pulse', exact: true }).click();
  check('a second instance can be made, and both are drawn in both windows (two passes)', await until(async () => (await passes(page)) >= 2 && (await passes(projector)) >= 2, 12_000, 150), `${await passes(page)} / ${await passes(projector)}`);
  await page.locator('.sc-fx__name', { hasText: /Test Animated Pulse 2/ }).first().click();
  const second = page.getByLabel('Test Animated Pulse 2 blend mode');
  check('the second instance has its own blend mode control', (await second.count()) === 1);
  const options = await second.evaluate((el) => [...el.options].map((o) => o.value));
  const blend = options.find((o) => o !== 'normal' && /screen|add|multiply/.test(o)) ?? options.find((o) => o !== 'normal');
  await second.selectOption(blend);
  await sleep(800);
  const headers = await page.locator('.sc-fx__name').allInnerTexts();
  const mine = headers.filter((t) => /Test Animated Pulse/.test(t));
  check('a blend mode can be set on one instance (the other row does not mention one)', (await second.inputValue()) === blend && mine.length === 2 && mine.filter((t) => /screen|add|multiply|overlay|soft|difference|lighten|darken|dodge|burn|exclusion|hard|linear/i.test(t.split('\n').slice(1).join(' '))).length === 1, `${blend}: ${mine.map((t) => t.replace(/\n/g, ' / ')).join(' || ')}`);
  check('still two passes in both windows after the blend change', (await passes(page)) >= 2 && (await passes(projector)) >= 2);
  const link = page.getByLabel('Link audio to a Test Animated Pulse 2 control');
  const linkOptions = await link.evaluate((el) => [...el.options].map((o) => o.value).filter(Boolean));
  check('the second instance offers audio links for its custom parameters', linkOptions.length >= 1, linkOptions.join(','));
  await link.selectOption(linkOptions[0]);
  check('an audio link can be added to a custom effect parameter', await until(async () => (await page.locator('select[aria-label$=" source"]').filter({ has: page.locator('option[value="bass"]') }).count()) >= 1, 6000, 150));

  // the audio link runs on the SIMULATED test signal, in both windows, without switching anything off
  await page.getByTestId('engine-tab-audio').click(); await page.getByTestId('audio-studio-summary').click();
  await page.getByTestId('audio-test-select').selectOption('house'); await page.getByTestId('audio-test-start').click();
  await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200);
  await sleep(5000);
  check('with the simulated signal running both windows keep both passes and nothing is switched off', (await passes(page)) >= 2 && (await passes(projector)) >= 2 && switchedOff.length === 0, switchedOff.join(' | '));
  await page.getByTestId('audio-test-stop').click();

  // ------------------------------------------------------------ emergency bypass and a saved chain with two instances
  await page.getByTestId('fx-quick-bypass').click();
  check('the emergency bypass removes both instances at once', await until(async () => (await passes(page)) === 0 && (await passes(projector)) === 0, 4000, 100));
  await page.getByTestId('fx-quick-bypass').click();
  await page.getByTestId('engine-tab-fx').click();
  await page.getByLabel('FX configuration name').fill('Two custom instances'); await page.getByTestId('fx-save').click(); await sleep(600);
  await page.reload(); await sleep(4500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  check('after a restart both instances, the blend mode and the audio link are still in the chain', await until(async () => (await passes(page)) >= 2, 15_000, 250) && (await page.locator('.sc-fx__name', { hasText: /Test Animated Pulse 2/ }).first().innerText()).split('\n').slice(1).join(' ').match(/audio link/) !== null);
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-customfx2.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ncustom effects, workflow: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
