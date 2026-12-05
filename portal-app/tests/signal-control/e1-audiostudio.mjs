// Audio Input Studio in the real app, on the SIMULATED test signal (no microphone, interface or djay Pro is involved, and
// nothing here says anything about them): the simulated source is labelled as such, the meters and beat follow it, the gain
// lights the clipping indicator, the noise gate closes on a quiet input, settings survive a restart, Stop returns to "no input".
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-audiostudio.mjs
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
  show = await openShow({ ids, name: 'e1-audiostudio', projectorWindow: false });
  const { page } = show;
  await show.nav('Engine');
  await page.getByTestId('engine-tab-audio').click();
  const studio = page.getByTestId('audio-studio');
  check('the Audio Input Studio is there and starts collapsed', (await studio.count()) === 1 && (await studio.evaluate((el) => el.open)) === false);
  check('with no input it says so', /no input/i.test(await page.getByTestId('audio-studio-summary').innerText()));
  await page.getByTestId('audio-studio-summary').click();
  const setRange = async (label, value) => { await page.locator(`input[aria-label="${label}"]`).evaluate((el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value); };

  await page.getByTestId('bpm-input').fill('120'); await page.getByTestId('bpm-input').press('Enter');
  await page.getByTestId('audio-test-select').selectOption('kick');
  await page.getByTestId('audio-test-start').click();
  check('the test signal starts and is labelled SIMULATED, never as a real input', await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200) && /not a microphone/i.test(await page.getByTestId('audio-studio-source').innerText()), await page.getByTestId('audio-studio-source').innerText());
  check('the status says it is a simulated signal', /SIMULATED test signal/.test(await page.getByTestId('audio-studio-summary').innerText()) && /SIMULATED/.test(await page.getByTestId('audio-state').innerText().catch(() => 'SIMULATED')));
  const peakAt = async () => Number(await page.getByTestId('audio-peak').evaluate((el) => getComputedStyle(el).getPropertyValue('--level')) || 0);
  check('the peak meter moves with the signal', await until(async () => (await peakAt()) > 0.2, 10_000, 150), `${await peakAt()}`);
  check('at unity gain the kick does not clip', /No clipping/.test(await page.getByTestId('audio-clip').innerText()) || (await page.getByTestId('audio-clip').getAttribute('data-clipping')) === 'no');
  check('the beat detector finds the tempo of the simulated kick (about 120 BPM)', await until(async () => { const t = await page.getByTestId('detected-bpm').innerText(); const m = t.match(/(\d+(?:\.\d+)?)\s*BPM/); return m && Math.abs(Number(m[1]) - 120) <= 3; }, 40_000, 500), await page.getByTestId('detected-bpm').innerText());

  await setRange('Input gain', 4);
  check('raising the gain lights the clipping indicator', await until(async () => (await page.getByTestId('audio-clip').getAttribute('data-clipping')) === 'yes', 10_000, 100), await page.getByTestId('audio-clip').innerText());
  check('the gain is shown in dB', /12\.0 dB/.test(await page.getByTestId('audio-studio').innerText()));
  await setRange('Input gain', 0.1);
  await setRange('Noise gate', 0.4);
  check('a quiet input under the gate is reported as ignored', await until(async () => /Gate closed/.test(await page.getByTestId('audio-gate').innerText()), 10_000, 150), await page.getByTestId('audio-gate').innerText());
  check('and the show sees silence: the beat estimate is cleared', await until(async () => /no steady beat/.test(await page.getByTestId('detected-bpm').innerText()), 20_000, 300), await page.getByTestId('detected-bpm').innerText());
  await setRange('Input gain', 1);
  await setRange('Noise gate', 0.1);
  check('opening the gain again opens the gate', await until(async () => /Gate open/.test(await page.getByTestId('audio-gate').innerText()), 10_000, 150), await page.getByTestId('audio-gate').innerText());

  await page.reload(); await sleep(3000);
  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  await page.getByTestId('audio-studio-summary').click();
  check('gain and gate survive a restart', Math.abs(Number(await page.locator('input[aria-label="Noise gate"]').inputValue()) - 0.1) < 0.011 && Math.abs(Number(await page.locator('input[aria-label="Input gain"]').inputValue()) - 1) < 0.06);
  check('the simulated signal does not restart by itself after a restart', /no input/i.test(await page.getByTestId('audio-studio-summary').innerText()));

  await page.getByTestId('audio-test-select').selectOption('silence');
  await page.getByTestId('audio-test-start').click();
  await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200);
  await page.getByTestId('audio-test-stop').click();
  check('Stop test returns to no input', await until(async () => /no input/i.test(await page.getByTestId('audio-studio-summary').innerText()), 8000, 150));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-audiostudio.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\naudio studio: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
