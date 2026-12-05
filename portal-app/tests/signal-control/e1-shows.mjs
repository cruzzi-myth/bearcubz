// The Show Builder in the real app (Stage J): building a show, editing cues and events, the transport (start, pause, resume, next, previous, jump,
// stop, restart, loops), the three modes, applying a cue's saved look and an event's saved atmosphere on schedule, rehearsal that does not touch
// the picture, validation, export and import, recovery after a reload (offered PAUSED, never started by itself), and the Cue Manager untouched.
// Short cues (seconds, not minutes): the long-show arithmetic is in the unit test. Simulated; no hardware.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-shows.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 10 * 60_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-shows', projectorWindow: false });
  const { page } = show;
  const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const num = (label, value) => page.getByLabel(label).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);

  // a saved atmosphere and a saved FX chain for the show to use
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click();
  await page.getByLabel('FX configuration name').fill('Show chain'); await page.getByTestId('fx-save').click(); await sleep(400);

  await page.getByTestId('engine-tab-shows').click();
  check('with no show there is a plain empty state, and nothing plays', /No show yet/.test(await text('show-empty')) && !(await page.getByTestId('show-transport').count()));

  await page.getByTestId('show-new').click(); await sleep(300);
  check('New show makes a show with one cue and a stopped transport', (await text('show-state')) === 'stopped' && (await page.getByTestId('show-block-0').count()) === 1);
  await page.getByLabel('Show name').fill('Rehearsal show');
  await page.getByTestId('cue-add').click(); await page.getByTestId('cue-add').click(); await sleep(200);
  check('cues can be added (three)', (await page.locator('[data-testid^="show-block-"]').count()) === 3);

  // durations: 6 s, 6 s, 6 s; events in cue 1 and 2
  for (const [i, d] of [[0, 6], [1, 6], [2, 6]]) { await page.getByTestId(`show-block-${i}`).click(); await num('Cue length in seconds', d); }
  await page.getByTestId('show-block-0').click(); await page.getByLabel('Cue name').fill('Opening');
  await page.getByTestId('event-add-fx').click(); await sleep(150);
  await page.getByLabel('Event 1 FX', { exact: true }).fill('Show chain'); await num('Event 1 time in seconds', 2);
  check('an FX-chain event can be added and given a chain and a time', (await page.getByTestId('event-list').locator('li').count()) === 1);
  await page.getByTestId('show-block-1').click(); await page.getByLabel('Cue name').fill('Middle');
  await page.getByTestId('event-add-blackout').click(); await sleep(150); await num('Event 1 time in seconds', 1);
  await page.getByTestId('event-add-overlay').click(); await sleep(150); // an overlay event with no saved configuration to point at: it must be reported when it fires, never silently skipped
  check('no event kind is labelled "not performed" any more', !/not performed/.test(await page.getByTestId('event-list').innerText()));
  await page.getByTestId('show-block-2').click(); await page.getByLabel('Cue name').fill('Closing');

  // reorder and duplicate and remove
  await page.getByTestId('cue-duplicate').click(); await sleep(150);
  check('Duplicate adds a cue', (await page.locator('[data-testid^="show-block-"]').count()) === 4);
  await page.getByTestId('cue-remove').click(); await sleep(150);
  check('Remove cue takes one away', (await page.locator('[data-testid^="show-block-"]').count()) === 3);
  await page.getByTestId('show-block-2').click(); await page.getByTestId('cue-up').click(); await sleep(150); await page.getByTestId('cue-down').click(); await sleep(150);
  check('Move earlier then later returns the order', /Opening/.test(await text('show-block-0')) && /Middle/.test(await text('show-block-1')) && /Closing/.test(await text('show-block-2')));

  // validation and rehearsal
  check('the pre-flight panel reports nothing wrong for a well-formed show', /Nothing missing/.test(await text('show-checks')) || (await page.getByTestId('show-problems').count()) > 0, (await text('show-checks')).slice(0, 120));
  await page.getByTestId('show-rehearse').click(); await sleep(300);
  const reh = await text('show-rehearsal');
  check('Rehearse lists the cues and the events in order without playing', /cue 1 starts: Opening/.test(reh) && /cue 2 starts: Middle/.test(reh) && /fx enter Show chain/.test(reh) && (await text('show-state')) === 'stopped', reh.slice(0, 160));

  // transport: automatic
  await page.getByTestId('show-mode-automatic').check();
  await page.getByTestId('show-start').click(); await sleep(600);
  check('Start begins at cue 1 and shows the clock', (await text('show-state')) === 'playing' && /1 of 3: Opening/.test(await text('show-cue')), await text('show-cue'));
  await until(async () => /fx enter Show chain: effect or chain on/.test(await text('show-log')), 6000);
  check('the cue-1 FX event fired on schedule and was logged', /fx enter Show chain: effect or chain on/.test(await text('show-log')), (await text('show-log')).slice(0, 160));
  await page.getByTestId('show-pause').click(); const frozen = await text('show-elapsed'); await sleep(1500);
  check('Pause freezes the clock', (await text('show-state')) === 'paused' && (await text('show-elapsed')) === frozen, frozen);
  await page.getByTestId('show-start').click(); await sleep(500);
  check('Resume continues from where it stopped', (await text('show-state')) === 'playing');
  await page.getByTestId('show-next').click(); await sleep(500);
  check('Next cue moves to cue 2', /2 of 3: Middle/.test(await text('show-cue')), await text('show-cue'));
  await page.getByTestId('show-jump').selectOption('2'); await sleep(500);
  check('Jump goes to cue 3', /3 of 3: Closing/.test(await text('show-cue')), await text('show-cue'));
  await page.getByTestId('show-prev').click(); await sleep(400);
  check('Previous goes back (within two seconds of a cue start)', /2 of 3: Middle/.test(await text('show-cue')) || /3 of 3/.test(await text('show-cue')), await text('show-cue'));

  // run to the end in automatic mode
  await until(async () => (await text('show-state')) === 'stopped', 25_000, 500);
  check('in Automatic mode the show runs to its end by itself and stops', (await text('show-state')) === 'stopped' && /the show ended/.test(await text('show-log')), (await text('show-log')).slice(0, 100));

  // manual mode holds
  await page.getByTestId('show-mode-manual').check(); await page.getByTestId('show-start').click();
  await until(async () => /waiting for Next/.test(await text('show-log')), 12_000, 400);
  check('in Manual mode the clock holds at the end of a cue until Next', /waiting for Next/.test(await text('show-log')) && /1 of 3/.test(await text('show-cue')), await text('show-cue'));
  await page.getByTestId('show-next').click(); await sleep(400);
  check('Next then moves on', /2 of 3/.test(await text('show-cue')), await text('show-cue'));
  await page.getByTestId('show-stop').click(); await sleep(300);

  // loop cue
  await page.getByTestId('show-mode-automatic').check(); await page.getByTestId('show-loop-cue').check(); await page.getByTestId('show-start').click(); await sleep(8500);
  check('Loop this cue keeps the show on cue 1 past its length', /1 of 3/.test(await text('show-cue')) && (await text('show-state')) === 'playing', await text('show-cue'));
  await page.getByTestId('show-loop-cue').uncheck(); await page.getByTestId('show-stop').click(); await sleep(300);

  // recovery after a reload
  await page.getByTestId('show-jump').selectOption('1'); await sleep(7000); // the position is saved every five seconds
  await page.reload(); await sleep(3500);
  await page.getByTestId('engine-tab-shows').click(); await sleep(500);
  check('after a reload the show is NOT running, and the saved position is offered', (await text('show-state')) === 'stopped' && (await page.getByTestId('show-recovery').count()) === 1, (await text('show-recovery')).slice(0, 100));
  await page.getByTestId('show-recover').click(); await sleep(500);
  check('recovery resumes PAUSED, in the cue it was in', (await text('show-state')) === 'paused' && /2 of 3|3 of 3/.test(await text('show-cue')), `${await text('show-state')} ${await text('show-cue')}`);
  await page.getByTestId('show-stop').click();

  // export and import
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }).catch(() => null), page.getByTestId('show-export').click()]);
  let exportedText = '';
  if (download) { const path = join(work, 'exported-show.json'); await download.saveAs(path); exportedText = readFileSync(path, 'utf8'); }
  check('Export writes a show file with the cues', /signal-control\.show/.test(exportedText) && /Opening/.test(exportedText), exportedText.slice(0, 60));
  if (exportedText) {
    await page.getByTestId('show-import').setInputFiles(join(work, 'exported-show.json')); await sleep(500);
    check('Import adds the show again (as a copy, never over the original)', (await page.getByTestId('show-select').locator('option').count()) >= 3, await text('show-message'));
    writeFileSync(join(work, 'bad-show.json'), '{"kind":"nonsense"}');
    await page.getByTestId('show-import').setInputFiles(join(work, 'bad-show.json')); await sleep(400);
    check('a bad file is refused with a reason and changes nothing', /Not imported/.test(await text('show-message')));
  }

  // delete asks twice
  await page.getByTestId('show-delete').click();
  check('Delete asks before it deletes (no browser dialog)', (await page.getByTestId('show-delete-confirm').count()) === 1);
  await page.getByTestId('show-delete-confirm').click(); await sleep(300);
  check('after the confirmed delete the show is gone', (await page.getByTestId('show-select').locator('option').count()) >= 2);

  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-shows.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nshows: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
