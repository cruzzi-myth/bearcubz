// The operator's whole self-service workflow in the Library, using REAL files on this disk, with a numbered screenshot
// of each step. Chrome's chooser window cannot be automated, so each file or folder is dropped on the page through
// Chrome's debugging protocol, which yields a real FileSystemFileHandle / DirectoryHandle to the file where it is; the
// chooser is then replaced by a function returning that handle. Everything after the chooser is the real product,
// driven by clicks. Not covered: the chooser window itself and Chrome's permission bubble.
//   SC_MASTER, SC_ASSET_FIXTURES, SC_ARTWORK, SC_WORK, SC_SHOTS, SC_BASE as for e2e.mjs
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
const { SC_MASTER: MASTER, SC_ASSET_FIXTURES: ASSETS, SC_WORK: WORK, SC_SHOTS: SHOTS } = process.env;
if (!MASTER || !ASSETS || !WORK || !SHOTS) throw new Error('Set SC_MASTER, SC_ASSET_FIXTURES, SC_WORK and SC_SHOTS.');
const ARTWORK = process.env.SC_ARTWORK ?? join(homedir(), 'Movies', 'SignalControl_Media', 'artwork');
mkdirSync(SHOTS, { recursive: true });
const MEDIA = join(WORK, 'real-media');
rmSync(MEDIA, { recursive: true, force: true });
mkdirSync(join(MEDIA, 'incoming'), { recursive: true });
copyFileSync(join(ASSETS, 'red.mp4'), join(MEDIA, 'incoming', 'Night Take.mp4'));
copyFileSync(join(ASSETS, 'green.mov'), join(MEDIA, 'incoming', 'Day Take.mov'));
copyFileSync(join(ASSETS, 'blue.webm'), join(MEDIA, 'incoming', 'Alt Take.webm'));
copyFileSync(join(ASSETS, 'other.mp4'), join(MEDIA, 'incoming', 'Final Cut.mp4'));

const sha256 = (path) => new Promise((resolve, reject) => { const hash = createHash('sha256'); createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject); });
const originals = async (paths) => Promise.all(paths.map(async (p) => ({ p, sha: await sha256(p), size: statSync(p).size, mtime: statSync(p).mtimeMs })));

let passed = 0; let failed = 0;
const results = []; const observed = {};
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail) }); if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 15_000, step = 150) => { const end = Date.now() + timeout; let value; while (Date.now() < end) { value = await fn().catch(() => null); if (value) return value; await sleep(step); } return value; };

