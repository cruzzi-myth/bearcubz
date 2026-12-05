// BLACKOUT STATE SEPARATION in the real app: the operator's emergency blackout and a show's scheduled blackout are two states; the projector is dark when
// either is on. Reads the projector window's own stage (data-blackout = effective, data-blackout-operator, data-blackout-show).
//   SC_REPRO=1  → run only the reproduction of the suspected looped-show behaviour (meant for the frozen RC1, which has no separate states)
//   otherwise   → the full validation (meant for the fixed build)
//   SC_BASE SC_SHOW_FOLDER SC_LIBRARY SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-blackout.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';

const { work } = env();
const REPRO = process.env.SC_REPRO === '1';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();

// Two small shows (cue A 8 s, cue B 8 s). "Lap": B switches a blackout on at 3 s and never off. "Explicit": A switches it on at 2 s and off at 5 s.
const ev = (kind, atSec, action, target) => ({ kind, time: { atSec }, action, target, enabled: true });
const build = (name, edits) => { let s = t.newShow(name); s = t.addCue(s, t.newCue('A', 8)); s = t.addCue(s, t.newCue('B', 8)); for (const [cue, e] of edits) s = t.addEvent(s, s.cues[cue].id, e); return s; };
const lap = build('Lap show', [[1, ev('blackout', 3, 'on', 'blackout')]]);
const explicit = build('Explicit show', [[0, ev('blackout', 2, 'on', 'blackout')], [0, ev('blackout', 5, 'off', 'blackout')]]);
writeFileSync(join(work, 'lap.json'), t.serializeShow(lap)); writeFileSync(join(work, 'explicit.json'), t.serializeShow(explicit));

