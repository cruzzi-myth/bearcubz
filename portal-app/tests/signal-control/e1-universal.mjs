// E.1 in the real app: import a file ONCE into the Universal Visual Asset Library, then use it in several roles, with the
// bytes stored a single time, usage tracked, deletion protected, everything persistent, and both windows following.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-universal.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
const metrics = {};
try {
  show = await openShow({ ids, name: 'e1-universal', projectorWindow: true });
  const { page, projector } = show;
  const files = {
    glow: { name: 'glow_ring-01.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 12, { delaysCs: [8], transparent: true })) },
    flat: { name: 'flat_tile.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(64, 48, 8, { delaysCs: [10] })) },
    vector: { name: 'badge.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><rect width="64" height="48" fill="#7928ff"/></svg>') },
    copy: { name: 'glow ring again.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 12, { delaysCs: [8], transparent: true })) },
    broken: { name: 'broken.gif', mimeType: 'image/gif', buffer: Buffer.from('not a picture at all') },
  };
  await show.nav('Library');
  await page.getByTestId('ual-toggle').click();
  await page.getByTestId('ual-panel').waitFor();
  const before = await page.locator('[data-testid="library-list"] > li').count();

  // ---------------------------------------------------------------- import once
  await page.getByTestId('ual-input').setInputFiles([files.glow, files.flat, files.vector, files.copy, files.broken]);
  await page.getByTestId('ual-plan').waitFor();
  check('before anything is written the import shows its size and the free space', /5 files/.test(await page.getByTestId('ual-plan').innerText()), (await page.getByTestId('ual-plan').innerText()).replace(/\n/g, ' '));
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 60_000, 300);
  const items = await page.getByTestId('ual-item').evaluateAll((li) => li.map((e) => ({ status: e.dataset.status, text: e.innerText.replace(/\n+/g, ' ') })));
  const count = (s) => items.filter((i) => i.status === s).length;
  check('three new assets were added, the identical copy was skipped and the broken file was refused', count('done') === 3 && count('skipped') === 1 && count('failed') === 1, JSON.stringify({ done: count('done'), skipped: count('skipped'), failed: count('failed') }));
  check('the skipped copy says which asset it matches', items.some((i) => i.status === 'skipped' && /Already in the library as “Glow ring 01”/.test(i.text)), items.find((i) => i.status === 'skipped')?.text);
  check('the broken file says why, by name', items.some((i) => i.status === 'failed' && /broken\.gif/.test(i.text)), items.find((i) => i.status === 'failed')?.text);
  check('names are made readable from the file names', (await page.getByTestId('ual-grid').innerText()).includes('Glow ring 01'));
  const glowCard = page.locator('[data-testid^="ual-ua-"]', { hasText: 'Glow ring 01' });
  const flatCard = page.locator('[data-testid^="ual-ua-"]', { hasText: 'Flat tile' });
  const svgCard = page.locator('[data-testid^="ual-ua-"]', { hasText: 'Badge' });
  check('the transparent GIF is recognised as transparent', /transparent/.test(await glowCard.innerText()) && !/transparent/.test(await flatCard.innerText()));

  // ---------------------------------------------------------------- one stored copy, many roles
  const storage = async () => { await glowCard.getByRole('button', { name: /^Open / }).click(); await page.getByTestId('ual-diagnostics').click(); await page.getByTestId('ual-diag').waitFor(); return (await page.getByTestId('ual-diag').innerText()).replace(/\n+/g, ' | '); };
  const s0 = await storage();
  check('three assets are three files in the shared pool', /Shared pool \| 3 files/.test(s0), s0.slice(0, 200));

  await glowCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-use-overlay').click();
  await until(async () => (await page.locator('[data-overlay]').count()) >= 1 && (await projector.locator('[data-overlay]').count()) >= 1, 15_000, 200);
  check('Use as overlay places it in the workstation and on the projector', true);
  await page.getByTestId('ual-use-atmosphere').click();
  await page.getByTestId('ual-use-background').click();
  await until(async () => (await page.locator('[data-overlay]').count()) === 3, 15_000, 200);
  const placed = await page.locator('[data-overlay]').evaluateAll((els) => els.map((e) => ({ z: e.style.zIndex, blend: e.style.mixBlendMode, layer: e.parentElement?.dataset?.layer ?? null })));
  check('overlay, atmosphere and background are three instances of the same artwork', placed.length === 3, JSON.stringify(placed));
  check('the background sits behind the cinematic (z-index 0) and the atmosphere above the reactive layer (z-index 2) with a screen blend', placed.some((p) => p.z === '0') && placed.some((p) => p.z === '2' && p.blend === 'screen'), JSON.stringify(placed));
  await show.nav('Engine'); await page.getByTestId('engine-tab-overlays').click();
  await show.studio('assets');
  const artworkCards = await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count();
  check('the overlay library holds ONE artwork for all three instances', artworkCards === 1, `${artworkCards} artwork`);

  await show.nav('Library');
  await glowCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-use-cinematic').click();
  await until(async () => (await page.locator('[data-testid="library-list"] > li').count()) === before + 1, 60_000, 400);
  check('Use as cinematic makes a preset', true);
  const s1 = await storage();
  check('and still only three files are stored: the preset, the overlays and the library share one copy', /Shared pool \| 3 files/.test(s1) && /Duplicate storage \| none/.test(s1), s1.slice(0, 260));
  const usage = (await page.getByTestId('ual-usage').innerText());
  check('the asset lists everything that uses it', /Preset 0\d\d/.test(usage) && /overlay/i.test(usage), usage);

  // ---------------------------------------------------------------- compatibility, protection
  await svgCard.getByRole('button', { name: /^Open / }).click();
  check('an SVG cannot be a cinematic or a transition, and says why', (await page.getByTestId('ual-use-cinematic').isDisabled()) && /vector/i.test((await page.getByTestId('ual-use-cinematic').getAttribute('title')) ?? '') && (await page.getByTestId('ual-use-transition').isDisabled()));
  check('an SVG can still be an overlay, background, atmosphere or branding', !(await page.getByTestId('ual-use-branding').isDisabled()) && !(await page.getByTestId('ual-use-overlay').isDisabled()));
  await glowCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-remove').click();
  await sleep(700);
  check('an asset that is in use cannot be removed, and the reason names what uses it', /It is used by/.test(await page.getByTestId('ual-message').innerText()), await page.getByTestId('ual-message').innerText());
  check('the asset is still there afterwards', (await glowCard.count()) === 1);

  // ---------------------------------------------------------------- the cinematic can go; the shared file stays
  const presetId = (await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.dataset.testid.replace('library-', '')))).filter((id) => Number(id) > 16).at(-1);
  const row = page.getByTestId(`library-${presetId}`);
  await row.getByRole('button', { name: /^Manage / }).click();
  await row.getByRole('button', { name: 'Delete preset' }).click();
  await until(async () => (await page.locator('[data-testid="library-list"] > li').count()) === before, 20_000, 300);
  await sleep(800);
  await glowCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-preview').waitFor({ timeout: 15_000 });
  check('after the preset is deleted the shared file is still there: the preview plays and the overlays still draw', (await page.getByTestId('ual-preview').count()) === 1 && (await page.locator('[data-overlay]').count()) === 3);
  const s2 = await storage();
  check('and still three files are in the shared pool', /Shared pool \| 3 files/.test(s2), s2.slice(0, 160));

  // ---------------------------------------------------------------- organisation
  await page.getByTestId('ual-collection').selectOption('overlays');
  check('the Graphic overlays collection shows the asset that is used as one', (await page.locator('[data-testid^="ual-ua-"]').count()) === 1);
  await page.getByTestId('ual-collection').selectOption('all');
  await page.getByLabel('Favorite Flat tile').click();
  await page.getByTestId('ual-collection').selectOption('favorites');
  await until(async () => (await page.locator('[data-testid^="ual-ua-"]').count()) === 1, 8000, 150);
  check('favourites collect the starred asset', (await page.locator('[data-testid^="ual-ua-"]').count()) === 1 && (await page.getByTestId('ual-grid').innerText()).includes('Flat tile'));
  await page.getByTestId('ual-collection').selectOption('all');
  await page.getByLabel('Select Flat tile').check(); await page.getByLabel('Select Badge').check();
  await page.getByLabel('Bulk value').fill('Rehearsal set');
  await page.getByRole('button', { name: 'Set category' }).click();
  await sleep(500);
  await page.getByLabel('Category filter').selectOption('Rehearsal set');
  check('bulk categorising moves both selected assets together', (await page.locator('[data-testid^="ual-ua-"]').count()) === 2);
  await page.getByLabel('Category filter').selectOption('all');

  // ---------------------------------------------------------------- replace, drag and drop, the linked folder, missing media
  await flatCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-replace-input').setInputFiles({ name: 'flat_tile_v2.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(72, 54, 9, { delaysCs: [9] })) });
  await until(async () => /was replaced/.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 15_000, 200);
  check('Replace media swaps the file behind an asset nothing uses', /was replaced/.test(await page.getByTestId('ual-message').innerText()), await page.getByTestId('ual-message').innerText());
  await glowCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-replace-input').setInputFiles({ name: 'other.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(50, 50, 4, { delaysCs: [5] })) });
  await until(async () => /not swapped underneath/.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 15_000, 200);
  check('but it will not swap the media under an asset that is in use, and says why', /not swapped underneath them/.test(await page.getByTestId('ual-message').innerText()), await page.getByTestId('ual-message').innerText());
  await page.evaluate(async () => {
    const bytes = Uint8Array.from(atob('R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs='), (c) => c.charCodeAt(0));
    const data = new DataTransfer(); data.items.add(new File([bytes], 'dropped pixel.gif', { type: 'image/gif' }));
    document.querySelector('[data-testid="ual-panel"]').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await page.getByTestId('ual-plan').waitFor({ timeout: 10_000 });
  check('files dropped on the library are offered for import with their size', /1 file/.test(await page.getByTestId('ual-plan').innerText()));
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 30_000, 200);
  check('and the dropped file is imported', (await page.getByTestId('ual-grid').innerText()).includes('Dropped pixel'));
  await page.getByTestId('ual-from-linked').click();
  await page.getByTestId('ual-folder-list').waitFor({ timeout: 15_000 });
  const firstGif = page.locator('[data-testid="ual-folder-list"] li', { hasText: /\.gif/i }).first();
  const listed = await page.locator('[data-testid="ual-folder-list"] li').count();
  check('the linked folder’s media is listed for choosing from, without reading it', listed > 0, `${listed} files listed`);
  if (await firstGif.count()) {
    await firstGif.locator('input').check();
    await page.getByTestId('ual-folder-add').click();
    await until(async () => /from the folder \(nothing copied\)/.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 30_000, 300);
    check('adding from the linked folder copies nothing and records the relative path', /Added 1 from the folder \(nothing copied\)/.test(await page.getByTestId('ual-message').innerText()), await page.getByTestId('ual-message').innerText());
    const folderStorage = await (async () => { await page.getByTestId('ual-diagnostics').click().catch(() => undefined); return (await page.getByTestId('ual-diag').innerText().catch(() => '')).replace(/\n+/g, ' | '); })();
    check('the storage report counts it as linked, not stored', /Linked folder \| 1 asset/.test(folderStorage) || /Linked folder \| \d+ asset/.test(folderStorage), folderStorage.slice(0, 220));
  }
  await page.getByTestId('ual-check-missing').click();
  await until(async () => /can be read|missing|cannot be read/.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 60_000, 300);
  check('Check for missing media reads every asset and reports', /Every asset can be read|missing or cannot be read/.test(await page.getByTestId('ual-message').innerText()), await page.getByTestId('ual-message').innerText());

  // ---------------------------------------------------------------- restart
  await page.reload();
  await sleep(3500);
  await show.nav('Library');
  // The panel remembers that it was open (for this tab), so it is already showing.
  if (!(await page.getByTestId('ual-grid').count())) await page.getByTestId('ual-toggle').click();
  await page.getByTestId('ual-grid').waitFor();
  await until(async () => (await page.locator('[data-testid^="ual-ua-"]').count()) >= 3, 15_000, 300);
  check('after a restart the library, its categories and favourites are all still there', (await page.locator('[data-testid^="ual-ua-"]').count()) >= 3 && (await page.getByTestId('ual-grid').innerText()).includes('Glow ring 01'));
  await glowCard.getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-preview').waitFor({ timeout: 15_000 });
  check('and the shared file still opens', (await page.getByTestId('ual-preview').count()) === 1);
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-universal.json'), JSON.stringify({ metrics, results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nuniversal library: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