const ids = await createIdentities(join(WORK, 'self-service-manifest.json'));
const profile = join(WORK, `self-service-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
let context; let page;
const pageErrors = [];

const launch = async () => {
  context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, acceptDownloads: true });
  await scopedStorage(context);
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
  await answerConfirms(context);
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
};

/** Drops real paths onto the page and keeps the handles Chrome hands over. */
const realHandles = async (paths) => {
  await page.evaluate(() => {
    document.getElementById('sc-drop')?.remove();
    window.__drop = null;
    const zone = document.createElement('div');
    zone.id = 'sc-drop';
    zone.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:200px;z-index:2147483647';
    zone.addEventListener('dragover', (e) => e.preventDefault());
    zone.addEventListener('drop', (e) => { e.preventDefault(); const wanted = [...e.dataTransfer.items].map((i) => i.getAsFileSystemHandle()); void Promise.all(wanted).then((h) => { window.__drop = h; }); });
    // A modal dialog would sit above everything else, so the zone goes inside it when one is open.
    (document.querySelector('dialog[open]') ?? document.body).appendChild(zone);
  });
  const session = await context.newCDPSession(page);
  const data = { items: [], files: paths, dragOperationsMask: 19 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await session.send('Input.dispatchDragEvent', { type, x: 100, y: 100, data });
  await session.detach();
  const got = await until(() => page.evaluate(() => window.__drop?.map((h) => ({ kind: h.kind, name: h.name })) ?? null), 8000);
  await page.evaluate(() => document.getElementById('sc-drop')?.remove());
  if (!got) throw new Error('Chrome did not hand over a real file handle');
  return got;
};
const chooseFiles = async (paths) => { await realHandles(paths); await page.evaluate(() => { const handles = window.__drop; window.showOpenFilePicker = async () => handles; }); };
const chooseFolder = async (path) => { const got = await realHandles([path]); if (got[0].kind !== 'directory') throw new Error('not a folder handle'); await page.evaluate(() => { const [handle] = window.__drop; window.showDirectoryPicker = async () => handle; }); };

let shots = 0;
const shot = async (name) => { shots += 1; await sleep(500); await page.screenshot({ path: join(SHOTS, `${String(shots).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 86 }); };
const nav = (name) => page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
const library = async () => { await page.goto(`${BASE}/signal-control/library`); await page.getByTestId('library-001').waitFor({ timeout: 30_000 }); await sleep(1500); };
const numberOf = (name) => page.evaluate((wanted) => [...document.querySelectorAll('[data-testid="library-list"] > li')].find((row) => row.querySelector('h3')?.textContent.replace(/added here$/, '').endsWith(`— ${wanted}`))?.dataset.testid.slice(8) ?? null, name);
const row = (id) => page.getByTestId(`library-${id}`);
const open = async (id) => { if ((await row(id).getAttribute('data-open')) !== 'yes') await row(id).getByRole('button', { name: /^Manage / }).click(); return row(id); };
const reveal = async (locator) => { await locator.evaluate((el) => el.scrollIntoView({ block: 'start' })); };
const variationRows = (id) => row(id).getByTestId('variation');
const byLabel = async (id, label) => { for (const item of await variationRows(id).all()) if ((await item.locator('.sc-var__label').inputValue()) === label) return item; throw new Error(`no variation “${label}”`); };
const states = async (id) => Object.fromEntries(await Promise.all((await variationRows(id).all()).map(async (item) => [await item.locator('.sc-var__label').inputValue(), await item.getAttribute('data-state')])));
const onProgram = () => page.evaluate(() => { const v = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].find((x) => x.style.zIndex === '2'); return v ? { w: v.videoWidth, t: v.currentTime, paused: v.paused, src: v.currentSrc } : null; });
const plays = (width, timeout = 30_000) => until(async () => { const v = await onProgram(); return v && v.w === width && !v.paused && v.t > 0.3; }, timeout);
const notice = () => page.evaluate(() => document.querySelector('[data-testid="notice"]')?.textContent ?? '');
const entries = () => page.evaluate(() => new Promise((resolve) => { const r = indexedDB.open(window.scName('signal-control-library')); r.onsuccess = () => { const all = r.result.transaction('entries').objectStore('entries').getAll(); all.onsuccess = () => { r.result.close(); resolve(all.result); }; }; }));
const permissions = () => page.evaluate(() => new Promise((resolve) => { const r = indexedDB.open(window.scName('signal-control-library')); r.onsuccess = () => { const all = r.result.transaction('handles').objectStore('handles').getAll(); all.onsuccess = async () => { r.result.close(); resolve(await Promise.all(all.result.map(async (h) => ({ name: h.handle.name, permission: await h.handle.queryPermission({ mode: 'read' }) })))); }; }; }));

