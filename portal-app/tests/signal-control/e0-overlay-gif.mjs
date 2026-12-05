// E.0: does an animated, transparent GIF work as a graphic overlay in the RC2 workflow? Imported once through Overlay
// Studio, placed, drawn in the workstation AND the projector, animating, transparent, speed-controlled, persistent.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e0-overlay-gif.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 8 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 480_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e0-overlay-gif', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2000);
  const gif = Buffer.from(movingSquare(96, 72, 12, { delaysCs: [8], transparent: true }));
  await show.studio('assets');
  await page.getByTestId('overlay-lib-import').setInputFiles({ name: 'rc2 spinner.gif', mimeType: 'image/gif', buffer: gif });
  await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === 1, 30_000, 300);
  check('an animated GIF imports as overlay artwork', true);
  const card = (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').first().innerText()).replace(/\n+/g, ' · ');
  check('the library card says it is an animation, with its frame count', /anim|12/i.test(card), card);
  await show.place('rc2 spinner');
  await show.nav('Performance');
  const read = (p) => p.evaluate(async () => {
    const root = document.querySelector('[data-overlay]');
    const canvas = root?.querySelector('canvas');
    if (!canvas) return null;
    const g = document.createElement('canvas'); g.width = canvas.width; g.height = canvas.height;
    const c = g.getContext('2d', { willReadFrequently: true }); c.drawImage(canvas, 0, 0);
    const d = c.getImageData(0, 0, g.width, g.height).data;
    let clear = 0; let solid = 0; let sum = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i + 3] === 0) clear += 1; else if (d[i + 3] > 200) solid += 1; sum = (sum * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7 + d[i + 3]) >>> 0; }
    return { state: root.dataset.state, w: g.width, h: g.height, clearShare: Math.round((clear / (d.length / 4)) * 100) / 100, solidShare: Math.round((solid / (d.length / 4)) * 100) / 100, hash: sum };
  });
  await sleep(1500);
  const hashes = async (p, n = 12) => { const out = []; for (let i = 0; i < n; i += 1) { const r = await read(p); out.push(r?.hash ?? null); await sleep(90); } return out; };
  const a = await read(page); const b = await read(projector);
  check('the overlay is drawn in the workstation and on the projector, ready', a?.state === 'ready' && b?.state === 'ready', JSON.stringify({ a, b }));
  check('it keeps its transparency (some pixels clear, some solid) in both windows', a && b && a.clearShare > 0.2 && a.solidShare > 0.02 && b.clearShare > 0.2 && b.solidShare > 0.02, JSON.stringify({ a: [a?.clearShare, a?.solidShare], b: [b?.clearShare, b?.solidShare] }));
  const hw = await hashes(page); const hp = await hashes(projector);
  check('it animates: the picture changes over time in both windows', new Set(hw).size >= 3 && new Set(hp).size >= 3, `${new Set(hw).size} and ${new Set(hp).size} different frames in 12 samples`);
  // speed 0 holds the picture
  await show.studio('stack');
  const speed = page.getByLabel('rc2 spinner animation speed');
  if (!(await speed.count())) await page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li').first().locator('.sc-fx__name').click().catch(() => undefined);
  if (await speed.count()) {
    await speed.fill('0'); await sleep(700);
    const held = await hashes(page, 8);
    check('speed 0 holds the animation still', new Set(held).size === 1, `${new Set(held).size} different`);
    await speed.fill('1'); await sleep(500);
  } else check('the stack has a speed control for the instance', false, 'no “rc2 spinner speed” control');
  // restart
  await page.reload();
  await sleep(3000);
  await show.nav('Performance');
  await until(async () => (await read(page))?.state === 'ready', 15_000, 300);
  const after = await hashes(page);
  check('after a restart the GIF overlay is still placed and still animating', new Set(after).size >= 3, `${new Set(after).size} different frames`);
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e0-overlay-gif.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nE.0 GIF overlay on RC2: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
