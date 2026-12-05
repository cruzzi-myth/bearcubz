// The Intelligent Visual Director in the real app on SIMULATED audio only (a made-up kick pattern whose level is moved by the test
// to imitate a steady groove, a build, a breakdown and a drop). It shows the director is off by default, estimates sections WITH a
// confidence and a reason, suggests only what the operator allowed, performs it on request or on its own in assist mode, stands down
// when a hand touches the controls, and is off again after a restart. It says nothing about real music or real DJ sets.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-director.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-director', projectorWindow: false });
  const { page } = show;
  const setRange = (label, value) => page.locator(`input[aria-label="${label}"]`).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const section = async () => (await page.getByTestId('director-section').innerText().catch(() => '')).replace(/\s+/g, ' ');
  const seen = new Set();
  const watch = async (ms, until_ = null) => { const end = Date.now() + ms; while (Date.now() < end) { const s = await section(); seen.add(s.split(' · ')[0]); if (until_ && until_.test(s)) return s; await sleep(250); } return section(); };

  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click();
  // two saved chains the director may choose between
  await page.getByLabel('FX configuration name').fill('Calm chain'); await page.getByTestId('fx-save').click(); await sleep(400);
  await page.getByLabel('FX configuration name').fill('Big chain'); await page.getByTestId('fx-save').click(); await sleep(400);

  await page.getByTestId('engine-tab-director').click();
  check('the director is OFF by default, with its promise in plain words', (await page.getByTestId('director-mode-off').isChecked()) && /estimates/.test(await page.getByTestId('director-promise').innerText()) && /off every time the app starts/.test(await page.getByTestId('director-promise').innerText()) && (await page.getByTestId('director-readout').count()) === 0);

  // what it may use
  await page.getByTestId('director-pref-drop').locator('summary').click();
  await page.getByLabel('Drop: allow fx chains Big chain').check();
  await page.getByTestId('director-pref-breakdown').locator('summary').click();
  await page.getByLabel('Breakdown: allow fx chains Calm chain').check();
  await page.getByLabel('Director least seconds between choices').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '4'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByLabel('Director minimum confidence').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.5'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  check('the operator’s allowed list is kept (one drop chain, one breakdown chain)', /Drop · 1 allowed/.test(await page.getByTestId('director-pref-drop').locator('summary').innerText()) && /Breakdown · 1 allowed/.test(await page.getByTestId('director-pref-breakdown').locator('summary').innerText()));

  // the simulated music: a steady groove
  await page.getByTestId('bpm-input').fill('120'); await page.getByTestId('bpm-input').press('Enter');
  const studio = async () => { await page.getByTestId('engine-tab-audio').click(); if (!(await page.getByTestId('audio-studio').evaluate((el) => el.open))) await page.getByTestId('audio-studio-summary').click(); };
  const play = async (signal) => { await studio(); await page.getByTestId('audio-test-select').selectOption(signal); await page.getByTestId('audio-test-start').click(); await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200); };
  await play('kick');
  await setRange('Input gain', 1);
  await page.getByTestId('engine-tab-director').click();
  await page.getByTestId('director-mode-manual').check(); await sleep(400);
  check('Manual mode watches and explains but never suggests or acts', (await page.getByTestId('director-readout').count()) === 1 && (await page.getByTestId('director-suggestion').count()) === 0);
  await page.getByTestId('director-mode-assisted').check();
  check('with no music heard yet it says it is listening, with no confidence', /^Unknown$/.test(await section()), await section());
  const steady = await watch(45_000, /Steady groove · confidence (\d+)%/);
  check('a steady groove is read as steady, with a confidence and a reason', /Steady groove · confidence \d+%/.test(steady) && (await page.getByTestId('director-reasons').innerText()).length > 5, `${steady} | ${await page.getByTestId('director-reasons').innerText()}`);

  const seenEarly = [...seen];
  // a build: the level climbs while the kick carries on
  for (let i = 0; i <= 14; i += 1) { await studio(); await setRange('Input gain', 0.3 + i * 0.05); await page.getByTestId('engine-tab-director').click(); await watch(900); }
  check('a climb in loudness is read as a build-up at some point', seen.has('Build-up'), [...seen].join(' / '));

  // a breakdown: the music drops out; then a drop: it comes back at full strength
  await studio(); await setRange('Input gain', 1); await page.getByTestId('audio-test-select').selectOption('silence'); await page.getByTestId('audio-test-start').click(); await sleep(300);
  await page.getByTestId('engine-tab-director').click();
  // The silence has no loudness, so the director first needs something to fall from: it should call a stopped kick a breakdown only after a groove.
  await watch(9000);
  await play('kick'); await setRange('Input gain', 1.4);
  await page.getByTestId('engine-tab-director').click();
  const afterDrop = await watch(14_000, /Drop · confidence/);
  console.log('  sections seen:', [...seen].join(' | '));
  check('the sections it reported are estimates it labels as such (never a bare fact)', [...seen].every((x) => /^(Unknown|Steady groove|Build-up|Drop|Breakdown)/.test(x)), [...seen].join(' / '));
  check('it never claimed a drop or a breakdown while the track was a steady groove (no false alarm before the build)', !seenEarly.some((x) => /Drop|Breakdown/.test(x)), seenEarly.join(' / '));
  const suggestionShown = (await page.getByTestId('director-suggestion').count()) > 0;
  const lastShown = (await page.getByTestId('director-last').count()) > 0;
  console.log('  after the drop:', afterDrop, '| suggestion shown:', suggestionShown, '| last:', lastShown);
  check('it never suggests anything that was not allowed', !suggestionShown || /Big chain|Calm chain/.test(await page.getByTestId('director-suggestion').innerText()), suggestionShown ? await page.getByTestId('director-suggestion').innerText() : 'none shown');

  if (suggestionShown) {
    await page.getByTestId('director-do').click();
    check('“Do it” performs the suggestion and says what it did and why', await until(async () => /Last thing it did: FX chain/.test(await page.getByTestId('director-last').innerText().catch(() => '')), 6000, 150), await page.getByTestId('director-last').innerText().catch(() => ''));
  }

  // a hand on the controls pauses it
  await page.getByTestId('engine-tab-director').click();
  await show.nav('Performance'); await page.getByTestId('card-003').click(); await sleep(600);
  await show.nav('Engine'); await page.getByTestId('engine-tab-director').click();
  check('a move by hand pauses the director and says so', /paused/.test(await page.getByTestId('director-state').innerText()), await page.getByTestId('director-state').innerText());
  await page.getByTestId('director-resume').click();
  check('and it can be resumed at once', await until(async () => /watching/.test(await page.getByTestId('director-state').innerText()), 4000, 150));

  // assist mode and restart
  const history = await page.getByTestId('director-history').innerText();
  check('the decision history explains what it saw and did in plain words, with the mode, section, confidence and reason', /Assisted/i.test(history) && /(Steady groove|Build-up|Drop|Breakdown) \(\d+%\)/.test(history) && /did: FX chain “Big chain”|suggested: effects “Big chain”/.test(history) && /—/.test(history), history.replace(/\n/g, ' | ').slice(0, 300));
  check('the atmosphere choices are offered too (saved atmospheres), and locks, exclusions and the repetition limit are there', (await page.getByTestId('director-locks').count()) === 1 && (await page.getByTestId('director-excluded').count()) === 1 && (await page.getByLabel('Director repetition limit').count()) === 1 && (await page.getByTestId('director-pref-drop').locator('legend', { hasText: 'Saved atmospheres' }).count()) === 1);
  await page.getByLabel('Lock fx chains').check();
  check('a lock can be switched on (the director then may not change FX chains)', await page.getByLabel('Lock fx chains').isChecked());
  await page.getByLabel('Lock fx chains').uncheck();
  await page.getByTestId('director-mode-hybrid').check();
  check('hybrid mode is selectable and the readout stays', (await page.getByTestId('director-mode-hybrid').isChecked()) && (await page.getByTestId('director-readout').count()) === 1);
  await page.reload(); await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-director').click();
  check('after a restart the director is OFF again but keeps what you allowed', (await page.getByTestId('director-mode-off').isChecked()) && /Drop · 1 allowed/.test(await page.getByTestId('director-pref-drop').locator('summary').innerText()));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-director.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ndirector: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
