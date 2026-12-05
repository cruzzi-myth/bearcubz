// The Show Builder's interactive timeline in the real app (Stage J.3): drag-and-drop cue reordering, dragging a cue's edge to change its length,
// dragging an event marker, zoom, horizontal scrolling, snap to the second and to the beat grid, the playhead, the current and upcoming cue
// highlighted, and undo and redo for every one of those. Each drag is checked against the exact numbers the editor shows, so the typed
// alternative and the dragged result are the same data. Simulated; no hardware.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e2-shows-timeline.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 8 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 8 * 60_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e2-shows-timeline', projectorWindow: false });
  const { page } = show;
  const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const num = (label, value) => page.getByLabel(label, { exact: true }).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const names = async () => (await page.locator('[data-testid^="show-block-"]').allInnerTexts()).map((t) => t.split('\n')[0].replace(/^\d+\.\s*/, '').trim());
  const duration = async () => Number(await page.getByLabel('Cue length in seconds', { exact: true }).inputValue());
  const widthOf = async (i) => (await page.getByTestId(`show-block-${i}`).boundingBox())?.width ?? 0;

  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await page.getByTestId('show-new').click(); await sleep(300);
  for (let i = 0; i < 2; i += 1) await page.getByTestId('cue-add').click();
  for (const [i, n] of [[0, 'Alpha'], [1, 'Bravo'], [2, 'Charlie']]) { await page.getByTestId(`show-block-${i}`).click(); await page.getByLabel('Cue name').fill(n); await num('Cue length in seconds', 6); }
  check('three cues named Alpha, Bravo, Charlie', JSON.stringify(await names()) === '["Alpha","Bravo","Charlie"]', JSON.stringify(await names()));

  // drag and drop
  await page.getByTestId('show-block-2').dragTo(page.getByTestId('show-block-0')); await sleep(300);
  check('dragging Charlie onto Alpha reorders the cues (Charlie first)', (await names())[0] === 'Charlie' && (await names()).length === 3, JSON.stringify(await names()));
  await page.getByTestId('show-undo').click(); await sleep(200);
  check('Undo puts the order back', JSON.stringify(await names()) === '["Alpha","Bravo","Charlie"]', JSON.stringify(await names()));
  await page.getByTestId('show-redo').click(); await sleep(200);
  check('Redo does the move again', (await names())[0] === 'Charlie', JSON.stringify(await names()));
  await page.getByTestId('show-undo').click(); await sleep(200);

  // resize by dragging the edge: 6 s at 8 px per second; +60 px is +7.5 s, snapped to the second
  await page.getByTestId('show-block-0').click(); const before = await duration();
  const h = await page.getByTestId('show-resize-0').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down(); await page.mouse.move(h.x + h.width / 2 + 30, h.y + h.height / 2, { steps: 4 }); await page.mouse.move(h.x + h.width / 2 + 60, h.y + h.height / 2, { steps: 4 }); await page.mouse.up(); await sleep(300);
  const after = await duration();
  check('dragging a cue’s edge changes its length, snapped to whole seconds, and the typed box shows the same number', after > before && Number.isInteger(after), `${before} → ${after}`);
  await page.getByTestId('show-undo').click(); await sleep(200); await page.getByTestId('show-block-0').click();
  check('Undo restores the length', (await duration()) === before, `${await duration()}`);

  // snap to the beat grid: at 120 BPM a beat is 0.5 s, so a dragged length is a multiple of 0.5
  await page.getByTestId('show-snap').selectOption('beat');
  const h2 = await page.getByTestId('show-resize-0').boundingBox();
  await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2); await page.mouse.down(); await page.mouse.move(h2.x + h2.width / 2 + 23, h2.y + h2.height / 2, { steps: 5 }); await page.mouse.up(); await sleep(300);
  const bpm = Number((await page.getByTestId('show-snap').locator('option:checked').innerText()).match(/\(([\d.]+) BPM/)?.[1] ?? 0); const beat = 60 / bpm; const d3 = await duration();
  check('with beat-grid snap a dragged length lands on a beat line', bpm > 0 && Math.abs(d3 / beat - Math.round(d3 / beat)) < 0.02, `${d3} s at ${bpm} BPM (beat ${beat.toFixed(3)} s)`);
  await page.getByTestId('show-undo').click(); await sleep(150); await page.getByTestId('show-snap').selectOption('second');

  // event marker drag
  await page.getByTestId('show-block-0').click(); await page.getByTestId('event-add-atmosphere').click(); await sleep(250);
  const t0 = Number(await page.getByLabel('Event 1 time in seconds', { exact: true }).inputValue()); const len = await duration();
  const mk = await page.getByTestId('show-marker').first().boundingBox(); const blk = await page.getByTestId('show-block-0').boundingBox();
  await page.evaluate(() => { window.__px = []; for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragstart', 'lostpointercapture']) document.addEventListener(t, (e) => window.__px.push(`${t}@${Math.round(e.clientX)}`), true); });
  await page.mouse.move(mk.x + mk.width / 2, mk.y + mk.height / 2); await page.mouse.down(); await page.mouse.move(blk.x + blk.width * 0.3, mk.y + mk.height / 2, { steps: 6 }); await sleep(200); await page.mouse.up(); await sleep(300);
  const t1 = Number(await page.getByLabel('Event 1 time in seconds', { exact: true }).inputValue());
  console.log('DIAG events', JSON.stringify(await page.evaluate(() => window.__px)));
  console.log('DIAG after', JSON.stringify(await page.evaluate(() => ({ markerLeft: document.querySelector('[data-testid="show-marker"]')?.style.left, input: document.querySelector('input[aria-label="Event 1 time in seconds"]')?.value, title: document.querySelector('[data-testid="show-marker"]')?.title }))));
  console.log('DIAG marker drag', JSON.stringify({ snap: await page.getByTestId('show-snap').inputValue(), marker: mk, block: blk, dataAt: await page.getByTestId('show-marker').first().getAttribute('data-at') }));
  check('dragging an event marker moves the event in time (the number in the list changes with it)', t1 < t0 && t1 >= 0 && Math.abs(t1 - 0.3 * len) <= 1.01, `${t0} s → ${t1} s of a ${len} s cue (aimed at ${(0.3 * len).toFixed(1)} s)`);
  await page.getByTestId('show-undo').click(); await sleep(200);
  check('Undo puts the event back', Number(await page.getByLabel('Event 1 time in seconds', { exact: true }).inputValue()) === t0);

  // zoom and scroll
  const w1 = await widthOf(0);
  await page.getByTestId('show-zoom').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '30'); el.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(200);
  const w2 = await widthOf(0);
  check('zoom widens the cues in proportion', w2 > w1 * 2.5, `${w1.toFixed(0)} px → ${w2.toFixed(0)} px`);
  for (let i = 0; i < 8; i += 1) await page.getByTestId('cue-add').click();
  const scroll = await page.getByTestId('show-scroll').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  check('a long show scrolls horizontally instead of squeezing', scroll.sw > scroll.cw, JSON.stringify(scroll));
  await page.getByTestId('show-scroll').evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  check('the timeline can be scrolled to the end', (await page.getByTestId('show-scroll').evaluate((el) => el.scrollLeft)) > 0);

  // playhead and highlighting
  await page.getByTestId('show-zoom').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '8'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByTestId('show-mode-automatic').check(); await page.getByTestId('show-start').click(); await sleep(700);
  check('the playhead appears when the show runs', (await page.getByTestId('show-playhead').count()) === 1);
  const p1 = (await page.getByTestId('show-playhead').boundingBox()).x; await sleep(2200); const p2 = (await page.getByTestId('show-playhead').boundingBox()).x;
  check('the playhead moves right in step with the clock (about 8 px a second)', p2 - p1 > 8 && p2 - p1 < 40, `${(p2 - p1).toFixed(1)} px in 2.2 s`);
  check('the current cue is marked, and the one after it is marked as up next', (await page.locator('[data-testid^="show-block-"][data-current="true"]').count()) === 1 && (await page.locator('[data-testid^="show-block-"][data-upcoming="true"]').count()) === 1);
  await page.getByTestId('show-next').click(); await sleep(600);
  const cur = await page.locator('[data-testid^="show-block-"][data-current="true"]').getAttribute('data-testid');
  check('the highlight follows Next cue', cur === 'show-block-1', cur ?? 'none');
  await page.getByTestId('show-stop').click();

  // numeric editing remains
  await page.getByTestId('show-block-1').click(); await num('Cue length in seconds', 12);
  check('typing an exact length still works', (await duration()) === 12);

  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e2-shows-timeline.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nshows-timeline: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