try {
  const watched = await originals([MASTER, ...readdirSync(join(MEDIA, 'incoming')).map((n) => join(MEDIA, 'incoming', n))]);
  await launch();
  await library();
  if (existsSync(join(ARTWORK, '001.jpg'))) {
    await page.getByTestId('artwork-files').setInputFiles(readdirSync(ARTWORK).filter((n) => /^\d{3}\.jpg$/.test(n)).map((n) => join(ARTWORK, n)));
    await until(async () => (await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()) >= 15, 20_000);
  }
  await shot('library-start');

  // 1. a new preset
  await page.getByTestId('add-preset').click();
  await page.getByLabel('New preset name').fill('Liquid Hour Night');
  await page.getByTestId('create-preset').click();
  const id = await until(() => numberOf('Liquid Hour Night'), 15_000);
  await reveal(row(id));
  check('create a preset', Boolean(id), id);
  await shot('new-preset');

  // 2. import real files, including the 443 MB master where it lives
  await chooseFiles([MASTER, join(MEDIA, 'incoming', 'Night Take.mp4'), join(MEDIA, 'incoming', 'Day Take.mov')]);
  let started = Date.now();
  await page.getByTestId(`add-videos-${id}`).click();
  const added = await until(async () => (await variationRows(id).count()) === 3, 90_000, 200);
  observed.addThreeMs = Date.now() - started;
  await until(async () => (await row(id).locator('[data-testid="variation"] .sc-var__thumb img').count()) === 3, 90_000, 300);
  await reveal(row(id));
  const storedEntry = (await entries()).find((e) => e.presetId === id);
  check('import real on-disk files in place, including the 443 MB master at its own location', added && storedEntry.variations.every((v) => v.source.kind === 'file') && storedEntry.variations.some((v) => v.bytes > 400_000_000), `${observed.addThreeMs} ms · ${storedEntry.variations.map((v) => `${v.fileName} ${(v.bytes / 1e6).toFixed(1)} MB`).join(', ')}`);
  check('no full path is stored with them', !JSON.stringify(storedEntry).includes('/Users/') && !JSON.stringify(storedEntry).includes(MEDIA));
  await shot('videos-added-with-thumbnails');

  // 3. preview before use
  await (await byLabel(id, '1129')).getByRole('button', { name: 'Preview' }).click();
  const preview = page.getByTestId('asset-preview');
  await until(async () => (await preview.getAttribute('data-status')) === 'playing', 30_000);
  await page.getByRole('button', { name: 'Jump to loop point' }).click();
  const fading = await until(async () => (await preview.getAttribute('data-fading')) === 'yes', 10_000, 60);
  check('preview the master, including its real loop crossfade', fading);
  await shot('preview-loop-crossfade');
  await until(async () => Number(await preview.getAttribute('data-loops')) >= 1, 8000);
  await page.getByLabel('Preview position').fill('15');
  await sleep(1500);
  await page.getByRole('button', { name: 'Use this frame as the preset thumbnail' }).click();
  check('make the thumbnail from a chosen frame', await until(async () => /Saved the frame at/.test(await page.locator('.sc-dialog').innerText()), 10_000));
  await shot('thumbnail-from-frame');
  await page.locator('.sc-dialog').getByRole('button', { name: 'Close' }).click();

  // 4. your own thumbnail image
  const picture = existsSync(join(ARTWORK, '006.jpg')) ? join(ARTWORK, '006.jpg') : join(ASSETS, 'thumb.png');
  const thumbBefore = await (await byLabel(id, 'Day Take')).locator('.sc-var__thumb img').getAttribute('src');
  await (await byLabel(id, 'Day Take')).getByTestId('variation-thumbnail-input').setInputFiles(picture);
  check('assign your own thumbnail image', await until(async () => (await (await byLabel(id, 'Day Take')).locator('.sc-var__thumb img').getAttribute('src')) !== thumbBefore, 15_000));
  await reveal(row(id));
  await shot('own-thumbnail');

  // 5. organise
  await (await byLabel(id, '1129')).locator('.sc-var__label').fill('Liquid master');
  await (await byLabel(id, 'Liquid master')).locator('.sc-var__label').press('Enter').catch(() => undefined);
  await until(async () => (await entries()).find((e) => e.presetId === id).variations.some((v) => v.label === 'Liquid master'), 8000);
  await (await byLabel(id, 'Day Take')).getByRole('button', { name: 'Move Day Take up' }).click();
  await sleep(500);
  await (await byLabel(id, 'Liquid master')).getByLabel('Loop for Liquid master').selectOption('crossfade');
  await sleep(500);
  const organised = (await entries()).find((e) => e.presetId === id);
  check('rename, reorder and set looping', organised.variations.map((v) => v.label).join() === 'Liquid master,Day Take,Night Take' && organised.variations[0].loop.mode === 'crossfade', organised.variations.map((v) => v.label).join(' › '));
  await reveal(row(id));
  await shot('organised-with-loop-settings');

  // 6. on air, and switch live
  await row(id).getByRole('button', { name: 'Send to program' }).click();
  check('the master plays on the program from the original file', await plays(1934, 45_000));
  await nav('Performance');
  await sleep(2500);
  await shot('on-program');
  await nav('Library');
  await open(id);
  await (await byLabel(id, 'Night Take')).getByRole('button', { name: 'Use' }).click();
  check('switch to another video while live', await plays(640));
  await sleep(4500);

  // 7. replace a working animation
  await chooseFiles([join(MEDIA, 'incoming', 'Final Cut.mp4')]);
  await (await byLabel(id, 'Night Take')).getByRole('button', { name: 'Replace file…' }).click();
  await until(async () => /not the same file/.test(await row(id).innerText()), 20_000);
  await (await byLabel(id, 'Night Take')).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot('replace-asks-first');
  await (await byLabel(id, 'Night Take')).getByRole('button', { name: 'Replace with this file' }).click();
  check('replace it, keeping its name and place, and the program follows', await plays(720) && (await entries()).find((e) => e.presetId === id).variations[2].fileName === 'Final Cut.mp4');
  await sleep(3000);
  await shot('replaced');

  // 8. a file moved on the real disk
  mkdirSync(join(MEDIA, 'moved', 'archive'), { recursive: true });
  renameSync(join(MEDIA, 'incoming', 'Day Take.mov'), join(MEDIA, 'moved', 'archive', 'Day Take v2.mov'));
  await page.getByRole('button', { name: 'Re-check assets' }).click();
  const gone = await until(async () => (await states(id))['Day Take'] === 'missing', 20_000);
  check('a file really moved on disk is detected as missing', gone, JSON.stringify(await states(id)));
  await reveal(row(id));
  await shot('missing-detected');

  // 9. relink from a real folder
  await chooseFolder(join(MEDIA, 'moved'));
  await page.getByTestId('relink-folder').click();
  const back = await until(async () => (await states(id))['Day Take'] === 'ready', 30_000);
  check('“Relink missing from a folder” finds it, renamed, in a subfolder of a real folder', back, await notice());
  await reveal(row(id));
  await shot('relinked');

  // 10. duplicate, remove, delete
  await row(id).getByRole('button', { name: 'Duplicate preset' }).click();
  const copy = await until(() => numberOf('Liquid Hour Night copy'), 30_000);
  await sleep(2000);
  await reveal(row(copy));
  check('duplicate a preset', Boolean(copy), copy);
  await shot('duplicated');
  await (await byLabel(copy, 'Night Take')).getByRole('button', { name: 'Remove' }).click();
  check('remove a video', await until(async () => (await variationRows(copy).count()) === 2, 10_000));
  await shot('video-removed');
  await row(copy).getByRole('button', { name: 'Delete preset' }).click();
  check('delete a preset you added', await until(async () => (await numberOf('Liquid Hour Night copy')) === null, 15_000));

  // 11. the preset's saved configuration
  await open(id);
  await page.getByLabel('Transition into Liquid Hour Night').selectOption('dip');
  await row(id).locator('summary').click();
  for (const part of ['effect chain and audio links', 'colour palette', 'default intensity']) await page.getByLabel(`Liquid Hour Night uses its own ${part}`).check();
  await row(id).locator('summary').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot('saved-configuration');
  const looks = await page.evaluate(() => localStorage.getItem(window.scName('sc5.preset-profiles')));

  // 11b. the show folder: link a real folder once, and add a video from it
  mkdirSync(join(MEDIA, 'show folder', 'loops'), { recursive: true });
  copyFileSync(join(ASSETS, 'red.mp4'), join(MEDIA, 'show folder', 'loops', 'Folder Visual.mp4'));
  await chooseFolder(join(MEDIA, 'show folder'));
  await page.getByTestId('folder-link').click();
  const linked = await until(async () => /Linked: “show folder”/.test(await page.getByTestId('folder-state').innerText()), 40_000);
  await page.getByTestId('add-preset').click();
  await page.getByLabel('New preset name').fill('Folder Preset');
  await page.getByTestId('create-preset').click();
  const folderId = await until(() => numberOf('Folder Preset'), 15_000);
  const list = (await open(folderId)).getByLabel('Add a video from the linked folder to Folder Preset');
  await list.focus();
  await until(async () => (await list.locator('option').count()) === 2, 10_000);
  await list.selectOption('loops/Folder Visual.mp4');
  const fromFolder = await until(async () => (await variationRows(folderId).count()) === 1, 40_000);
  await reveal(row(folderId));
  check('the folder panel counts the videos you added from it', /1 added video\(s\) also use this folder/.test(await page.getByTestId('folder-state').innerText()), await page.getByTestId('folder-state').innerText());
  check('an original that does not exist cannot be “used”', (await row(folderId).getByTestId('original-source').getByRole('button', { name: 'Use', exact: true }).count()) === 0 && (await row(folderId).getByTestId('original-source').innerText()).includes('None yet'));
  check('link a real show folder once and add videos from it', linked && fromFolder && (await entries()).find((e) => e.presetId === folderId).variations[0].source.path === 'loops/Folder Visual.mp4');
  await shot('linked-show-folder');

  // 11c. the whole show folder is renamed on disk (as when it moves to another drive or location)
  renameSync(join(MEDIA, 'show folder'), join(MEDIA, 'show folder relocated'));
  await page.getByRole('button', { name: 'Re-check assets' }).click();
  const lostFolder = await until(async () => /cannot be read/.test(await page.getByTestId('folder-state').innerText()) && Object.values(await states(folderId))[0] === 'missing', 30_000);
  check('renaming the real show folder is detected: the folder and its videos are reported, not silently dropped', lostFolder, `${await page.getByTestId('folder-state').innerText()} · ${JSON.stringify(await states(folderId))}`);
  await reveal(row(folderId));
  await shot('show-folder-moved');
  await chooseFolder(join(MEDIA, 'show folder relocated'));
  await page.getByTestId('folder-link').click();
  const refound = await until(async () => /Linked: “show folder relocated”/.test(await page.getByTestId('folder-state').innerText()) && Object.values(await states(folderId))[0] === 'ready', 40_000);
  check('linking the folder at its new location restores its videos with no per-file relinking', refound, `${await page.getByTestId('folder-state').innerText()} · ${JSON.stringify(await states(folderId))}`);
  await shot('show-folder-relinked');

  // 12. backup
  const download = page.waitForEvent('download');
  await page.getByTestId('library-export').click();
  const backup = join(WORK, 'self-service-library.json');
  await (await download).saveAs(backup);
  await page.getByTestId('library-import').setInputFiles(backup);
  await until(async () => (await page.getByTestId('import-preview').count()) === 1, 10_000);
  await shot('backup-and-import');
  await page.locator('.sc-dialog').getByRole('button', { name: 'Cancel' }).click();
  check('export the library and preview an import of it', existsSync(backup) && !/\/Users\//.test((await import('node:fs')).readFileSync(backup, 'utf8')));

  // 13. quit Chrome and start it again: what does Chrome really do with the real files?
  const before = JSON.stringify(await entries());
  observed.permissionsBeforeRestart = await permissions();
  const folderPermission = () => page.evaluate(() => new Promise((resolve) => { const r = indexedDB.open(window.scName('signal-control')); r.onsuccess = () => { const get = r.result.transaction('links').objectStore('links').get('folder'); get.onsuccess = async () => { r.result.close(); resolve(get.result ? await get.result.handle.queryPermission({ mode: 'read' }) : 'no link'); }; }; }));
  observed.folderPermissionBeforeRestart = await folderPermission();
  await context.close();
  await launch();
  await library();
  observed.permissionsAfterRestart = await permissions();
  observed.folderPermissionAfterRestart = await folderPermission();
  check('after quitting Chrome, the library, order, settings and saved configuration are all still there', JSON.stringify(await entries()) === before && (await page.evaluate(() => localStorage.getItem(window.scName('sc5.preset-profiles')))) === looks);
  await open(id);
  await reveal(row(id));
  observed.statesAfterRestart = await states(id);
  const lapsed = observed.permissionsAfterRestart.filter((p) => p.permission !== 'granted').length;
  const shown = Object.values(observed.statesAfterRestart);
  check('after the restart the app reports real files truthfully: ready if Chrome still allows them, otherwise “needs permission”, never “missing”', shown.every((v) => v === (lapsed ? 'needs-permission' : 'ready')), `Chrome says: ${observed.permissionsAfterRestart.map((p) => `${p.name}=${p.permission}`).join(', ')} · app says: ${JSON.stringify(observed.statesAfterRestart)}`);
  await shot(lapsed ? 'after-restart-reconnect' : 'after-restart-ready');
  const folderText = await page.getByTestId('folder-state').innerText();
  await open(folderId);
  const folderVideo = await states(folderId);
  const folderLapsed = observed.folderPermissionAfterRestart !== 'granted';
  check('the real linked folder is reported truthfully after the restart too', (await entries()).some((e) => e.presetId === folderId) && (folderLapsed ? /needs you to confirm access/.test(folderText) && Object.values(folderVideo)[0] === 'needs-permission' && (await page.getByTestId('reconnect-banner').count()) === 1 : Object.values(folderVideo)[0] === 'ready'), `Chrome says the folder is “${observed.folderPermissionAfterRestart}” · app says: ${folderText}`);
  await shot('after-restart-folder');
  await open(id);
  if (lapsed) check('and it offers “Reconnect local media”', (await page.getByTestId('reconnect-files-banner').count()) === 1 || (await page.getByTestId('reconnect-banner').count()) === 1);

  const after = await originals(watched.map((w) => (w.p.endsWith('Day Take.mov') ? join(MEDIA, 'moved', 'archive', 'Day Take v2.mov') : w.p)));
  check('none of the video files was modified, including the 443 MB master', after.every((a, i) => a.sha === watched[i].sha && a.size === watched[i].size && a.mtime === watched[i].mtime), `${after.length} files compared by SHA-256, size and modification time`);
  check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (error) {
  check('the workflow ran to the end', false, error.message.split('\n').slice(0, 5).join(' / '));
  await page?.screenshot({ path: join(SHOTS, 'failure.jpg'), type: 'jpeg' }).catch(() => undefined);
} finally {
  await context?.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
  rmSync(MEDIA, { recursive: true, force: true });
  const problems = await destroy(ids.manifest, join(WORK, 'self-service-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
}
writeFileSync(join(WORK, 'self-service-results.json'), JSON.stringify({ passed, failed, observed, results }, null, 2));
console.log(`\nOBSERVED ${JSON.stringify(observed)}`);
console.log(`signal-control self-service: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
