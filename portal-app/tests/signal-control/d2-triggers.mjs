// Effect activation measured in both windows, in milliseconds: smooth switching on and off, a timed press (Fire), and the
// beat trigger at a set tempo. The windows show how far on the effects are as canvas.dataset.mix (0..1).
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES
//   node --env-file=<.env.integration> tests/signal-control/d2-triggers.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const measured = {};
try {
  show = await openShow({ ids, name: 'triggers', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  const row = page.getByTestId('fx-hue');
  const enable = row.getByLabel('Enable Hue shift');
  await enable.setChecked(false);
  await sleep(900);

  /** Samples one window's mix every 8 ms for `ms`, returning [{t, mix}]. Runs inside the page so the sampling is not slowed by the test connection. */
  const sample = (p, ms) => p.evaluate((span) => new Promise((resolve) => {
    const out = []; const t0 = performance.now();
    const tick = () => { const now = performance.now() - t0; out.push({ t: Math.round(now), mix: Number(document.querySelector('canvas[data-mix]')?.dataset.mix ?? -1) }); if (now < span) setTimeout(tick, 8); else resolve(out); };
    tick();
  }), ms);
  const span = (series, level) => { const on = series.filter((s) => s.mix >= level); return on.length ? { start: on[0].t, end: on.at(-1).t, width: on.at(-1).t - on[0].t } : null; };
  const both = (ms, act) => Promise.all([sample(page, ms), sample(projector, ms), (async () => { await sleep(120); await act(); })()]).then(([a, b]) => ({ workstation: a, projector: b }));

  // ---------------------------------------------------------------- smooth switching (no activation set: the short default)
  const rises = []; const falls = [];
  for (let n = 0; n < 4; n += 1) {
    const up = await both(900, () => enable.setChecked(true));
    const down = await both(1200, () => enable.setChecked(false));
    for (const side of ['workstation', 'projector']) {
      const s = up[side]; const from = s.find((x) => x.mix > 0.02); const full = s.find((x) => x.mix >= 0.98);
      if (from && full) rises.push(full.t - from.t);
      const d = down[side]; const start = d.find((x, i) => i > 0 && x.mix < d[i - 1].mix - 0.01 || x.mix < 0.98 && x.t > 150); const zero = d.find((x) => x.t > 150 && x.mix <= 0.001);
      const peak = d.filter((x) => x.t > 100).find((x) => x.mix < 0.98);
      if (peak && zero) falls.push(zero.t - peak.t);
    }
  }
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  measured.smoothSwitchOnMs = { n: rises.length, median: median(rises), max: Math.max(...rises) };
  measured.smoothSwitchOffMs = { n: falls.length, median: median(falls), max: Math.max(...falls) };
  check('switching an effect on eases in over roughly 0.14 s, not instantly and not slowly (both windows)', rises.length >= 6 && median(rises) >= 70 && median(rises) <= 330, JSON.stringify(measured.smoothSwitchOnMs));
  check('switching it off eases out over roughly 0.22 s (both windows)', falls.length >= 6 && median(falls) >= 100 && median(falls) <= 450, JSON.stringify(measured.smoothSwitchOffMs));

  // ---------------------------------------------------------------- a timed press
  await row.locator('button.sc-fx__name').click();
  await page.getByLabel('Hue shift activation').selectOption('timed');
  await page.getByLabel('Hue shift length').fill('600');
  await enable.setChecked(true);
  await sleep(700);
  const idle = await sample(projector, 400);
  check('armed, a timed effect does nothing until it is fired', idle.every((s) => s.mix === 0), `most ${Math.max(...idle.map((s) => s.mix))}`);
  const widths = [];
  for (let n = 0; n < 3; n += 1) {
    const r = await both(1600, () => page.getByRole('button', { name: 'Fire Hue shift' }).click());
    for (const side of ['workstation', 'projector']) { const w = span(r[side], 0.5); if (w) widths.push({ side, width: w.width, start: w.start }); }
    await sleep(400);
  }
  measured.timedWidthMs = widths.map((w) => w.width);
  check('each press ran the effect in both windows (6 of 6)', widths.length === 6, `${widths.length}`);
  check('…for about the set 600 ms (within 150 ms)', widths.every((w) => Math.abs(w.width - 600) <= 150), JSON.stringify(widths.map((w) => w.width)));
  check('…and the projector followed the workstation within 150 ms', [0, 1, 2].every((i) => { const a = widths.filter((w) => w.side === 'workstation')[i]; const b = widths.filter((w) => w.side === 'projector')[i]; return a && b && Math.abs(a.start - b.start) <= 150; }));

  // ---------------------------------------------------------------- the beat
  await page.getByLabel('Hue shift activation').selectOption('beat');
  await page.getByLabel('Hue shift beats between launches').selectOption('2');
  await page.getByLabel('Hue shift length').fill('300');
  await page.getByTestId('engine-tab-audio').click();
  const bpm = page.getByTestId('bpm-input');
  await bpm.fill('120'); await bpm.press('Enter');
  await sleep(600);
  await page.getByTestId('engine-tab-fx').click();
  const beat = await Promise.all([sample(page, 8000), sample(projector, 8000)]);
  const pulses = (s) => { const out = []; let inPulse = null; for (const x of s) { if (x.mix >= 0.5 && inPulse === null) inPulse = x.t; if (x.mix < 0.5 && inPulse !== null) { out.push({ start: inPulse, width: x.t - inPulse }); inPulse = null; } } return out; };
  const [pa, pb] = beat.map(pulses);
  measured.beatPulses = { workstation: pa.length, projector: pb.length, widthsMs: pa.map((p) => p.width), gapsMs: pa.slice(1).map((p, i) => p.start - pa[i].start) };
  check('on the beat at 120 BPM every 2 beats, the effect pulses about once a second in both windows (8 s: 7 to 9 pulses)', pa.length >= 7 && pa.length <= 9 && pb.length >= 7 && pb.length <= 9, JSON.stringify({ workstation: pa.length, projector: pb.length }));
  check('…each pulse about 300 ms long', pa.slice(1, -1).every((p) => Math.abs(p.width - 300) <= 120), JSON.stringify(pa.map((p) => p.width)));
  check('…evenly spaced (every pulse 1 s ± 150 ms after the one before)', measured.beatPulses.gapsMs.every((g) => Math.abs(g - 1000) <= 150), JSON.stringify(measured.beatPulses.gapsMs));
  check('…never more than three a second: the flash limit', measured.beatPulses.gapsMs.every((g) => g >= 334));

  // A fast tempo must be slowed, not obeyed: 240 BPM every beat would be 4 a second.
  await page.getByTestId('engine-tab-audio').click();
  await bpm.fill('240'); await bpm.press('Enter');
  await page.getByTestId('engine-tab-fx').click();
  // The panel was left and re-entered, so its rows are closed again: open the row to reach its controls.
  if (!(await page.getByLabel('Hue shift beats between launches').count())) await page.getByTestId('fx-hue').locator('.sc-fx__name').click();
  await page.getByLabel('Hue shift beats between launches').selectOption('1');
  await sleep(600);
  const fast = await sample(projector, 6000);
  const fp = pulses(fast);
  measured.fastBeat = { pulses: fp.length, gapsMs: fp.slice(1).map((p, i) => p.start - fp[i].start) };
  check('at 240 BPM on every beat the launches are held to three a second (no gap under 334 ms)', fp.length >= 6 && measured.fastBeat.gapsMs.every((g) => g >= 330), JSON.stringify(measured.fastBeat));
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'd2-triggers.json'), JSON.stringify({ measured, results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 3).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ntriggers: ${results.length - failed.length}/${results.length} passed · ${JSON.stringify(measured)}`);
process.exit(failed.length ? 1 : 0);
