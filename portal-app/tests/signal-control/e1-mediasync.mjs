// Tempo-synchronised media playback in the real app, in real Chrome, workstation and projector: free running is the default and
// ignores the tempo (the owner's finding); BPM, bar and half/double-time sync follow the engine BPM from 50 to 200; rapid tempo
// changes ease; several animations on different settings run at once; the cinematic's playback rate follows the tempo too;
// live feedback shows the numbers; settings persist, travel in a look and survive a restart.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-mediasync.mjs
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 16 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 960_000);
watchdog.unref?.();
const residentMB = () => { try { let kb = 0; for (const line of execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 20_000_000 }).split('\n')) if (line.includes('d0-profile-e1-mediasync')) kb += Number(line.trim().split(/\s+/)[0]) || 0; return Math.round(kb / 1024); } catch { return 0; } };
// A 12-frame, 8 cs GIF: one pass is 0.96 s. A longer one (2.4 s) for the second layer.
const GIF_S = 0.96;
const art = [
  { name: 'pulse a.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(120, 90, 12, { delaysCs: [8], transparent: true })) },
  { name: 'pulse b.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(100, 80, 12, { delaysCs: [20], transparent: true })) },
];
try {
  show = await openShow({ ids, name: 'e1-mediasync', projectorWindow: true, artwork: art });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);

  // ---------------------------------------------------------------- helpers
  const setBpm = async (bpm) => { await show.nav('Performance'); const input = page.getByTestId('bpm-input'); await input.fill(String(bpm)); await input.press('Enter'); };
  const rateOf = (win, id, ms = 1500) => win.evaluate(async ([overlayId, span]) => {
    const el = () => document.querySelector(`[data-overlay="${overlayId}"]`);
    const p0 = Number(el()?.dataset.phase); const t0 = performance.now();
    await new Promise((r) => setTimeout(r, span));
    const p1 = Number(el()?.dataset.phase);
    return (p1 - p0) / ((performance.now() - t0) / 1000);
  }, [id, ms]);
  const row = (name) => page.locator('[data-testid^="overlay-ov-"]', { hasText: name }).first();
  const idOf = async (name) => { await show.studio('stack'); return (await row(name).getAttribute('data-testid')).replace('overlay-', ''); };
  const openInstance = async (name) => { await show.studio('stack'); const r = row(name); if ((await r.locator('.sc-fx__name').getAttribute('aria-expanded')) !== 'true') await r.locator('.sc-fx__name').click(); const d = r.locator('[data-testid="instance-sync-section"]'); if (!(await d.evaluate((el) => el.open))) await d.locator('summary').click(); return r; };
  const sel = (r, label, value) => r.getByLabel(label, { exact: true }).selectOption(value);
  const range = (r, label, value) => r.getByLabel(label, { exact: true }).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const feed = async (r, key) => (await r.getByTestId(`instance-sync-${key}`).innerText()).trim();
  const within = (got, want, tol = 0.1) => Math.abs(got - want) <= Math.max(0.03, want * tol);

  await show.place('pulse a');
  const a = await idOf('pulse a');
  await sleep(1200);

  // ================================================== the finding: free running ignores the tempo
  const free = {};
  for (const bpm of [60, 200]) { await setBpm(bpm); await sleep(1200); free[bpm] = await rateOf(page, a, 1200); }
  check('the finding, reproduced: by default an animation plays at its own speed, whatever the BPM', within(free[60], 1) && within(free[200], 1), `at 60 BPM ${free[60].toFixed(2)}×, at 200 BPM ${free[200].toFixed(2)}×`);
  const freeProjector = await rateOf(projector, a, 1200);
  check('and the projector agrees', within(freeProjector, 1), `${freeProjector.toFixed(2)}×`);

  // ================================================== BPM synchronised (reference BPM)
  let r = await openInstance('pulse a');
  await sel(r, 'instance playback sync mode', 'bpm');
  await r.getByTestId('instance-sync-ref').fill('100');
  await range(r, 'this animation tempo smoothing', 0);
  await sleep(500);
  const table = [];
  for (const bpm of [50, 100, 150, 200]) {
    await setBpm(bpm); await sleep(2200);
    const ws = await rateOf(page, a, 1500); const pj = await rateOf(projector, a, 1500);
    table.push({ bpm, want: Math.min(2, bpm / 100), ws: Number(ws.toFixed(3)), pj: Number(pj.toFixed(3)) });
  }
  await openInstance('pulse a');
  for (const t of table) check(`BPM sync at ${t.bpm} BPM (reference 100): ${t.want.toFixed(2)}×${t.bpm === 200 ? ' (flash safety caps speed at 2×)' : ''}`, within(t.ws, t.want, 0.08) && within(t.pj, t.want, 0.08), `workstation ${t.ws}×, projector ${t.pj}×`);

  // ================================================== live feedback
  await setBpm(150); await sleep(2000);
  r = await openInstance('pulse a');
  const eff = Number((await feed(r, 'effective')).replace('×', ''));
  check('live feedback shows the effective speed, the engine BPM and the reference', within(eff, 1.5, 0.08) && /150/.test(await feed(r, 'engine')) && /100/.test(await r.getByTestId('instance-sync-feedback').innerText()), `effective ${eff}×; ${(await r.getByTestId('instance-sync-feedback').innerText()).replace(/\n/g, ' · ').slice(0, 220)}`);
  check('the status says how the speed was reached', /150\.0 BPM ÷ reference 100\.0 BPM/.test(await feed(r, 'status')), await feed(r, 'status'));

  // ================================================== half time and double time
  await setBpm(100); await sleep(1500);
  r = await openInstance('pulse a');
  await sel(r, 'instance half or double time', '0.5'); await sleep(2000);
  const half = await rateOf(page, a, 1500);
  await sel(r, 'instance half or double time', '2'); await sleep(2000);
  const dbl = await rateOf(page, a, 1500);
  check('half time halves the speed and double time doubles it (at 100 BPM, reference 100)', within(half, 0.5, 0.1) && within(dbl, 2, 0.1), `half ${half.toFixed(2)}×, double ${dbl.toFixed(2)}×`);
  await sel(r, 'instance half or double time', '1');

  // ================================================== musical loop lengths
  await sel(r, 'instance playback sync mode', 'bar'); await sleep(400);
  const loops = [];
  for (const [bpm, loop, label] of [[120, 'bar', 'one bar'], [200, 'bar', 'one bar'], [100, '2', 'two beats'], [150, '2bar', 'two bars']]) {
    await setBpm(bpm); r = await openInstance('pulse a');
    await sel(r, 'instance loop length', loop === '2' ? 'bar' : loop); // bar mode offers bar-based lengths
    if (loop === '2') { await sel(r, 'instance playback sync mode', 'beat'); await sleep(300); await sel(r, 'instance loop length', '2'); }
    await sleep(2200);
    const loopSec = (loop === 'bar' ? 4 : loop === '2' ? 2 : 8) * 60 / bpm;
    const want = Math.min(2, Math.max(0.25, GIF_S / loopSec));
    const got = await rateOf(page, a, 1500);
    loops.push({ label, bpm, want, got });
    if (loop === '2') await sel(r, 'instance playback sync mode', 'bar');
  }
  for (const l of loops) check(`${l.label} at ${l.bpm} BPM: one pass of the 0.96 s GIF fits the loop (${l.want.toFixed(2)}×)`, within(l.got, l.want, 0.1), `measured ${l.got.toFixed(2)}×`);
  r = await openInstance('pulse a');
  check('the readout names the musical loop and its length in seconds', /Two bars = \d+\.\d\d s/.test(await r.getByTestId('instance-sync-feedback').innerText()), (await r.getByTestId('instance-sync-feedback').innerText()).replace(/\n/g, ' · ').slice(0, 200));

  // minimum speed and the flash-safety cap
  await setBpm(50); r = await openInstance('pulse a'); await sel(r, 'instance playback sync mode', 'bar'); await sel(r, 'instance loop length', '4bar'); await sleep(2500);
  const slowest = await rateOf(page, a, 1500);
  check('the minimum speed holds (0.25×) when the loop is far longer than the animation', within(slowest, 0.25, 0.12) && /Limited/.test(await feed(r, 'status')), `${slowest.toFixed(2)}×; ${await feed(r, 'status')}`);

  // ================================================== rapid tempo changes ease
  await sel(r, 'instance playback sync mode', 'bpm'); await range(r, 'this animation tempo smoothing', 0.7); await sleep(500);
  const samples = []; const tempos = [60, 180, 90, 200, 70, 160];
  const started = Date.now(); let i = 0;
  while (Date.now() - started < 9000) {
    if ((Date.now() - started) / 1500 >= i + 1 || i === 0) { await setBpm(tempos[i % tempos.length]); await openInstance('pulse a'); i += 1; }
    samples.push(Number((await feed(r, 'effective')).replace('×', '')));
    await sleep(100);
  }
  let worst = 0; for (let k = 1; k < samples.length; k += 1) worst = Math.max(worst, Math.abs(samples[k] - samples[k - 1]));
  check('through rapid tempo changes (60 → 180 → 90 → 200 → 70 → 160 BPM) the speed eases: no step bigger than the limit', samples.length > 40 && worst <= 0.6, `${samples.length} readings, biggest step between readings ${worst.toFixed(2)}×`);

  // ================================================== several animations at once, each on its own settings
  await sel(r, 'instance playback sync mode', 'bpm'); await range(r, 'this animation tempo smoothing', 0);
  await show.place('pulse b'); await show.place('pulse a'); await show.place('pulse b');
  await setBpm(120); await sleep(800);
  await show.studio('stack');
  const rows = page.locator('[data-testid^="overlay-ov-"]');
  const names = await rows.evaluateAll((els) => els.map((e) => ({ id: e.dataset.testid.replace('overlay-', ''), name: e.dataset.name ?? '' })));
  check('four animations are on the picture', names.length === 4, JSON.stringify(names.map((n) => n.name)));
  const planned = [{ mode: 'free', want: 1 }, { mode: 'bpm', ref: 60, want: 2 }, { mode: 'bpm', ref: 240, want: 0.5 }, { mode: 'bar', loop: '2bar', want: Math.min(2, Math.max(0.25, 2.4 / 16)) }];
  const expected = [];
  for (let k = 0; k < 4; k += 1) {
    const rowK = rows.nth(k);
    if ((await rowK.locator('.sc-fx__name').getAttribute('aria-expanded')) !== 'true') await rowK.locator('.sc-fx__name').click();
    const d = rowK.locator('[data-testid="instance-sync-section"]'); if (!(await d.evaluate((el) => el.open))) await d.locator('summary').click();
    const plan = planned[k]; const nm = await rowK.locator('.sc-fx__name span').first().innerText();
    await rowK.getByLabel('instance playback sync mode').selectOption(plan.mode);
    if (plan.ref) await rowK.getByTestId('instance-sync-ref').fill(String(plan.ref));
    if (plan.loop) await rowK.getByLabel('instance loop length').selectOption(plan.loop);
    if (plan.mode !== 'free') await rowK.locator('input[aria-label="this animation tempo smoothing"]').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0'); el.dispatchEvent(new Event('input', { bubbles: true })); });
    expected.push({ id: names[k].id, nm, ...plan });
    await rowK.locator('.sc-fx__name').click();
  }
  await sleep(2500);
  const measured = [];
  for (const e of expected) {
    // pulse b (the 20 cs GIF) lasts 2.4 s, pulse a 0.96 s: the bar case above assumes the long one; pick by name when computing.
    measured.push({ ...e, ws: await rateOf(page, e.id, 1500), pj: await rateOf(projector, e.id, 1500) });
  }
  const barRow = measured.find((m) => m.mode === 'bar'); const dur = /pulse b/i.test(barRow.nm) ? 2.4 : 0.96;
  barRow.want = Math.min(2, Math.max(0.25, dur / 4)); // two bars at 120 BPM last 4 s
  for (const m of measured) check(`layer "${m.nm}" on ${m.mode}${m.ref ? ` (reference ${m.ref} BPM)` : ''}${m.loop ? ` (${m.loop})` : ''}: ${m.want.toFixed(2)}× in both windows`, within(m.ws, m.want, 0.12) && within(m.pj, m.want, 0.12), `workstation ${m.ws.toFixed(2)}×, projector ${m.pj.toFixed(2)}×`);
  await show.removeAll(); await sleep(300);

  // ================================================== the cinematic follows the tempo too
  await show.take('002'); await sleep(2500);
  const videoRate = (win) => win.evaluate(() => { const v = [...document.querySelectorAll('video')].filter((x) => x.readyState >= 2 && x.videoWidth > 0).sort((p, q) => q.videoWidth - p.videoWidth)[0]; return v ? { rate: v.playbackRate, seeking: window.__seeks ?? 0 } : null; });
  for (const win of [page, projector]) await win.evaluate(() => { window.__seeks = 0; for (const v of document.querySelectorAll('video')) v.addEventListener('seeking', () => { window.__seeks += 1; }); });
  await setBpm(140); await sleep(800);
  const baseline = await videoRate(page);
  await setBpm(70); await sleep(1500);
  const freeCinematic = await videoRate(page);
  check('the cinematic plays at 1× at 140 and at 70 BPM while sync is off (default)', within(baseline.rate, 1, 0.02) && within(freeCinematic.rate, 1, 0.02), `${baseline.rate}× / ${freeCinematic.rate}×`);
  await show.nav('Performance');
  await page.getByTestId('media-tempo-sync-summary').click();
  await page.getByTestId('media-sync-global-section').locator('summary').click();
  await page.getByLabel('Synchronise all compatible animations').check().catch(() => undefined);
  await page.getByLabel('global playback sync mode').selectOption('bpm');
  await page.getByTestId('media-sync-global-ref').fill('140');
  await page.locator('input[aria-label="Workstation tempo smoothing"]').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  const cinema = [];
  for (const bpm of [70, 100, 140, 180, 200]) {
    await setBpm(bpm); await sleep(3000);
    const w = await videoRate(page); const p = await videoRate(projector);
    const time = await projector.evaluate(async () => { const v = [...document.querySelectorAll('video')].filter((x) => x.readyState >= 2 && x.videoWidth > 0).sort((p0, q) => q.videoWidth - p0.videoWidth)[0]; const t0 = v.currentTime; const w0 = performance.now(); await new Promise((r) => setTimeout(r, 2500)); const d = v.currentTime - t0; return d < 0 ? null : d / ((performance.now() - w0) / 1000); });
    cinema.push({ bpm, want: Math.min(2, bpm / 140), ws: w?.rate, pj: p?.rate, advance: time });
  }
  for (const c of cinema) check(`cinematic at ${c.bpm} BPM (reference 140): ${c.want.toFixed(2)}×${c.bpm === 200 ? ' (flash safety cap)' : ''} in both windows`, within(c.ws, c.want, 0.05) && within(c.pj, c.want, 0.05) && (c.advance === null || within(c.advance, c.want, 0.12)), `workstation ${c.ws?.toFixed(2)}×, projector ${c.pj?.toFixed(2)}× (playhead advance ${c.advance?.toFixed(2) ?? 'across the loop'}×)`);
  const gp = await page.getByTestId('media-sync-global-feedback').innerText();
  check('the Sync Engine shows the cinematic’s original and effective speed, engine BPM and status', /Original speed\s*1\.00×/.test(gp) && /Effective speed\s*\d\.\d\d×/.test(gp) && /200\.0 BPM/.test(gp), gp.replace(/\n/g, ' · ').slice(0, 240));
  const seeks = { ws: (await videoRate(page)).seeking, pj: (await videoRate(projector)).seeking };
  check('changing the tempo does not make the video seek (no decoder churn)', seeks.ws <= 4 && seeks.pj <= 4, `${seeks.ws} seeks in the workstation, ${seeks.pj} on the projector over five tempo changes`);
  check('the Sync Engine says plainly that effects and media are different things', /times effects/.test(await page.getByTestId('sync-effect-note').innerText()) && /pictures and video play/.test(await page.getByTestId('media-tempo-sync').innerText()));

  // ---- turning it off returns every cinematic to its own speed
  await page.getByLabel('Synchronise all compatible animations').uncheck();
  await sleep(1500);
  check('switching it off returns the cinematic to 1×', within((await videoRate(page)).rate, 1, 0.02) && within((await videoRate(projector)).rate, 1, 0.02));

  // ================================================== persistence, looks, restart
  await page.getByLabel('Synchronise all compatible animations').check(); await sleep(600);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Look name').fill('Tempo look'); await page.getByTestId('look-save').click();
  check('a complete look saves with the sync setting in it', await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Tempo look'), 8000, 150));
  // (the Media tempo sync section is collapsed whenever the page is opened afresh)
  const syncBox = async () => { await show.nav('Performance'); const open = await page.getByTestId('media-tempo-sync').evaluate((e) => e.open); if (!open) await page.getByTestId('media-tempo-sync-summary').click(); return page.getByLabel('Synchronise all compatible animations'); };
  await (await syncBox()).uncheck(); await sleep(500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Take Tempo look live').click(); await sleep(1500);
  check('recalling the look restores the sync setting', await (await syncBox()).isChecked());
  await page.reload(); await sleep(4000);
  check('after a restart the setting is still there', await (await syncBox()).isChecked());
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  const mem = residentMB();
  console.log(JSON.stringify({ table, loops, cinema, residentMB: mem }));
  writeFileSync(join(work, 'e1-mediasync.json'), JSON.stringify({ results, table, loops, cinema, residentMB: mem }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((x) => !x.ok);
console.log(`\nmedia sync: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