try {
  show = await openShow({ ids, name: 'e1-blackout', projectorWindow: true });
  const { page, projector } = show;
  const read = async () => projector.evaluate(() => { const s = document.querySelector('[data-testid="program-stage"]'); return { eff: s?.dataset.blackout ?? '?', op: s?.dataset.blackoutOperator ?? 'n/a', sh: s?.dataset.blackoutShow ?? 'n/a' }; });
  const fmt = (x) => `${x.eff}/op ${x.op}/show ${x.sh}`;
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  const load = async (file, title) => {
    await page.getByTestId('show-import').setInputFiles(join(work, file)); await sleep(700);
    const opts = await page.getByTestId('show-select').locator('option').allInnerTexts(); const label = opts.find((o) => o.includes(title));
    if (label) await page.getByTestId('show-select').selectOption({ label }); await sleep(400);
  };
  const operator = (on) => page.evaluate((want) => { const b = document.querySelector('[data-testid="blackout"]'); if (b && (b.getAttribute('aria-pressed') === 'true') !== want) b.click(); }, on);
  const elapsed = async () => (await page.getByTestId('show-elapsed').innerText().catch(() => '')).replace(/\s+/g, ' ');
  const secs = async () => { const m = /(\d+):(\d+)/.exec(await elapsed()); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; };
  const go = async () => { await page.getByTestId('show-mode-automatic').check(); await page.getByTestId('show-start').click(); };
  const stopShow = async () => { await page.getByTestId('show-stop').click().catch(() => undefined); await sleep(500); };

  // ---------------------------------------------------------------- the suspected behaviour: a looped show whose last cue blacks out
  await load('lap.json', 'Lap show'); await page.getByTestId('show-loop-show').check(); await go();
  const series = [];
  for (let k = 0; k < 58; k += 1) { await sleep(400); const s = await secs(); series.push({ k, s, ...(await read()) }); }
  const onDuringB = series.filter((x) => x.s >= 12 && x.s < 16 && x.eff === 'on').length;                       // cue B after its 3 s event (show time 11 s on)
  const lapStart = series.filter((x, i) => i > 0 && x.s >= 0 && x.s < 6 && series.slice(0, i).some((y) => y.s >= 12));   // the second lap's cue A
  console.log('  series (show second: effective/operator/show):', series.filter((_, i) => i % 2 === 0).map((x) => `${x.s}s:${x.eff === 'on' ? 'DARK' : 'lit'}${x.op === 'n/a' ? '' : `(op ${x.op},show ${x.sh})`}`).join(' '));
  check('the scheduled blackout does darken the projector in cue B', onDuringB >= 3, `${onDuringB} readings`);
  const stuck = lapStart.length > 0 && lapStart.every((x) => x.eff === 'on');
  const clear = lapStart.length > 0 && lapStart.some((x) => x.eff === 'off');
  if (REPRO) {
    check('REPRODUCED on this build: after the show loops, the projector stays dark through the new lap', stuck && lapStart.length >= 3, `${lapStart.length} readings in lap 2, all dark: ${stuck}`);
    check('the blackout state shown here is a single state (no separate operator and show states)', series.every((x) => x.op === 'n/a'));
    await stopShow();
  } else {
    check('a looped show does NOT stay dark: the new lap starts lit', clear && lapStart.some((x) => x.eff === 'off' && x.sh === 'off'), `${lapStart.length} readings in lap 2: ${lapStart.map((x) => x.eff[0]).join('')}`);
    check('…and the blackout comes back at its 3 s mark in the new lap', series.filter((x, i) => lapStart.length && i > series.indexOf(lapStart[0]) && x.s >= 12 && x.eff === 'on').length >= 2 || series.at(-1).s < 12);
    check('the operator state stayed off all through (the show never touched it)', series.every((x) => x.op === 'off'));
    await stopShow();

    // -------------------------------------------------------------- scheduled on and off, with the operator state separate
    await load('explicit.json', 'Explicit show'); await page.getByTestId('show-loop-show').uncheck(); await go();
    await until(async () => (await secs()) >= 3, 10_000, 150); await sleep(300);
    const on1 = await read(); await until(async () => (await secs()) >= 6, 10_000, 150); await sleep(300); const off1 = await read();
    check('scheduled blackout: on at its event, off at its off event (operator state untouched)', on1.eff === 'on' && on1.sh === 'on' && on1.op === 'off' && off1.eff === 'off' && off1.sh === 'off', `${fmt(on1)} → ${fmt(off1)}`);
    await stopShow();

    // -------------------------------------------------------------- operator blackout on and off (no show)
    await operator(true); await sleep(400); const o1 = await read(); await operator(false); await sleep(400); const o2 = await read();
    check('operator blackout: on and off, the scheduled state untouched', o1.eff === 'on' && o1.op === 'on' && o1.sh === 'off' && o2.eff === 'off' && o2.op === 'off', `${fmt(o1)} → ${fmt(o2)}`);

    // -------------------------------------------------------------- both at once: the show's off event must NOT release the operator's
    await go(); await until(async () => (await secs()) >= 3, 10_000, 150); await operator(true); await sleep(300);
    const both = await read(); await until(async () => (await secs()) >= 6, 10_000, 150); await sleep(400); const afterShowOff = await read();
    check('both states on at once: dark', both.eff === 'on' && both.op === 'on' && both.sh === 'on', fmt(both));
    check('the show releasing its own blackout leaves the operator’s in force (still dark)', afterShowOff.eff === 'on' && afterShowOff.op === 'on' && afterShowOff.sh === 'off', fmt(afterShowOff));
    await operator(false); await sleep(400); const lifted = await read();
    check('then the operator releases theirs and the picture is lit', lifted.eff === 'off', fmt(lifted));
    await stopShow();
    // …and the other order: the operator releases first while the show's is still on
    await go(); await until(async () => (await secs()) >= 3, 10_000, 150); await operator(true); await sleep(300); await operator(false); await sleep(400);
    const showHolds = await read(); check('the operator releasing theirs does not lift the show’s (still dark until its own off event)', showHolds.eff === 'on' && showHolds.sh === 'on' && showHolds.op === 'off', fmt(showHolds));
    await stopShow();

    // -------------------------------------------------------------- the operator can lift a show blackout by hand, without touching their own
    await go(); await until(async () => (await secs()) >= 3, 10_000, 150); await sleep(300);
    await page.getByTestId('lift-show-blackout').click(); await sleep(400); const handLift = await read();
    check('"Lift the show’s blackout" lifts only the scheduled one', handLift.eff === 'off' && handLift.sh === 'off' && handLift.op === 'off', fmt(handLift));
    await stopShow();

    // -------------------------------------------------------------- jump, restart, pause/resume, stop (Lap show, blackout on in cue B)
    await load('lap.json', 'Lap show'); await page.getByTestId('show-loop-show').uncheck(); await go(); await until(async () => (await secs()) >= 12, 20_000, 150); await sleep(300);
    const inB = await read();
    await page.getByTestId('show-pause').click(); await sleep(600); const paused = await read(); await page.getByTestId('show-start').click(); await sleep(600); const resumed = await read();
    check('pause and resume keep the scheduled blackout as it was', inB.eff === 'on' && paused.eff === 'on' && resumed.eff === 'on', `${fmt(inB)} | ${fmt(paused)} | ${fmt(resumed)}`);
    await page.getByTestId('show-prev').click(); await sleep(900); const jumped = await read();
    check('jumping back to cue A puts the scheduled blackout back to the timeline (off)', jumped.eff === 'off' && jumped.sh === 'off', fmt(jumped));
    await until(async () => (await secs()) >= 12, 20_000, 150); await sleep(300); const again = await read();
    await page.getByTestId('show-restart').click(); await sleep(900); const restarted = await read();
    check('blackout comes on again in cue B, and a restart takes it off', again.eff === 'on' && restarted.eff === 'off', `${fmt(again)} → ${fmt(restarted)}`);
    await until(async () => (await secs()) >= 12, 20_000, 150); await sleep(300);
    await page.getByTestId('show-stop').click(); await sleep(600); const stopped = await read();
    check('stopping the show releases its own blackout', stopped.eff === 'off' && stopped.sh === 'off', fmt(stopped));
    await operator(true); await go(); await sleep(1500); await page.getByTestId('show-stop').click(); await sleep(500); const opSurvivesStop = await read(); await operator(false);
    check('…but a stop never releases the operator’s', opSurvivesStop.eff === 'on' && opSurvivesStop.op === 'on', fmt(opSurvivesStop));

    // -------------------------------------------------------------- emergency bypass is independent
    await operator(true); await sleep(300);
    await page.evaluate(() => document.querySelector('[data-testid="fx-quick-bypass"]')?.click()); await sleep(400);
    const bp1 = await read(); await page.evaluate(() => document.querySelector('[data-testid="fx-quick-bypass"]')?.click()); await sleep(400); const bp2 = await read();
    check('bypass on and off does not change the operator blackout', bp1.eff === 'on' && bp2.eff === 'on' && bp1.op === 'on' && bp2.op === 'on', `${fmt(bp1)} | ${fmt(bp2)}`);
    await operator(false);
    await go(); await until(async () => (await secs()) >= 12, 20_000, 150);
    await page.evaluate(() => document.querySelector('[data-testid="fx-quick-bypass"]')?.click()); await sleep(400); const sb = await read();
    await page.evaluate(() => document.querySelector('[data-testid="fx-quick-bypass"]')?.click()); await sleep(400);
    check('bypass during a scheduled blackout leaves it dark and unchanged', sb.eff === 'on' && sb.sh === 'on', fmt(sb));

    // -------------------------------------------------------------- page recovery in the middle of the blackout
    await sleep(400); await page.reload(); await sleep(4500); await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
    const offered = await until(async () => (await page.getByTestId('show-recover').count()) > 0, 15_000, 300);
    if (offered) { await page.getByTestId('show-recover').click(); await sleep(1500); }
    const recovered = await read();
    check('after a page restart the show is offered back, and the scheduled blackout is restored with it (operator state off)', Boolean(offered) && recovered.eff === 'on' && recovered.sh === 'on' && recovered.op === 'off', `${offered ? 'offered' : 'NOT offered'}; ${fmt(recovered)}`);
    await page.getByTestId('show-stop').click().catch(() => undefined); await sleep(500);
    const clean = await read(); check('and stopping afterwards leaves the projector lit', clean.eff === 'off', fmt(clean));
    const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e)); check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  }
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined); await cleanup().catch(() => undefined);
}
const failed = results.filter((r) => !r.ok);
console.log(`\nblackout${REPRO ? ' (reproduction)' : ''}: ${results.length - failed.length}/${results.length} passed`);
writeFileSync(join(work, 'e1-blackout.json'), JSON.stringify({ repro: REPRO, results }, null, 1));
process.exit(failed.length ? 1 : 0);
