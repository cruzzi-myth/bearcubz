// The Intelligent Visual Director CHOOSING A CINEMATIC VARIATION, in the real app, with a real MP4 cinematic that has three variations, on SIMULATED
// audio (a made-up kick). The operator allows two of the variations and excludes the third; the director is put in Hybrid; it must pick only from
// what was allowed, never the excluded one, say so in its history, and the projector must really change to the variation it names.
//   SC_BASE SC_SHOW_FOLDER SC_LIBRARY SC_FIXTURES SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-director-kinds.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const FIX = process.env.SC_FIXTURES;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
const files = [
  { name: 'clip_alpha.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(FIX, 'test-clip-a.mp4')) },
  { name: 'clip_beta.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(FIX, 'test-clip-b.mp4')) },
  { name: 'loop_gamma.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 10, { delaysCs: [8] })) },
];
try {
  show = await openShow({ ids, name: 'e1-director-kinds', projectorWindow: true });
  const { page, projector } = show;
  const setRange = (label, value) => page.locator(`input[aria-label="${label}"]`).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  await show.nav('Library'); await page.getByTestId('ual-toggle').click(); await page.getByTestId('ual-input').setInputFiles(files); await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 120_000, 300);
  const open = async (name) => page.locator('[data-testid^="ual-ua-"]', { hasText: name }).getByRole('button', { name: /^Open / }).click();
  await open('clip alpha'); await page.getByTestId('ual-use-cinematic').click();
  await until(async () => (await page.getByTestId('ual-usage').innerText()).includes('Preset'), 60_000, 400);
  const made = /preset (\d{3})/i.exec(await page.getByTestId('ual-usage').innerText())?.[1] ?? '';
  for (const n of ['clip beta', 'loop gamma']) { await open(n); await page.getByLabel('Preset that gets the variation').selectOption(made); await page.getByTestId('ual-use-variation').click(); await until(async () => /Added as a variation/.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 30_000, 300); }
  await page.getByTestId('ual-toggle').click().catch(() => undefined);
  await show.nav('Library'); await page.getByTestId(`library-${made}`).getByRole('button', { name: /^Send to program/ }).click(); await sleep(1500);
  check('a real cinematic with three variations is on air', (await page.getByTestId(`library-${made}`).textContent()).includes('3 variations'));

  await show.nav('Engine'); await page.getByTestId('engine-tab-director').click();
  await page.getByTestId('director-pref-steady').locator('summary').click();
  const allowed = await page.getByTestId('director-pref-steady').locator('input[aria-label*="allow cinematic variations"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  const mine = allowed.filter((a) => new RegExp(`variations ${made} ·`).test(a));
  check('the Director lists every variation of the cinematic by name as something it may use', mine.length === 3 && mine.some((a) => /Clip beta/.test(a)) && mine.some((a) => /Loop gamma/.test(a)), mine.join(' | '));
  await page.getByLabel(new RegExp(`Steady groove: allow cinematic variations ${made} · Clip alpha`)).check();
  await page.getByLabel(new RegExp(`Steady groove: allow cinematic variations ${made} · Clip beta`)).check();
  await page.getByTestId('director-excluded').locator('summary').click();
  await page.getByLabel(new RegExp(`Never choose cinematic variations ${made} · Loop gamma`)).check().catch(() => undefined);
  await page.getByLabel(new RegExp(`Steady groove: allow cinematic variations ${made} · Loop gamma`)).check();   // allowed AND excluded: the exclusion must win
  await page.getByLabel('Director least seconds between choices').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '4'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByLabel('Director minimum confidence').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.4'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByLabel('Director minimum scene duration').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0'); el.dispatchEvent(new Event('input', { bubbles: true })); }).catch(() => undefined);
  await page.getByLabel('Director waits for the bar').uncheck().catch(() => undefined);
  await page.getByTestId('bpm-input').fill('120').catch(() => undefined);
  await page.getByTestId('engine-tab-audio').click();
  if (!(await page.getByTestId('audio-studio').evaluate((el) => el.open))) await page.getByTestId('audio-studio-summary').click();
  await page.getByTestId('audio-test-select').selectOption('kick'); await page.getByTestId('audio-test-start').click();
  await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200);
  await setRange('Input gain', 1);
  await page.getByTestId('engine-tab-director').click(); await page.getByTestId('director-mode-hybrid').check();
  const seen = new Set(); const shown = []; let historyAtChoice = '';
  const end = Date.now() + 150_000;
  while (Date.now() < end) {
    const last = (await page.getByTestId('director-last').innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (last && !seen.has(last)) { seen.add(last); historyAtChoice += ` ${(await page.getByTestId('director-history').innerText()).replace(/\s+/g, ' ')}`; const vids = await projector.evaluate(() => [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && !v.paused && v.duration < 60).map((v) => `${Math.round(v.duration * 10) / 10}s ${v.videoWidth}px`)); shown.push({ last, vids }); console.log('  director did:', last.slice(0, 140), '| projector:', vids.join(', ')); }
    if (seen.size >= 3) break;
    await sleep(1200);
  }
  const history = historyAtChoice;
  const mentions = [...seen].filter((t) => /variation|Clip alpha|Clip beta|Loop gamma/i.test(t));
  check('the Director chose a cinematic variation on its own (Hybrid) and said which, by its NAME (not an internal id)', mentions.length >= 1 && mentions.every((t) => /Clip (alpha|beta)/.test(t) && !/v-[0-9a-f]{6}/.test(t)), [...seen].join(' || ').slice(0, 300));
  check('it never chose the excluded variation, even though it was also allowed', ![...seen].some((t) => /Loop gamma/.test(t)) && !/did: variation[^|]*Loop gamma/i.test(history), history.slice(0, 200));
  check('what it chose is shown in its history, by name, with the section and confidence', /(Steady groove|Build-up|Drop|Breakdown) \(\d+%\)/.test(history) && /did: variation “[^”]*Clip (alpha|beta)”/.test(history) && !/v-[0-9a-f]{6}/.test(history), history.slice(0, 300));
  const gamma = shown.some((s) => s.vids.some((v) => /96px/.test(v)));
  check('the projector never showed the excluded picture variation', !gamma, JSON.stringify(shown.map((s) => s.vids)));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined); await cleanup().catch(() => undefined);
}
const failed = results.filter((r) => !r.ok);
console.log(`\ndirector kinds: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
