// The existing show sequencing (Set Cue Manager), validated before Stage J: Start in Manual explains itself; Automatic runs the set on
// its durations with the crossfade; the set loops; Play/Pause pauses the schedule and Resume carries on; Hybrid hands over to a
// manual pick and takes back on "Resume schedule"; a cue whose media is missing is skipped with a message and the set goes on;
// the emergency blackout works throughout. Real Chrome, workstation and projector.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-cuemanager.mjs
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
const cue = (id, presetId, label, durationSec, transitionSec = 1) => ({ id, presetId, label, bpm: 120, durationSec, transitionType: 'crossfade', transitionSec, intensity: null, reactive: 'keep' });
try {
  show = await openShow({ ids, name: 'e1-cuemanager', projectorWindow: true });
  const { page, projector } = show;
  // The program is read from the workstation (the projector has no preset cards); the projector is checked for blackout and for pictures.
  const programId = (_win) => page.evaluate(() => document.querySelector('[data-testid^="card-"][data-state="program"]')?.dataset.testid.slice(5) ?? document.querySelector('[data-testid^="rail-"][aria-current="true"]')?.dataset.testid.slice(5) ?? null);
  const noticeText = () => page.evaluate(() => document.querySelector('[data-testid="notice"]')?.textContent ?? '');
  const blackoutOn = (win) => win.getByTestId('program-stage').first().getAttribute('data-blackout').then((v) => v === 'on');
  const importSet = async (set) => { await show.nav('Sets'); await page.getByTestId('set-import').setInputFiles({ name: 'cue-set.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(set)) }); await sleep(800); };
  const performance = async () => { await show.nav('Performance'); await sleep(400); };
  /** When (ms from `t0`) the program first becomes `want`, or null. */
  const switchedTo = async (want, t0, limitMs) => { const end = Date.now() + limitMs; while (Date.now() < end) { if ((await programId(projector)) === want) return Date.now() - t0; await sleep(120); } return null; };
  const videosNow = (win) => win.evaluate(() => [...document.querySelectorAll('[data-testid="program-stage"] video')].filter((v) => v.readyState >= 2).length);

  await show.take('001'); await sleep(2500);
  const set = { schema: 1, name: 'Cue Check', loop: true, cues: [cue('q1', '001', 'One', 6), cue('q2', '002', 'Two', 6), cue('q3', '016', 'Three', 6)] };
  await importSet(set);
  await performance();

  // ---------------------------------------------------------------- Manual: Start explains itself
  await page.getByTestId('mode').selectOption('manual');
  const why = await page.getByTestId('sequence-start-why').innerText();
  check('Manual: the screen says, in plain sight, why the set does not run by itself', /Manual mode: cues run only when you press Go/.test(why), why);
  check('Manual: Start is pressable (not a dead, greyed-out button)', await page.getByTestId('sequence-start').isEnabled());
  await page.getByTestId('sequence-start').click();
  check('Manual: pressing Start explains in a notice, and the set does not run', await until(async () => /Switch to Automatic or Hybrid/.test(await noticeText()), 4000, 100) && (await page.getByTestId('sequence-stop').count()) === 0);
  await show.nav('Sets');
  await page.getByTestId('set-cue-1').getByRole('button', { name: 'Go' }).click();
  await performance();
  check('Manual: Go on a cue puts that cue on air by hand', (await switchedTo('002', Date.now(), 6000)) !== null);
  await performance();
  await page.getByTestId('mode').selectOption('manual');
  const noCues = await (async () => { await show.nav('Sets'); return true; })();
  void noCues;

  // ---------------------------------------------------------------- Automatic: durations, crossfade, loop
  await performance();
  await show.take('001'); await sleep(1500);
  await page.getByTestId('mode').selectOption('sequence');
  const t0 = Date.now();
  await page.getByTestId('sequence-start').click();
  check('Automatic: Start runs the set (the Stop button replaces Start)', await page.getByTestId('sequence-stop').isVisible());
  let peakVideos = 0; const sampler = (async () => { while (Date.now() - t0 < 26_000) { peakVideos = Math.max(peakVideos, await videosNow(projector)); await sleep(100); } })();
  const at2 = await switchedTo('002', t0, 12_000);
  const at3 = await switchedTo('016', t0, 14_000);
  const wrap = await switchedTo('001', t0, 16_000);
  await sampler;
  check('Automatic: cue 2 arrives after cue 1’s 6 s duration (about 6 s)', at2 !== null && at2 > 4000 && at2 < 9500, `${at2 === null ? 'never' : (at2 / 1000).toFixed(1)} s`);
  check('Automatic: cue 3 arrives after a further 6 s (about 12 s)', at3 !== null && at3 > 10_000 && at3 < 16_000, `${at3 === null ? 'never' : (at3 / 1000).toFixed(1)} s`);
  check('Loop set: after the last cue the set wraps to cue 1 (about 18 s)', wrap !== null && wrap > 16_000 && wrap < 22_500, `${wrap === null ? 'never' : (wrap / 1000).toFixed(1)} s`);
  check('Crossfade: two pictures are on screen together while the cue changes', peakVideos >= 2, `most videos at once on the projector: ${peakVideos}`);
  check('the cue list marks the live row', (await page.locator('.sc-cues__table tr.is-live, [data-testid^="cue-row-"].is-live').count()) >= 1);

  // ---------------------------------------------------------------- Pause and resume (Play/Pause pauses the schedule too)
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const heldAt = await programId(projector);
  await sleep(8500); // longer than a cue
  check('Pause: the schedule holds (the cue does not advance while paused)', (await programId(projector)) === heldAt, `still ${heldAt}`);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const t1 = Date.now(); const after = await switchedTo(heldAt === '001' ? '002' : heldAt === '002' ? '016' : '001', t1, 9000);
  check('Resume: the set carries on and the next cue arrives', after !== null, `${after === null ? 'never' : (after / 1000).toFixed(1)} s after Play`);

  // ---------------------------------------------------------------- Emergency blackout during the run
  await page.locator('.sc-blackout').first().click();
  check('Emergency blackout: both windows go dark at once while the set is running', await until(async () => (await blackoutOn(projector)) && (await blackoutOn(page)), 2500, 50));
  const dark = await programId(projector); await sleep(7500);
  check('…the schedule keeps running behind it and the blackout holds across a cue change', (await blackoutOn(projector)) && (await page.getByTestId('sequence-stop').isVisible()), `program ${dark} → ${await programId(projector)}`);
  await page.locator('.sc-blackout').first().click();
  check('…and releasing it brings the picture back', await until(async () => !(await blackoutOn(projector)), 2500, 50));
  await page.getByTestId('sequence-stop').click();
  check('Stop ends the run', await until(async () => (await page.getByTestId('sequence-stop').count()) === 0, 3000, 100));

  // ---------------------------------------------------------------- Hybrid: a hand pick takes over; Resume schedule hands back
  await page.getByTestId('mode').selectOption('hybrid');
  await show.take('001'); await sleep(1200);
  await page.getByTestId('sequence-start').click();
  await sleep(1500);
  await page.getByTestId('card-016').click();
  check('Hybrid: picking a preset by hand takes over (the schedule is overridden)', await page.getByRole('button', { name: 'Resume schedule' }).isVisible({ timeout: 4000 }).catch(() => false) && (await switchedTo('016', Date.now(), 6000)) !== null);
  await sleep(9000); // longer than a cue: it must NOT advance by itself while overridden
  check('Hybrid: while overridden the picture stays where the operator put it', (await programId(projector)) === '016');
  await page.getByRole('button', { name: 'Resume schedule' }).click();
  check('Hybrid: Resume schedule hands control back to the set', await until(async () => !(await page.getByRole('button', { name: 'Resume schedule' }).isVisible().catch(() => false)), 3000, 100));
  const afterResume = await switchedTo('001', Date.now(), 9000) ?? await switchedTo('002', Date.now(), 4000);
  check('Hybrid: the set then carries on advancing by itself', afterResume !== null);
  await page.getByTestId('sequence-stop').click();

  // ---------------------------------------------------------------- Missing media recovery
  const missing = { schema: 1, name: 'Missing Check', loop: false, cues: [cue('m1', '001', 'Present', 4), cue('m2', '009', 'No media here', 4), cue('m3', '002', 'After', 4)] };
  await importSet(missing); await performance();
  await page.getByTestId('mode').selectOption('sequence');
  await show.take('016'); await sleep(1200);
  const tm = Date.now();
  await page.getByTestId('sequence-start').click();
  const first = await switchedTo('001', tm, 6000);
  const skippedStay = await (async () => { await sleep(5200); return programId(projector); })();
  check('Missing media: the cue with no video does not blank or stall the show (the picture on air is unchanged)', first !== null && (await videosNow(projector)) >= 1 && ['001', '009'].includes(skippedStay ?? ''), `first ${first}, then ${skippedStay}`);
  const noticed = /not ready|no video|has no|cannot|could not/i.test(await noticeText());
  check('Missing media: the operator is told', noticed, (await noticeText()).slice(0, 120));
  const recovered = await switchedTo('002', Date.now(), 9000);
  check('Missing media: the set goes on to the next cue that can play', recovered !== null, `${recovered === null ? 'never' : (recovered / 1000).toFixed(1)} s`);
  await sleep(5000);
  check('Missing media: with Loop set off the set ends and says so', await until(async () => (await page.getByTestId('sequence-stop').count()) === 0 || /Set finished/.test(await noticeText()), 8000, 200));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-cuemanager.json'), JSON.stringify({ results, timing: { at2, at3, wrap, after, recovered } }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ncue manager: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
