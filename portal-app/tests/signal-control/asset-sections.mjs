// Browser acceptance for the Dynamic Cinematic Asset Manager (Phase II, Stage B). Run through e2e.mjs.
// Needs SC_ASSET_FIXTURES: red.mp4 (640×360), green.mov (960×540), blue.webm (800×450), other.mp4 (720×404) and
// edit-format.mov (ProRes, which a browser must refuse). The sizes tell the videos apart on screen.
// Chrome's native file and folder choosers cannot be automated: private-storage handles (real FileSystemFileHandle
// objects) stand in for picked files. The real choosers and their permission prompts are NOT covered here.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmsAsked } from './confirm-helper.mjs';

const sha256 = (path) => new Promise((resolve, reject) => { const hash = createHash('sha256'); createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject); });

export async function runAssetSections(t) {
  const { section, check, measures, sleep, until, nav, openRow, shot, noticeText, watch, BASE, WORK, ASSETS, FIXTURES, MASTER, service, ids } = t;
  const masterBefore = { sha: await sha256(MASTER), stat: statSync(MASTER) };
  /** Every request the pages make to the backend, to show what the asset manager does and does not call. */
  const backend = new Set();
  const watched = new WeakSet();
  const watchBackend = () => {
    const context = t.context();
    if (watched.has(context)) return;
    watched.add(context);
    context.on('request', (request) => { const url = new URL(request.url()); if (/\.supabase\.co$/.test(url.hostname)) backend.add(`${request.method()} ${url.pathname}`); });
  };
  /** Memory of every process of this Chrome, in MB (resident). */
  const chromeMB = () => {
    const rows = execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 20_000_000 }).split('\n');
    return Math.round(rows.filter((r) => r.includes(`--user-data-dir=${t.profile}`)).reduce((n, r) => n + Number(r.trim().split(/\s+/)[0]), 0) / 1024);
  };
  let page;
  const W = { red: 640, green: 960, blue: 800, other: 720 };

  /** Test doubles for the two choosers, and a switch that makes saved file handles ask for permission again. */
  const installHooks = async () => {
    watchBackend();
    await t.context().addInitScript(() => {
      window.__videos = [];
      window.__sources = new Set();
      const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      Object.defineProperty(HTMLMediaElement.prototype, 'src', { configurable: true, enumerable: true, get() { return source.get.call(this); }, set(value) { window.__sources.add(String(value)); source.set.call(this, value); } });
      const create = Document.prototype.createElement;
      Document.prototype.createElement = function (name, ...rest) { const el = create.call(this, name, ...rest); if (String(name).toLowerCase() === 'video') window.__videos.push(new WeakRef(el)); return el; };
      const resolve = async (path, kind) => {
        let folder = await navigator.storage.getDirectory();
        const parts = path.split('/');
        for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
        return kind === 'folder' ? folder.getDirectoryHandle(parts.at(-1)) : folder.getFileHandle(parts.at(-1));
      };
      window.addEventListener('DOMContentLoaded', () => {
        if (!sessionStorage.getItem('sc-pickers')) return;
        window.showOpenFilePicker = async () => Promise.all(JSON.parse(sessionStorage.getItem('sc-pick') ?? '[]').map((p) => resolve(p, 'file')));
        window.showDirectoryPicker = async () => resolve(sessionStorage.getItem('sc-pick-folder'), 'folder');
      });
      const proto = window.FileSystemFileHandle?.prototype;
      if (proto?.queryPermission) {
        const query = proto.queryPermission;
        const request = proto.requestPermission;
        // Only files under "picked" are made to lapse, one grant per click, as Chrome does.
        proto.queryPermission = async function (d) { return sessionStorage.getItem('sc-file-permission') === 'prompt' && !(sessionStorage.getItem('sc-granted') ?? '').split('|').includes(this.name) ? 'prompt' : query.call(this, d); };
        let spent = 0;
        document.addEventListener('click', () => { spent = 0; }, true);
        proto.requestPermission = async function (d) {
          if (sessionStorage.getItem('sc-file-permission') !== 'prompt') return request.call(this, d);
          if (spent) throw new DOMException('User activation is required', 'SecurityError');
          spent = 1;
          sessionStorage.setItem('sc-granted', `${sessionStorage.getItem('sc-granted') ?? ''}|${this.name}`);
          return 'granted';
        };
      }
    });
  };

  const pick = (...paths) => page.evaluate((list) => { sessionStorage.setItem('sc-pickers', '1'); sessionStorage.setItem('sc-pick', JSON.stringify(list)); window.showOpenFilePicker = async () => Promise.all(list.map(async (path) => { let d = await navigator.storage.getDirectory(); const parts = path.split('/'); for (const x of parts.slice(0, -1)) d = await d.getDirectoryHandle(x); return d.getFileHandle(parts.at(-1)); })); }, paths);
  const pickFolder = (path) => page.evaluate((target) => { sessionStorage.setItem('sc-pickers', '1'); sessionStorage.setItem('sc-pick-folder', target); window.showDirectoryPicker = async () => { let d = await navigator.storage.getDirectory(); for (const x of target.split('/')) d = await d.getDirectoryHandle(x); return d; }; }, path);

  /** Writes fixture files into private storage under sc-assets/<path>. */
  const stage = async (files) => {
    await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'sc-stage-files'; i.style.cssText = 'position:fixed;left:0;top:0;z-index:999'; document.body.appendChild(i); });
    await page.locator('#sc-stage-files').setInputFiles(files.map((f) => f.from));
    await page.evaluate(async (paths) => {
      const chosen = [...document.getElementById('sc-stage-files').files];
      for (const [index, path] of paths.entries()) {
        let folder = await navigator.storage.getDirectory();
        const parts = ['sc-assets', ...path.split('/')];
        for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
        const writer = await (await folder.getFileHandle(parts.at(-1), { create: true })).createWritable();
        await writer.write(chosen[index]);
        await writer.close();
      }
      document.getElementById('sc-stage-files').remove();
    }, files.map((f) => f.to));
  };
  const storageNames = () => page.evaluate(async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(window.scName('signal-control-media'), { create: true }); const names = []; for await (const name of dir.keys()) names.push(name); return names.sort(); });
  const stored = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open(window.scName('signal-control-library'));
    open.onsuccess = () => { const all = open.result.transaction('entries').objectStore('entries').getAll(); all.onsuccess = () => { open.result.close(); resolve(all.result); }; all.onerror = () => reject(all.error); };
    open.onerror = () => reject(open.error);
  }));
  const entryOf = async (id) => (await stored()).find((e) => e.presetId === id);

  const library = async () => { await page.goto(`${BASE}/signal-control/library`); await until(async () => (await page.getByTestId('library-001').count()) === 1, 30_000); await sleep(1500); };
  // Rows scrolled far away are not rendered by the browser, so their text is read from the document.
  const statusOf = async (id) => (await page.getByTestId(`library-status-${id}`).textContent()) ?? '';
  const variationRows = (id) => page.getByTestId(`library-${id}`).getByTestId('variation');
  const rowByLabel = async (id, label) => { for (const row of await variationRows(id).all()) if ((await row.locator('.sc-var__label').inputValue()) === label) return row; throw new Error(`no variation “${label}”`); };
  const labels = async (id) => Promise.all((await variationRows(id).all()).map((row) => row.locator('.sc-var__label').inputValue()));
  /** The video on top of the PROGRAM stage (never the preview dialog's). */
  const onProgram = (target) => target.evaluate(() => { const v = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].find((x) => x.style.zIndex === '2'); return v ? { w: v.videoWidth, d: v.duration, t: v.currentTime, paused: v.paused, loop: v.loop, ended: v.ended, src: v.currentSrc } : null; }).catch(() => null);
  const plays = (target, width, timeout = 20_000) => until(async () => { const v = await onProgram(target); return v && v.w === width && !v.paused; }, timeout, 200);
  const cardState = (id) => page.getByTestId(`card-${id}`).locator('.sc-card__state').innerText();
  /** Puts a variation in use if it is not already (its “Use” button exists only then). */
  const useVariation = async (id, label) => {
    const button = (await rowByLabel(id, label)).getByRole('button', { name: 'Use', exact: true });
    if (await button.count()) await button.click();
  };
  const closeOthers = async () => { for (const other of t.context().pages()) if (other !== page) await other.close().catch(() => undefined); await sleep(400); };
  /** Preset numbers this run was given. */
  const P = {};
  const numberOf = (name) => page.evaluate((wanted) => [...document.querySelectorAll('[data-testid="library-list"] > li')].find((row) => row.querySelector('h3')?.textContent.replace(/added here$/, '').endsWith(`— ${wanted}`))?.dataset.testid.slice(8) ?? null, name);
  const create = async (name) => {
    await page.getByTestId('add-preset').click();
    await page.getByLabel('New preset name').fill(name);
    await page.getByTestId('create-preset').click();
    const id = await until(() => numberOf(name), 15_000);
    if (!id) throw new Error(`preset “${name}” did not appear`);
    return id;
  };

  const setUp = async () => {
    page = t.page();
    await closeOthers();
    await installHooks();
    await library();
    await page.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('sc-assets', { recursive: true }).catch(() => undefined); });
    await stage([
      { from: join(ASSETS, 'red.mp4'), to: 'picked/red.mp4' }, { from: join(ASSETS, 'green.mov'), to: 'picked/green.mov' }, { from: join(ASSETS, 'blue.webm'), to: 'picked/blue.webm' },
      { from: join(ASSETS, 'edit-format.mov'), to: 'picked/edit-format.mov' }, { from: join(ASSETS, 'other.mp4'), to: 'picked/other.mp4' },
      { from: join(ASSETS, 'red.mp4'), to: 'linked/loops/linked-red.mp4' }, { from: join(ASSETS, 'green.mov'), to: 'linked/loops/linked-green.mov' },
    ]);
  };

  // ================================================================ presets, variations, formats
  await section('assets-presets', async () => {
    await setUp();
    P.A = await create('Night Drive');
    check('a new preset is created, numbered after the existing ones, and opened', Number(P.A) > 15 && await until(async () => (await page.getByTestId(`library-${P.A}`).getAttribute('data-open')) === 'yes', 10_000), P.A);
    const original = await openRow(page, '002');
    await original.getByTestId('rename-002').fill('Abyss');
    await original.getByTestId('rename-002').press('Enter');
    check('an official preset can be renamed, and the name shows in the visual library', await until(async () => /02 Abyss/.test(await page.getByTestId('rail-002').innerText()), 8000));
    await page.reload(); await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 1, 20_000);
    check('names and added presets survive a reload', /Abyss/i.test(await page.getByTestId('library-002').innerText()) && /Night Drive/i.test(await page.getByTestId(`library-${P.A}`).innerText()));
    await (await openRow(page, '002')).getByRole('button', { name: 'Restore official name' }).click();
    check('the official name can be restored', await until(async () => /02 Submerged/.test(await page.getByTestId('rail-002').innerText()), 8000));

    await openRow(page, P.A);
    const before = await storageNames();
    await pick('sc-assets/picked/red.mp4', 'sc-assets/picked/green.mov', 'sc-assets/picked/blue.webm');
    await page.getByTestId(`add-videos-${P.A}`).click();
    check('MP4, MOV and WebM are added as three variations', await until(async () => (await variationRows(P.A).count()) === 3, 40_000, 300), await noticeText(page));
    const entry = await entryOf(P.A);
    check('files added in place are references: no copy is made, and no path is stored', JSON.stringify(await storageNames()) === JSON.stringify(before) && entry.variations.every((v) => v.source.kind === 'file') && !/sc-assets|\/Users\//.test(JSON.stringify(entry)));
    check('the first video of an empty preset goes into use; the others wait', entry.activeId === entry.variations[0].id && /original file where you picked it/.test(await statusOf(P.A)));
    check('thumbnails are generated from video frames, for the preset and each video', await until(async () => (await page.getByTestId(`library-${P.A}`).locator('.sc-lib__thumb img').count()) === 1 && (await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"] .sc-var__thumb img').count()) === 3, 40_000, 300));
    const pixels = await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"] .sc-var__thumb img').first().evaluate(async (img) => { await img.decode(); const c = new OffscreenCanvas(32, 18).getContext('2d'); c.drawImage(img, 0, 0, 32, 18); const d = c.getImageData(0, 0, 32, 18).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return { luma: s / (d.length / 4), width: img.naturalWidth, height: img.naturalHeight }; });
    check('a generated thumbnail is a real 640-wide picture, not a black frame', pixels.luma > 12 && pixels.width === 640 && pixels.height === 360, JSON.stringify(pixels));

    await pick('sc-assets/picked/edit-format.mov');
    await page.getByTestId(`add-videos-${P.A}`).click();
    check('a MOV the browser cannot decode (ProRes) is refused with a reason', await until(async () => /edit-format\.mov.*(cannot (decode|play)|could not read)/i.test(await noticeText(page)), 40_000, 300) && (await variationRows(P.A).count()) === 3, await noticeText(page));
    await pick('sc-assets/picked/red.mp4');
    await page.getByTestId(`add-videos-${P.A}`).click();
    check('the same file is not added twice', await until(async () => /already a variation/.test(await noticeText(page)), 20_000, 300) && (await variationRows(P.A).count()) === 3);
    await page.getByTestId(`add-copy-${P.A}`).setInputFiles(join(ASSETS, 'other.mp4'));
    check('a video can also be added as a browser copy', await until(async () => (await variationRows(P.A).count()) === 4, 30_000, 300) && (await storageNames()).length === before.length + 1);

    await (await rowByLabel(P.A, 'blue')).getByRole('button', { name: 'Move blue up' }).click();
    await sleep(500);
    await (await rowByLabel(P.A, 'blue')).getByRole('button', { name: 'Move blue up' }).click();
    await until(async () => (await labels(P.A))[0] === 'blue', 5000);
    const reordered = await labels(P.A);
    await page.reload(); await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 1, 20_000); await openRow(page, P.A); await sleep(800);
    check('variations can be reordered, and the order persists', reordered.join() === 'blue,red,green,other' && (await labels(P.A)).join() === 'blue,red,green,other', (await labels(P.A)).join());
    const renamed = await rowByLabel(P.A, 'other');
    await renamed.locator('.sc-var__label').fill('Fractal take'); await renamed.locator('.sc-var__label').press('Enter');
    check('a variation can be relabelled', await until(async () => (await entryOf(P.A)).variations.some((v) => v.label === 'Fractal take'), 5000));
    await shot(page, 'p2-01-library-variations');
  });

  // ================================================================ preview, then switching what is on air
  await section('assets-preview-and-air', async () => {
    page = t.page();
    await library();
    await openRow(page, P.A);
    await page.getByTestId(`library-${P.A}`).getByRole('button', { name: 'Send to program' }).click();
    check('the preset’s video in use plays on the program', await plays(page, W.red), JSON.stringify(await onProgram(page)));
    await closeOthers();
    const popup = t.context().waitForEvent('page', { timeout: 20_000 });
    await page.getByTestId('open-projector').click();
    const projector = await popup;
    watch(projector, 'assets-projector');
    check('…and on the projector, from a file picked in place', await plays(projector, W.red, 30_000), JSON.stringify(await onProgram(projector)));

    const programSrc = (await onProgram(page)).src;
    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Preview' }).click();
    const preview = page.getByTestId('asset-preview');
    const previewVideo = () => preview.evaluate((el) => { const v = [...el.querySelectorAll('video')].find((x) => x.style.zIndex === '2'); return v ? { w: v.videoWidth, t: v.currentTime, paused: v.paused } : null; });
    check('a video can be previewed before it is used', await until(async () => { const v = await previewVideo(); return v && v.w === W.green && !v.paused && v.t > 0.2; }, 20_000, 200));
    check('previewing leaves the program and projector untouched', (await onProgram(page)).src === programSrc && (await onProgram(projector)).w === W.red && !(await onProgram(page)).paused);
    await page.getByRole('button', { name: 'Jump to loop point' }).click();
    const faded = await until(async () => (await preview.getAttribute('data-fading')) === 'yes', 8000, 60);
    const looped = await until(async () => Number(await preview.getAttribute('data-loops')) >= 1, 8000, 100);
    check('the preview shows the real loop crossfade', faded && looped, await page.getByTestId('preview-loop').innerText());
    await shot(page, 'p2-02-preview');
    const thumb = () => page.getByTestId(`library-${P.A}`).locator('.sc-lib__thumb img').getAttribute('src');
    const oldThumb = await thumb();
    await page.getByRole('button', { name: 'Use this frame as the preset thumbnail' }).click();
    check('a chosen preview frame becomes the preset’s thumbnail', await until(async () => (await thumb()) !== oldThumb, 10_000) && /Saved the frame at/.test(await page.locator('.sc-dialog').innerText()));
    await page.keyboard.press('b');
    check('B still blacks out the program while the preview is open', await until(async () => (await page.getByTestId('program-stage').first().getAttribute('data-blackout')) === 'on', 3000, 50));
    await page.keyboard.press('b');
    await page.locator('.sc-dialog').getByRole('button', { name: 'Close' }).click();
    await sleep(600);
    check('closing the preview releases its video', (await page.locator('.sc-preview video').count()) === 0);
    await (await openRow(page, P.A)).getByRole('button', { name: 'Delete preset' }).click();
    check('the preset on the program output cannot be deleted from under the show', await until(async () => /on the program output/.test(await noticeText(page)), 5000) && (await page.getByTestId(`library-${P.A}`).count()) === 1 && !(await onProgram(page)).paused);

    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Use' }).click();
    let sawBoth = false;
    await until(async () => { const n = await projector.locator('.sc-stage .sc-deck__videos video').count(); sawBoth ||= n === 2; return (await onProgram(projector))?.w === W.green && n === 1; }, 20_000, 60);
    check('using another variation switches the live program and projector with a transition', sawBoth && await plays(page, W.green) && await plays(projector, W.green));
    // Back and forth: the projector must not serve a cached copy of an earlier variation.
    const seen = [];
    for (const [label, width] of [['blue', W.blue], ['red', W.red], ['green', W.green]]) {
      await (await rowByLabel(P.A, label)).getByRole('button', { name: 'Use' }).click();
      const ok = await plays(projector, width, 25_000);
      seen.push(`${label}:${ok ? width : (await onProgram(projector))?.w}`);
      await sleep(4500);
    }
    check('the projector follows every switch, including back to a variation it has already played', seen.join() === `blue:${W.blue},red:${W.red},green:${W.green}`, seen.join());

    // loop settings, applied to the live video
    const green = await rowByLabel(P.A, 'green');
    await green.getByLabel('Loop for green').selectOption('native');
    check('“straight cut” makes the live video loop natively', await until(async () => (await onProgram(page))?.loop === true && (await onProgram(projector))?.loop === true, 8000, 100));
    await green.getByLabel('Loop for green').selectOption('once');
    await page.locator('input[aria-label="Playback position"]').fill('8.5');
    check('“play once” plays to the end and holds, on both windows', await until(async () => { const a = await onProgram(page); const b = await onProgram(projector); return a?.ended && b?.ended && !a.loop; }, 15_000, 200), JSON.stringify([await onProgram(page), await onProgram(projector)]));
    await green.getByLabel('Loop for green').selectOption('crossfade');
    await green.getByLabel('Loop overlap seconds for green').fill('2');
    await useVariation(P.A, 'red'); await plays(page, W.red); await sleep(4500);
    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Use' }).click(); await plays(page, W.green); await sleep(4500);
    await page.locator('input[aria-label="Playback position"]').fill('6.5');
    let crossfaded = false;
    await until(async () => { crossfaded ||= (await projector.locator('.sc-stage .sc-deck__videos video').evaluateAll((all) => all.filter((v) => !v.paused).length)) === 2; return crossfaded; }, 8000, 60);
    check('an own overlap crossfades at the loop point', crossfaded);
    await projector.close();
  });

  // ================================================================ missing, changed, relink
  await section('assets-missing', async () => {
    page = t.page();
    await library();
    await openRow(page, P.A);
    await useVariation(P.A, 'red');
    await sleep(800);
    await page.getByTestId(`library-${P.A}`).getByRole('button', { name: 'Send to program' }).click();
    await plays(page, W.red);
    // The operator "moves" the picked files elsewhere, and re-exports one in place.
    await stage([{ from: join(ASSETS, 'red.mp4'), to: 'moved/deeper/renamed red.mp4' }, { from: join(ASSETS, 'blue.webm'), to: 'moved/blue.webm' }, { from: join(ASSETS, 'other.mp4'), to: 'picked/green.mov' }]);
    await page.evaluate(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-assets')).getDirectoryHandle('picked'); await d.removeEntry('red.mp4'); await d.removeEntry('blue.webm'); });
    await page.getByRole('button', { name: 'Re-check assets' }).click();
    const states = async () => Object.fromEntries(await Promise.all((await variationRows(P.A).all()).map(async (row) => [await row.locator('.sc-var__label').inputValue(), await row.getAttribute('data-state')])));
    check('moved files are reported missing, a re-exported one as changed', await until(async () => { const s = await states(); return s.red === 'missing' && s.blue === 'missing' && s.green === 'changed' && s['Fractal take'] === 'ready'; }, 20_000, 300), JSON.stringify(await states()));
    check('the preset says its video in use is missing, and Library counts it', /Missing: “red”/.test(await statusOf(P.A)) && /[1-9]\d* need attention/.test(await page.getByTestId('media-health').innerText()));
    check('the video already playing is not interrupted', (await onProgram(page))?.w === W.red && !(await onProgram(page))?.paused);
    check('a missing variation cannot be put into use or previewed', await (await rowByLabel(P.A, 'blue')).getByRole('button', { name: 'Use' }).isDisabled() && await (await rowByLabel(P.A, 'blue')).getByRole('button', { name: 'Preview' }).isDisabled());
    await nav(page, 'Performance');
    check('the performance grid marks it', (await cardState(P.A)).toLowerCase() === 'on program' || (await cardState(P.A)).toLowerCase() === 'missing', await cardState(P.A));
    await nav(page, 'Library');
    await openRow(page, P.A);
    await shot(page, 'p2-03-missing');
    await pickFolder('sc-assets/moved');
    await page.getByTestId('relink-folder').click();
    check('moved files are found again by size and fingerprint, even renamed and in a subfolder', await until(async () => { const s = await states(); return s.red === 'ready' && s.blue === 'ready' && s.green === 'changed'; }, 30_000, 300), `${await noticeText(page)} ${JSON.stringify(await states())}`);
    check('a different file of the same name is not accepted by the search', (await states()).green === 'changed' && /1 still missing/.test(await noticeText(page)));
    await pick('sc-assets/picked/other.mp4');
    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Relink…', exact: true }).first().click();
    const asks = await until(async () => /This is not the same file/.test(await page.getByTestId(`library-${P.A}`).innerText()), 20_000, 300);
    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Cancel' }).click();
    check('relinking to a different file asks first, and cancelling changes nothing', asks && (await states()).green === 'changed');
    await pick('sc-assets/picked/other.mp4');
    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Relink…', exact: true }).first().click();
    await (await rowByLabel(P.A, 'green')).getByRole('button', { name: 'Replace with this file' }).click({ timeout: 20_000 });
    check('confirming replaces it', await until(async () => (await states()).green === 'ready' && (await entryOf(P.A)).variations.find((v) => v.label === 'green').width === W.other, 20_000, 300));
  });

  // ================================================================ replacing, own thumbnails, removing
  await section('assets-replace', async () => {
    page = t.page();
    await library();
    await openRow(page, P.A);
    await useVariation(P.A, 'red');
    await sleep(600);
    await page.getByTestId(`library-${P.A}`).getByRole('button', { name: 'Send to program' }).click();
    await plays(page, W.red);
    await (await rowByLabel(P.A, 'red')).getByLabel('Loop for red').selectOption('crossfade');
    await sleep(600);
    const before = await entryOf(P.A);
    const id = before.activeId;
    const thumbOf = () => page.locator(`[data-variation="${id}"] .sc-var__thumb img`).getAttribute('src');
    const oldThumb = await thumbOf();
    await stage([{ from: join(ASSETS, 'green.mov'), to: 'picked/new-take.mov' }]);
    await pick('sc-assets/picked/new-take.mov');
    await (await rowByLabel(P.A, 'red')).getByRole('button', { name: 'Replace file…' }).click();
    const warning = await until(async () => /not the same file[\s\S]*on the program now/.test(await page.getByTestId(`library-${P.A}`).innerText()), 20_000, 200);
    check('replacing a working video asks first, and says it is on the program', warning && (await onProgram(page)).w === W.red);
    await shot(page, 'p2-08-replace-confirm');
    await (await rowByLabel(P.A, 'red')).getByRole('button', { name: 'Replace with this file' }).click();
    const swapped = await plays(page, W.green, 25_000);
    const after = await entryOf(P.A);
    const was = before.variations.find((v) => v.id === id); const now = after.variations.find((v) => v.id === id);
    check('replacing keeps the name, place, loop setting and “in use”, and the program changes to the new file', swapped && now.label === was.label && after.variations.map((v) => v.id).join() === before.variations.map((v) => v.id).join() && JSON.stringify(now.loop) === JSON.stringify(was.loop) && after.activeId === id && now.fileName === 'new-take.mov' && now.width === W.green, JSON.stringify({ label: now.label, file: now.fileName, loop: now.loop.mode }));
    check('…and the video gets a new thumbnail from its new frames', await until(async () => (await thumbOf()) !== oldThumb, 20_000, 300));
    const framed = await thumbOf();
    await page.locator(`[data-variation="${id}"] [data-testid="variation-thumbnail-input"]`).setInputFiles(join(ASSETS, 'thumb.png'));
    check('a variation can be given your own picture', await until(async () => (await thumbOf()) !== framed && (await page.locator(`[data-variation="${id}"] .sc-var__thumb img`).evaluate(async (img) => { await img.decode(); const c = new OffscreenCanvas(2, 2).getContext('2d'); c.drawImage(img, 0, 0, 2, 2); const d = c.getImageData(0, 0, 1, 1).data; return d[0] > 200 && d[2] < 80; })), 10_000, 300));
    const presetThumb = () => page.getByTestId(`library-${P.A}`).locator('.sc-lib__thumb img').getAttribute('src');
    const oldPresetThumb = await presetThumb();
    await page.getByTestId(`thumbnail-${P.A}`).setInputFiles(join(ASSETS, 'thumb.png'));
    check('a preset can be given your own picture, which shows in the visual library', await until(async () => (await presetThumb()) !== oldPresetThumb && (await page.getByTestId(`rail-${P.A}`).locator('img').getAttribute('src')) === (await presetThumb()), 10_000, 300));

    const count = (await variationRows(P.A).count());
    await (await rowByLabel(P.A, 'blue')).getByRole('button', { name: 'Remove' }).click();
    check('a video can be removed', await until(async () => (await variationRows(P.A).count()) === count - 1 && !(await labels(P.A)).includes('blue'), 10_000) && (await onProgram(page)).w === W.green);
    check('removing asks first and says the original file is not touched; it is still there', (await confirmsAsked(page)).some((m) => /Remove “blue”[\s\S]*original file is not touched/.test(m)) && await page.evaluate(async () => Boolean(await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-assets')).getDirectoryHandle('moved')).getFileHandle('blue.webm').catch(() => null))));

    // A file that disappears while the workstation is open, with no re-check pressed.
    P.V = await create('Vanishing');
    await stage([{ from: join(ASSETS, 'other.mp4'), to: 'picked/vanishing.mp4' }]);
    await pick('sc-assets/picked/vanishing.mp4');
    await page.getByTestId(`add-videos-${P.V}`).click();
    await until(async () => (await variationRows(P.V).count()) === 1, 30_000, 300);
    await page.evaluate(async () => { await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-assets')).getDirectoryHandle('picked')).removeEntry('vanishing.mp4'); });
    await page.getByTestId(`library-${P.V}`).getByRole('button', { name: 'Send to program' }).click();
    check('a file that vanishes while the app is open is flagged as soon as it is asked for, and the picture holds', await until(async () => /Missing: “vanishing”/.test(await statusOf(P.V)), 15_000, 300) && (await onProgram(page)).w === W.green && !(await onProgram(page)).paused, `${await statusOf(P.V)}`);
    await nav(page, 'Performance');
    // The error message stays until it is dismissed, and it lies over the bottom of the grid.
    await page.getByTestId('notice').getByRole('button', { name: 'Dismiss' }).click();
    await page.getByTestId(`card-${P.A}`).click();
    await sleep(1500);
    await nav(page, 'Library');
    await (await openRow(page, P.V)).getByRole('button', { name: 'Delete preset' }).click();
    await until(async () => (await page.getByTestId(`library-${P.V}`).count()) === 0, 15_000);
  });

  // ================================================================ the 443 MB master as a library video
  await section('assets-large-file', async () => {
    page = t.page();
    await library();
    const bytes = statSync(MASTER).size;
    P.L = await create('Large Master');
    await stage([{ from: MASTER, to: 'picked/1129.mov' }]);
    await sleep(3000);
    const used = () => page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
    const usedBefore = await used();
    const memoryBefore = chromeMB();
    const copiesBefore = await storageNames();
    await pick('sc-assets/picked/1129.mov');
    let started = Date.now();
    await page.getByTestId(`add-videos-${P.L}`).click();
    await until(async () => (await variationRows(P.L).count()) === 1, 90_000, 200);
    const referenceMs = Date.now() - started;
    const referenceGrowth = (await used()) - usedBefore;
    check(`a ${(bytes / 1e6).toFixed(0)} MB master is added in place: no copy, in seconds`, (await variationRows(P.L).count()) === 1 && (await storageNames()).join() === copiesBefore.join() && referenceGrowth < 20_000_000 && referenceMs < 20_000, `${referenceMs} ms, browser storage grew ${(referenceGrowth / 1e6).toFixed(1)} MB`);
    await page.getByTestId(`library-${P.L}`).getByRole('button', { name: 'Send to program' }).click();
    const playing = await plays(page, 1934, 40_000);
    await sleep(4000);
    const memoryPlaying = chromeMB();
    check('it plays at its full 1934×1080', playing, JSON.stringify(await onProgram(page)));
    const seeks = [];
    for (const at of [60, 150, 240, 290]) {
      await page.locator('input[aria-label="Playback position"]').fill(String(at));
      const from = Date.now();
      const ok = await until(async () => { const v = await onProgram(page); return v && v.t > at + 0.4 && v.t < at + 6; }, 15_000, 100);
      seeks.push(ok ? Date.now() - from : -1);
    }
    check('seeking across the whole file works', seeks.every((ms) => ms >= 0), seeks.join(' / '));
    const looped = await until(async () => { const v = await onProgram(page); return v && v.t < 30 && !v.paused; }, 30_000, 200);
    check('and it loops', looped);
    const usedBeforeCopy = await used();
    started = Date.now();
    P.LC = await create('Large Master Copy');
    await page.getByTestId(`add-copy-${P.LC}`).setInputFiles(MASTER);
    await until(async () => (await variationRows(P.LC).count()) === 1, 180_000, 500);
    const copyMs = Date.now() - started;
    const copyGrowth = (await used()) - usedBeforeCopy;
    check('the same master can instead be copied into the browser, far beyond 50 MB', (await variationRows(P.LC).count()) === 1 && copyGrowth > bytes * 0.95, `${copyMs} ms, storage grew ${(copyGrowth / 1e6).toFixed(0)} MB`);
    await page.getByTestId(`library-${P.LC}`).getByRole('button', { name: 'Send to program' }).click();
    check('the copy plays', await plays(page, 1934, 40_000));
    measures.largeFile = { bytes, referenceMs, referenceGrowthMB: Math.round(referenceGrowth / 1e6), copyMs, copyGrowthMB: Math.round(copyGrowth / 1e6), chromeMBBefore: memoryBefore, chromeMBPlaying: memoryPlaying, seekMs: seeks };
    await nav(page, 'Performance'); await page.getByTestId(`card-${P.A}`).click(); await sleep(5000); await nav(page, 'Library');
    for (const key of ['LC', 'L']) { await (await openRow(page, P[key])).getByRole('button', { name: 'Delete preset' }).click(); await until(async () => (await page.getByTestId(`library-${P[key]}`).count()) === 0, 20_000); }
    check('deleting a preset frees its browser copy and leaves the picked file alone', await until(async () => (await used()) < usedBeforeCopy + 20_000_000, 20_000, 500) && await page.evaluate(async () => (await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-assets')).getDirectoryHandle('picked')).getFileHandle('1129.mov')).getFile()).size > 400_000_000));
    await page.evaluate(async () => { await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-assets')).getDirectoryHandle('picked')).removeEntry('1129.mov'); });
  });

  // ================================================================ linked folder, duplicate, delete
  await section('assets-folder-duplicate-delete', async () => {
    page = t.page();
    await library();
    await pickFolder('sc-assets/linked');
    await page.getByTestId('folder-link').click();
    await until(async () => /Linked: “linked”/.test(await page.getByTestId('folder-state').innerText()), 30_000);
    P.F = await create('Folder Set');
    const row = await openRow(page, P.F);
    const list = row.getByLabel('Add a video from the linked folder to Folder Set');
    await list.focus();
    await until(async () => (await list.locator('option').count()) === 3, 10_000);
    await list.selectOption('loops/linked-red.mp4');
    await until(async () => (await variationRows(P.F).count()) === 1, 30_000, 300);
    await pick('sc-assets/linked/loops/linked-green.mov');
    await page.getByTestId(`add-videos-${P.F}`).click();
    await until(async () => (await variationRows(P.F).count()) === 2, 30_000, 300);
    const entry = await entryOf(P.F);
    check('videos in the linked folder are remembered by relative path, whether listed or picked', entry.variations.every((v) => v.source.kind === 'folder') && entry.variations.map((v) => v.source.path).sort().join() === 'loops/linked-green.mov,loops/linked-red.mp4', JSON.stringify(entry.variations.map((v) => v.source)));

    const copiesBefore = await storageNames();
    await (await openRow(page, P.A)).getByRole('button', { name: 'Duplicate preset' }).click();
    P.D = await until(() => numberOf('Night Drive copy'), 20_000);
    check('duplicating a preset keeps its videos, order and the one in use', Boolean(P.D) && await until(async () => { const a = await entryOf(P.A); const b = await entryOf(P.D); return b && b.name === 'Night Drive copy' && b.variations.map((v) => v.label).join() === a.variations.map((v) => v.label).join() && b.variations.findIndex((v) => v.id === b.activeId) === a.variations.findIndex((v) => v.id === a.activeId) && b.variations.every((v) => !a.variations.some((x) => x.id === v.id)); }, 20_000, 300));
    check('…without copying any video', (await storageNames()).join() === copiesBefore.join());
    await openRow(page, P.D);
    check('…and the duplicate has its own thumbnails and ready videos', await until(async () => (await page.getByTestId(`library-${P.D}`).locator('[data-testid="variation"][data-state="ready"]').count()) === 3 && (await page.getByTestId(`library-${P.D}`).locator('[data-testid="variation"] .sc-var__thumb img').count()) === 3, 20_000, 300));
    await (await openRow(page, P.D)).getByRole('button', { name: 'Delete preset' }).click();
    await until(async () => (await page.getByTestId(`library-${P.D}`).count()) === 0, 20_000);
    await openRow(page, P.A);
    await page.getByRole('button', { name: 'Re-check assets' }).click();
    check('deleting a duplicate leaves the shared videos of the first preset working', await until(async () => (await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"][data-state="ready"]').count()) === 3, 20_000, 300) && (await storageNames()).join() === copiesBefore.join());
    P.N = await create('Next');
    check('a deleted preset’s number is not reused', Number(P.N) === Number(P.D) + 1 && (await page.getByTestId(`library-${P.D}`).count()) === 0, `${P.D} deleted, next is ${P.N}`);

    // duplicate the official master preset: the automatic original becomes an ordinary variation of the copy
    await openRow(page, '001');
    if (!/Video ready/.test(await statusOf('001'))) { await page.getByTestId('play-file-001').setInputFiles(t.MASTER); await until(async () => /Video ready/.test(await statusOf('001')), 60_000, 500); }
    await (await openRow(page, '001')).getByRole('button', { name: 'Duplicate preset' }).click();
    P.M = await until(() => numberOf('Liquid Motion copy'), 30_000);
    check('duplicating Liquid Motion gives a preset that plays the same master', await until(async () => /Video ready · “Original”/.test(await statusOf(P.M)), 20_000, 300), await statusOf(P.M).catch(() => ''));
    const copy = await entryOf(P.M);
    check('…keeping its 1.5 s loop overlap', copy?.variations[0]?.loop.mode === 'crossfade' && copy.variations[0].loop.overlapSec === 1.5, JSON.stringify(copy?.variations[0]?.loop));
    await (await openRow(page, P.N)).getByRole('button', { name: 'Delete preset' }).click();
  });

  // ================================================================ backup and restore
  await section('assets-backup', async () => {
    page = t.page();
    await library();
    const download = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByTestId('library-export').click();
    const file = join(WORK, 'library.json');
    await (await download).saveAs(file);
    const text = readFileSync(file, 'utf8');
    const saved = JSON.parse(text);
    check('the library manifest holds presets, variations, order, loop settings and thumbnails', saved.kind === 'signal-control.library' && saved.presets.find((p) => p.presetId === P.A)?.variations.map((v) => v.label).join() === 'red,green,Fractal take' && saved.presets.find((p) => p.presetId === P.A).variations.some((v) => v.loop.mode !== 'default') && Object.keys(saved.artwork).length >= 5);
    check('…and no absolute path, blob address, file handle or video data', !/\/Users\/|blob:|file:\/\/|data:video|sc-assets/.test(text) && text.length < 3_000_000, `${(text.length / 1e3).toFixed(0)} kB`);

    const before = await stored();
    await openRow(page, P.F);
    await page.getByTestId(`library-${P.F}`).getByRole('button', { name: 'Send to program' }).click();
    await until(async () => { const v = await onProgram(page); return v && !v.paused && v.t > 0.5; }, 20_000, 200);
    await sleep(5000);
    await (await openRow(page, P.A)).getByRole('button', { name: 'Delete preset' }).click();
    await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 0, 20_000);
    await page.getByTestId('library-import').setInputFiles(file);
    const summary = await until(async () => (await page.getByTestId('import-preview').count()) === 1 && (await page.getByTestId('import-preview').innerText()), 10_000);
    check('import says what it will do before doing it', /1 preset\(s\) added/.test(String(summary)), summary);
    await shot(page, 'p2-04-import');
    const playing = await onProgram(page);
    const readAt = Date.now();
    await page.getByTestId('import-apply').click();
    const restored = await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 1, 30_000);
    await sleep(1500);
    const still = await onProgram(page);
    // A looping clip comes back round to the start by itself, so compare with where the playhead should be by now.
    const period = playing.d - 1.5; // this preset loops with the 1.5 s crossfade
    const expected = (playing.t + (Date.now() - readAt) / 1000) % period;
    const off = still ? Math.min(Math.abs(still.t - expected), period - Math.abs(still.t - expected)) : 99;
    check('importing does not restart a video that did not change', still?.src === playing.src && !still.paused && off < 0.7, `was at ${playing.t.toFixed(1)} s, expected ${expected.toFixed(1)} s, found ${still?.t.toFixed(1)} s in a ${period.toFixed(1)} s loop; same source: ${still?.src === playing.src}`);
    await openRow(page, P.A);
    check('a deleted preset is restored with its videos, order and loop settings', restored && (await labels(P.A)).join() === 'red,green,Fractal take' && (await entryOf(P.A)).variations.find((v) => v.label === 'green').loop.mode === 'crossfade');
    // Its handles went with the deletion, so files picked in place need relinking; the browser copy went too.
    check('videos whose references were removed by the delete are honestly shown as missing', await until(async () => (await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"][data-state="missing"]').count()) === 3, 20_000, 300));
    await stage([{ from: join(ASSETS, 'green.mov'), to: 'moved/green.mov' }, { from: join(ASSETS, 'other.mp4'), to: 'moved/other.mp4' }]);
    await pickFolder('sc-assets/moved');
    await page.getByTestId('relink-folder').click();
    check('…and “Relink missing from a folder” brings them back', await until(async () => (await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"][data-state="ready"]').count()) === 3, 40_000, 300), await noticeText(page));
    await page.getByRole('button', { name: 'Undo last import' }).click();
    check('the import can be undone', await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 0, 30_000) && (await stored()).length === before.length - 1);
    await page.getByTestId('library-import').setInputFiles(file);
    await page.getByTestId('import-apply').click();
    await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 1, 30_000);
    await pickFolder('sc-assets/moved');
    await page.getByTestId('relink-folder').click();
    await sleep(3000);
    writeFileSync(join(WORK, 'bad-library.json'), '{"kind":"signal-control.library","schema":9,"presets":[]}');
    await page.getByTestId('library-import').setInputFiles(join(WORK, 'bad-library.json'));
    check('a library from a newer version is refused', await until(async () => /newer version/.test(await noticeText(page)), 10_000) && (await page.getByTestId('import-preview').count()) === 0);
  });

  // ================================================================ private cloud media
  await section('assets-cloud', async () => {
    page = t.page();
    // A small clip, placed in the private bucket of the DEV project by the test, and removed by exact path afterwards.
    const objectPath = `presets/990/sc5-p2-test-${ids.manifest.run}.mp4`;
    const put = await service.storage.from('signal-control-media').upload(objectPath, readFileSync(join(ASSETS, 'red.mp4')), { contentType: 'video/mp4' });
    if (put.error) throw new Error(`test upload: ${put.error.message}`);
    ids.manifest.objectPaths.push(objectPath);
    writeFileSync(join(WORK, 'e2e-manifest.json'), JSON.stringify(ids.manifest, null, 2));
    await library();
    const id = await create('Cloud Set');
    await (await openRow(page, id)).getByRole('button', { name: 'Register cloud video…' }).click();
    await page.getByLabel('Cloud folder preset number').fill('990');
    await page.getByRole('button', { name: 'List videos' }).click();
    const listed = await until(async () => /sc5-p2-test-/.test(await page.locator('.sc-dialog').innerText()), 20_000, 300);
    check('videos already in the private bucket can be listed', listed);
    await shot(page, 'p2-05-cloud');
    await page.locator('.sc-cloud li', { hasText: objectPath }).getByRole('button', { name: 'Register' }).click();
    check('one can be registered as a variation without uploading or downloading it all', await until(async () => (await variationRows(id).count()) === 1, 40_000, 300) && (await entryOf(id)).variations[0].source.path === objectPath, await noticeText(page));
    check('…and the stored record holds only its bucket path, no signed address or token', !/token=|https?:\/\//.test(JSON.stringify(await entryOf(id))));
    await page.getByRole('button', { name: 'Re-check assets' }).click(); await sleep(4000);
    await page.getByTestId(`library-${id}`).getByRole('button', { name: 'Send to program' }).click();
    check('the registered cloud video plays from a signed address', await plays(page, W.red, 40_000) && /^https:.*token=/.test((await onProgram(page)).src));
    await nav(page, 'Engine'); await page.getByTestId('engine-tab-fx').click();
    await page.getByTestId('fx-mirror').getByLabel('Enable Mirror').setChecked(true);
    await page.locator('input[aria-label="Mirror intensity"]').first().fill('1');
    await sleep(3000);
    const state = await page.getByTestId('fx-canvas').first().evaluate((c) => ({ active: c.dataset.active, passes: c.dataset.passes, failed: c.dataset.failed ?? '' }));
    // What is actually on screen: a screenshot of the program picture, averaged.
    const picture = (await page.locator('.sc-stage').first().screenshot()).toString('base64');
    const luma = await page.evaluate(async (data) => { const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()); const g = new OffscreenCanvas(64, 36).getContext('2d'); g.drawImage(bitmap, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; return Math.round(s / (d.length / 4)); }, picture);
    await shot(page, 'p2-09-cloud-with-effect');
    check('effects work on cloud video: the effect is drawing and the picture is not black', state.active === 'on' && Number(state.passes) >= 1 && !state.failed && luma > 30, JSON.stringify({ ...state, screenLuma: luma }));
    await page.getByTestId('fx-mirror').getByLabel('Enable Mirror').setChecked(false);
    const gone = await service.storage.from('signal-control-media').remove([objectPath]);
    if (gone.error) throw new Error(gone.error.message);
    await nav(page, 'Library'); await openRow(page, id);
    await page.getByRole('button', { name: 'Re-check assets' }).click();
    check('a cloud object that has been removed is reported missing on re-check', await until(async () => (await page.getByTestId(`library-${id}`).locator('[data-testid="variation"][data-state="missing"]').count()) === 1, 30_000, 300));
  });

  // ================================================================ after quitting Chrome
  await section('assets-restart', async () => {
    page = t.page();
    await library();
    await openRow(page, P.A);
    await page.getByTestId(`add-session-${P.A}`).setInputFiles(join(FIXTURES, 'test-clip-a.mp4'));
    await until(async () => (await variationRows(P.A).count()) === 4, 30_000, 300);
    await pick('sc-assets/picked/red.mp4');
    await stage([{ from: join(ASSETS, 'red.mp4'), to: 'picked/red.mp4' }, { from: join(ASSETS, 'blue.webm'), to: 'picked/blue.webm' }]);
    const id = await create('Loose Files');
    await pick('sc-assets/picked/red.mp4', 'sc-assets/picked/blue.webm');
    await page.getByTestId(`add-videos-${id}`).click();
    await until(async () => (await variationRows(id).count()) === 2, 30_000, 300);
    // a saved configuration: its own transition, its own effect chain
    await openRow(page, P.A);
    await page.getByLabel('Transition into Night Drive').selectOption('dip');
    await page.getByTestId(`library-${P.A}`).locator('summary', { hasText: /own look/ }).click();
    await page.getByLabel('Night Drive uses its own effect chain and audio links').check();
    await page.getByLabel('Night Drive uses its own colour palette').check();
    await page.getByLabel('Night Drive palette colour 1').fill('#123456');
    await sleep(800);
    const looksBefore = await page.evaluate(() => localStorage.getItem(window.scName('sc5.preset-profiles')));
    const before = await stored();
    const thumbsBefore = await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count();

    page = await t.restart();
    await installHooks();
    await library();
    const after = await stored();
    check('after quitting and reopening Chrome, every preset, variation, order and setting is still there', JSON.stringify(after) === JSON.stringify(before), `${after.length} entries`);
    const looksAfter = await page.evaluate(() => localStorage.getItem(window.scName('sc5.preset-profiles')));
    await openRow(page, P.A);
    check('…and so are saved preset configurations (transition, effect chain, palette)', looksAfter === looksBefore && /#123456/.test(looksAfter) && (await page.getByLabel('Transition into Night Drive').inputValue()) === 'dip');
    check('…with its thumbnails', await until(async () => (await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()) === thumbsBefore, 20_000, 300));
    await openRow(page, id);
    check('files added in place play again after the restart (stand-in handles)', await until(async () => (await page.getByTestId(`library-${id}`).locator('[data-testid="variation"][data-state="ready"]').count()) === 2, 20_000, 300));
    await openRow(page, P.F);
    check('linked-folder videos are ready again after the restart', await until(async () => (await page.getByTestId(`library-${P.F}`).locator('[data-testid="variation"][data-state="ready"]').count()) === 2, 20_000, 300));
    await openRow(page, P.A);
    check('a session-only video says it ended with the session, and can be relinked', await until(async () => (await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"][data-state="session-ended"]').count()) === 1, 20_000, 300) && (await page.getByTestId(`library-${P.A}`).getByTestId('variation-relink-input').count()) >= 1);

    // Chrome asking again for permission, one file per click (simulated).
    await page.evaluate(() => { sessionStorage.setItem('sc-file-permission', 'prompt'); sessionStorage.removeItem('sc-granted'); });
    await page.reload();
    const banner = await until(async () => (await page.getByTestId('reconnect-files-banner').count()) === 1, 20_000);
    check('if Chrome wants permission again, the workstation says how many files and offers Reconnect (simulated)', banner, banner ? await page.getByTestId('reconnect-files-banner').innerText() : '');
    let clicks = 0;
    while (clicks < 12 && (await page.getByTestId('reconnect-files-banner').count()) === 1) { await page.getByTestId('reconnect-files-banner').getByRole('button').click(); clicks += 1; await sleep(1500); }
    measures.reconnectClicks = clicks;
    check('repeated clicks restore every file, and progress is reported', (await page.getByTestId('reconnect-files-banner').count()) === 0, `${clicks} click(s)`);
    await page.evaluate(() => sessionStorage.removeItem('sc-file-permission'));
  });

  // ================================================================ a different web address, as production will be
  await section('assets-new-address', async () => {
    page = t.page();
    await library();
    const download = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByTestId('library-export').click();
    const file = join(WORK, 'library-move.json');
    await (await download).saveAs(file);
    const here = await stored();
    const other = BASE.replace('//localhost', '//127.0.0.1');
    if (other === BASE) throw new Error('this test expects SC_BASE on localhost');
    await page.goto(`${other}/signal-control/library`);
    await until(async () => (await page.getByTestId('library-001').count()) === 1, 30_000);
    await sleep(1500);
    check('a new web address starts with its own empty library (browser storage does not carry across)', (await page.locator('[data-testid="library-list"] > li').count()) === 16 && /0 added videos/.test(await page.getByTestId('media-health').innerText()));
    await page.getByTestId('library-import').setInputFiles(file);
    await page.getByTestId('import-apply').click();
    await until(async () => (await page.getByTestId(`library-${P.A}`).count()) === 1, 40_000);
    await sleep(2000);
    const missing = Number(/(\d+) need attention/.exec(await page.getByTestId('media-health').innerText())?.[1] ?? 0);
    check('importing the manifest there restores the presets and thumbnails, with videos honestly marked missing', missing >= 1 && (await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()) >= 3, await page.getByTestId('media-health').innerText());
    await page.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('sc-assets', { recursive: true }).catch(() => undefined); });
    await stage([{ from: join(ASSETS, 'red.mp4'), to: 'show/a.mp4' }, { from: join(ASSETS, 'green.mov'), to: 'show/b.mov' }, { from: join(ASSETS, 'blue.webm'), to: 'show/c.webm' }, { from: join(ASSETS, 'other.mp4'), to: 'show/deeper/d.mp4' }]);
    await pickFolder('sc-assets/show');
    await page.getByTestId('relink-folder').click();
    await until(async () => /Relinked \d+ video/.test(await noticeText(page)), 60_000, 300);
    const relinkedNotice = await noticeText(page);
    await openRow(page, P.A);
    check('one “Relink missing from a folder” reconnects them by content', await until(async () => (await page.getByTestId(`library-${P.A}`).locator('[data-testid="variation"][data-state="ready"]').count()) >= 3, 30_000, 300), relinkedNotice);
    measures.newAddress = { presets: here.length, notice: relinkedNotice };
    await page.evaluate(async () => { sessionStorage.removeItem('sc-pickers'); await (await navigator.storage.getDirectory()).removeEntry('sc-assets', { recursive: true }); });
    await page.goto(`${BASE}/signal-control/library`);
    await until(async () => (await page.getByTestId('library-001').count()) === 1, 30_000);
    check('the first address still has its library', JSON.stringify(await stored()) === JSON.stringify(here));
  });

  // ================================================================ a large library
  await section('assets-scale', async () => {
    page = t.page();
    await library();
    const known = await stored();
    const folderVideo = (await entryOf(P.F)).variations;
    const presets = Array.from({ length: 105 }, (_, i) => {
      const number = String(100 + i).padStart(3, '0');
      const variations = folderVideo.map((v, k) => ({ ...v, id: `v-scale-${number}-${k}`, label: `Scale ${number} take ${k + 1}` }))
        .concat([{ ...folderVideo[0], id: `v-scale-${number}-x`, label: `Scale ${number} take 3` }]);
      return { presetId: number, custom: true, name: `Scale Preset ${number}`, variations, activeId: variations[i % 2].id, loop: { mode: 'default', overlapSec: 1.5 } };
    });
    /** Frame rate and main-thread stalls over a few seconds. */
    const smoothness = (target = page, ms = 8000) => target.evaluate((duration) => new Promise((resolve) => {
      const long = [];
      const observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) long.push(e.duration); });
      observer.observe({ type: 'longtask', buffered: false });
      let frames = 0; let worst = 0; let last = performance.now(); const start = last;
      const tick = (now) => { frames += 1; worst = Math.max(worst, now - last); last = now; if (now - start < duration) requestAnimationFrame(tick); else { observer.disconnect(); resolve({ fps: Math.round((frames * 1000) / (now - start)), worstFrameMs: Math.round(worst), longTasks: long.length, longestTaskMs: Math.round(Math.max(0, ...long)), heapMB: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6), nodes: document.getElementsByTagName('*').length }); } };
      requestAnimationFrame(tick);
    }), ms);
    const blank = await t.context().newPage();
    await blank.goto(`${BASE}/signal-control/nothing-here`);
    await sleep(2000);
    const blankPage = await smoothness(blank, 4000);
    await blank.close();
    await page.bringToFront();
    await page.getByTestId(`library-${P.F}`).waitFor();
    await (await openRow(page, P.F)).getByRole('button', { name: 'Send to program' }).click();
    await plays(page, W.red, 30_000);
    await sleep(2500);
    const smallLibrary = await smoothness();
    await nav(page, 'Performance'); await sleep(2000);
    const smallGrid = await smoothness();
    await nav(page, 'Library');
    await page.getByTestId('library-001').waitFor();
    const smallCount = await page.locator('[data-testid="library-list"] > li').count();
    const thumb = await page.locator(`[data-testid="library-${P.F}"] .sc-lib__thumb img`).evaluate(async (img) => { const b = await (await fetch(img.src)).blob(); return new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); });
    writeFileSync(join(WORK, 'scale-library.json'), JSON.stringify({ kind: 'signal-control.library', schema: 1, exportedAt: 'test', presets, looks: {}, artwork: Object.fromEntries(presets.slice(0, 55).map((p) => [p.presetId, thumb])) }));
    await page.getByTestId('library-import').setInputFiles(join(WORK, 'scale-library.json'));
    let started = Date.now();
    await page.getByTestId('import-apply').click();
    const imported = await until(async () => (await page.getByTestId('library-204').count()) === 1, 120_000, 200);
    const importMs = Date.now() - started;
    const total = await page.locator('[data-testid="library-list"] > li').count();
    check('a library of more than 100 presets imports and lists', imported && total >= 120, `${total} presets, ${importMs} ms`);
    check('more than 300 video variations are all checked and ready', await until(async () => /· (3[1-9]\d) added videos/.test(await page.getByTestId('media-health').innerText()), 30_000), await page.getByTestId('media-health').innerText());
    await page.reload();
    started = Date.now();
    const opened = await until(async () => (await page.getByTestId('library-204').count()) === 1 && /Video ready/.test(await statusOf('204')), 60_000, 100);
    const openMs = Date.now() - started;
    check('reopening the large library shows every preset’s status quickly', Boolean(opened) && openMs < 10_000, `${openMs} ms`);
    await page.getByLabel('Search presets').fill('Scale Preset 177');
    started = Date.now();
    await until(async () => (await page.locator('[data-testid="library-list"] > li').count()) === 1, 5000, 20);
    const searchMs = Date.now() - started;
    await page.getByLabel('Search presets').fill('');
    await page.getByLabel('Show presets').selectOption('added');
    const added = await page.locator('[data-testid="library-list"] > li').count();
    await page.getByLabel('Show presets').selectOption('all');
    check('search and filter find presets among them', searchMs < 2000 && added >= 105, `search ${searchMs} ms, ${added} added presets`);
    await page.getByTestId('rail-177').click();
    check('choosing a preset in the visual library opens and shows its row', await until(async () => (await page.getByTestId('library-177').getAttribute('data-open')) === 'yes', 8000));
    await shot(page, 'p2-06-library-large');
    await plays(page, W.red, 30_000);
    await sleep(2500);

    const onLibrary = await smoothness();
    await nav(page, 'Performance'); await sleep(2000);
    const onGrid = await smoothness();
    const noWorse = (large, small) => large.fps >= small.fps * 0.9 && large.longestTaskMs < 120 && large.worstFrameMs < Math.max(60, small.worstFrameMs * 1.8);
    check(`with ${total} presets the Library tab runs no worse than with ${smallCount}`, noWorse(onLibrary, smallLibrary), `large ${JSON.stringify(onLibrary)} · small ${JSON.stringify(smallLibrary)} · empty page ${blankPage.fps} fps`);
    check(`with ${total} presets the performance view runs no worse than with ${smallCount}`, noWorse(onGrid, smallGrid), `large ${JSON.stringify(onGrid)} · small ${JSON.stringify(smallGrid)}`);
    const cards = await page.getByTestId('preset-grid').locator('> li').count();
    const layout = await page.getByTestId('preset-grid').evaluate((g) => { const r = g.firstElementChild.getBoundingClientRect(); return { cardWidth: Math.round(r.width), columns: getComputedStyle(g).gridTemplateColumns.split(' ').length, scrolls: g.scrollHeight > g.clientHeight + 10 }; });
    check('the approved three-column grid holds them all, scrolling, with a search box', cards === total && layout.columns === 3 && layout.scrolls && (await page.getByLabel('Find a preset').count()) === 1, JSON.stringify({ cards, ...layout }));
    await shot(page, 'p2-07-grid-large');
    await page.getByLabel('Find a preset').fill('204');
    check('the grid search narrows the cards', await until(async () => (await page.getByTestId('preset-grid').locator('> li').count()) === 1, 5000));
    await page.getByLabel('Find a preset').fill('');

    /** Video elements that currently hold a source, and how many different videos any player has been given. */
    const loaded = (target) => target.evaluate(() => ({ withSource: window.__videos.map((ref) => ref.deref()).filter((v) => v?.getAttribute('src')).length, videos: window.__sources.size }));
    await nav(page, 'Library');
    await page.reload();
    await until(async () => (await page.getByTestId('library-204').count()) === 1, 60_000, 200);
    await plays(page, W.red, 30_000).catch(() => undefined);
    await sleep(9000);
    const fresh = await loaded(page);
    check('opening a 120-preset library loads one video, not hundreds', fresh.videos === 1 && fresh.withSource <= 2, JSON.stringify(fresh));
    await openRow(page, '150'); await openRow(page, '190'); await sleep(1500);
    const browsing = await loaded(page);
    check('browsing preset rows loads no video', browsing.videos === 1, JSON.stringify(browsing));
    let most = 0;
    /** When more than two hold a video, what each one is: so a failure can be explained rather than guessed at. */
    let extra = null;
    const describe = (target) => target.evaluate(() => ({ status: document.querySelector('[data-testid="program-status"]')?.textContent, players: window.__videos.map((ref) => ref.deref()).filter((v) => v?.getAttribute('src')).map((v) => ({ where: !v.isConnected ? 'not on the page' : v.closest('.sc-deck__videos') ? 'program deck' : v.closest('[data-overlay]') ? 'overlay' : 'elsewhere', w: v.videoWidth, at: Math.round(v.currentTime * 10) / 10, of: Math.round(v.duration * 10) / 10, z: v.style.zIndex, opacity: v.style.opacity, paused: v.paused, ready: v.readyState })) }));
    await nav(page, 'Performance');
    for (const number of ['101', '102', '103']) {
      await page.getByTestId(`card-${number}`).click();
      const end = Date.now() + 6500;
      while (Date.now() < end) { const n = (await loaded(page)).withSource; most = Math.max(most, n); if (n > 2 && !extra) extra = { after: number, msSinceClick: 6500 - (end - Date.now()), ...(await describe(page)) }; await sleep(60); }
    }
    const length = (await onProgram(page)).d;
    await page.locator('input[aria-label="Playback position"]').fill(String(Math.max(0, length - 4.5)));
    let atLoop = 0;
    const end = Date.now() + 8000;
    while (Date.now() < end) { const n = (await loaded(page)).withSource; atLoop = Math.max(atLoop, n); most = Math.max(most, n); await sleep(60); }
    await sleep(2000);
    const settled = await loaded(page);
    // One case needs a third, within the three-player limit: a change asked for while the video on air is crossfading
    // into its own next pass (both passes are on screen, and the new video is loading). These test clips are 8 to 10
    // seconds long and are changed every 6.5, so the two sometimes coincide. Anything else with three is a fault.
    const loopAndChange = (found) => {
      if (!found || found.players.length !== 3 || !found.players.every((v) => v.where === 'program deck')) return false;
      const onScreen = found.players.filter((v) => v.z);
      const loading = found.players.filter((v) => !v.z && Number(v.opacity) === 0);
      return onScreen.length === 2 && onScreen[0].w === onScreen[1].w && onScreen[0].of === onScreen[1].of && onScreen.some((v) => v.at > v.of - 2.5) && onScreen.some((v) => v.at < 2.5) && loading.length === 1;
    };
    check('only the active video is loaded, plus one standby during a transition or ahead of a loop (a third only for a change made during a loop crossfade)', (most <= 2 || (most === 3 && loopAndChange(extra))) && atLoop === 2 && settled.withSource <= 2, `most at once ${most}, at the loop ${atLoop}, settled ${settled.withSource}${extra ? ` · more than two: ${JSON.stringify(extra)}` : ''}`);
    measures.loading = { onOpen: fresh, mostAtOnce: most, atLoop, settled };

    await nav(page, 'Library');
    await openRow(page, P.F);
    await page.getByTestId('make-thumbnails').click();
    await until(async () => /Thumbnails \d+\/\d+/.test(await page.getByTestId('media-health').innerText()), 20_000, 50);
    const idle = page.getByTestId(`library-${P.F}`).locator('[data-testid="variation"]').filter({ hasNot: page.locator('.sc-tag--air') }).first();
    const target = await idle.getAttribute('data-variation');
    const asked = Date.now();
    await idle.getByRole('button', { name: 'Use' }).click();
    const switchedWhileBusy = await until(async () => (await entryOf(P.F)).activeId === target, 4000, 50);
    const waitedMs = Date.now() - asked;
    const stillMaking = /Thumbnails \d+\/\d+/.test(await page.getByTestId('media-health').innerText());
    check('switching a video does not wait behind thumbnail generation', switchedWhileBusy && stillMaking && waitedMs < 3000, `${waitedMs} ms, thumbnails still running: ${stillMaking}`);
    const made = await until(async () => /Made \d+ of \d+ missing thumbnails/.test(await noticeText(page)) && noticeText(page), 240_000, 500);
    check('missing thumbnails are made in bulk from video frames', /Made (\d+) of \1 /.test(String(made)), String(made));
    await nav(page, 'Performance');

    await closeOthers();
    const popup = t.context().waitForEvent('page', { timeout: 20_000 });
    await page.getByTestId('open-projector').click();
    const projector = await popup;
    await sleep(3000);
    const switches = [];
    for (let i = 0; i < 24; i += 1) {
      const number = String(100 + ((i * 37) % 105)).padStart(3, '0');
      const width = ((Number(number) - 100) % 2) === 0 ? folderVideo[0].width : folderVideo[1].width;
      const at = Date.now();
      await page.getByTestId(`card-${number}`).click();
      const ok = await until(async () => { const v = await onProgram(projector); return v && v.w === width && !v.paused && v.src !== switches.at(-1)?.src; }, 15_000, 40);
      switches.push({ number, ok: Boolean(ok), ms: Date.now() - at, src: (await onProgram(projector))?.src });
      await sleep(600);
    }
    const times = switches.map((x) => x.ms).sort((a, b) => a - b);
    const switching = { switches: switches.length, failed: switches.filter((x) => !x.ok).length, medianMs: times[times.length >> 1], maxMs: times.at(-1) };
    check('24 quick switches across the large library all reach the projector', switching.failed === 0, JSON.stringify(switching));
    await sleep(3000);
    const players = { most: 0, least: 99 };
    const until10 = Date.now() + 11_000;
    while (Date.now() < until10) {
      for (const target of [page, projector]) { const n = await target.locator('.sc-stage .sc-deck__videos video').count(); players.most = Math.max(players.most, n); players.least = Math.min(players.least, n); }
      await sleep(100);
    }
    check('…and old players are released: never more than the active one and a loop standby, in either window', players.most <= 2 && players.least === 1, JSON.stringify(players));
    await projector.close();
    measures.largeLibrary = { presets: total, importMs, openMs, searchMs, blankPage, smallCount, smallLibrary, smallGrid, onLibrary, onGrid, switching };

    // leave the profile as it was before this section
    await nav(page, 'Library');
    await page.getByRole('button', { name: 'Undo last import' }).click();
    check('undo removes the whole large import again', await until(async () => (await page.getByTestId('library-204').count()) === 0, 60_000, 300) && (await stored()).length === known.length);
    await page.evaluate(async () => { sessionStorage.removeItem('sc-pickers'); await (await navigator.storage.getDirectory()).removeEntry('sc-assets', { recursive: true }); });
  });

  // ================================================================ deleting stays deleted
  await section('assets-delete', async () => {
    page = t.page();
    await closeOthers();
    await library();
    const gone = async (id) => (await page.getByTestId(`library-${id}`).count()) === 0 && !(await entryOf(id));
    const keep = await create('Keep Me');
    const drop = await create('Drop Me');
    await page.reload(); await until(async () => (await page.getByTestId(`library-${drop}`).count()) === 1, 20_000); await sleep(1000);
    await (await openRow(page, drop)).getByRole('button', { name: 'Delete preset' }).click();
    await until(async () => (await page.getByTestId(`library-${drop}`).count()) === 0, 15_000);
    // any later edit used to republish an out-of-date list
    const other = await openRow(page, keep);
    await other.getByTestId(`rename-${keep}`).fill('Kept'); await other.getByTestId(`rename-${keep}`).press('Enter');
    await sleep(1500);
    check('a preset deleted after a reload does not come back after the next edit', await gone(drop));
    await page.reload(); await until(async () => (await page.getByTestId(`library-${keep}`).count()) === 1, 20_000); await sleep(2000);
    check('…nor after another reload', await gone(drop));
    await (await openRow(page, keep)).getByRole('button', { name: 'Delete preset' }).click();
    await until(async () => (await page.getByTestId(`library-${keep}`).count()) === 0, 15_000);

    // a preset created by the earlier V5 build, as it stored it
    await page.evaluate(() => new Promise((resolve, reject) => { const r = indexedDB.open(window.scName('signal-control')); r.onsuccess = () => { const tx = r.result.transaction('custom', 'readwrite'); tx.objectStore('custom').put({ presetId: '080', name: 'From The Earlier Version' }); tx.oncomplete = () => { r.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); }; }));
    await page.reload();
    check('a preset added with the earlier V5 build is carried into the library', await until(async () => /From The Earlier Version/i.test((await page.getByTestId('library-080').textContent()) ?? ''), 20_000) && (await entryOf('080'))?.name === 'From The Earlier Version');
    await sleep(1000);
    await (await openRow(page, '080')).getByRole('button', { name: 'Delete preset' }).click();
    await until(async () => (await page.getByTestId('library-080').count()) === 0, 15_000);
    await page.reload(); await until(async () => (await page.getByTestId('library-001').count()) === 1, 20_000); await sleep(2000);
    check('…and can be deleted for good', await gone('080'));
  });

  // ================================================================ what was left alone
  await section('assets-boundaries', async () => {
    const calls = [...backend].sort();
    measures.backendCalls = calls;
    const functions = calls.filter((c) => c.includes('/functions/v1/') && !/\/functions\/v1\/portal-(passkey|session)/.test(c));
    const writes = calls.filter((c) => /^(POST|PUT|PATCH|DELETE) \/storage\/v1\/(object|upload)/.test(c) && !/\/object\/(sign|list)\//.test(c));
    check('the asset manager sent nothing to any portal function, including upload confirmation and scanning', calls.length > 0 && functions.length === 0, functions.slice(0, 4).join(' ') || `${calls.length} distinct backend calls`);
    check('and uploaded, replaced or deleted nothing in any storage bucket', writes.length === 0, writes.slice(0, 4).join(' '));
    const touched = calls.filter((c) => /submission|collaboration_(files|assets|uploads)|scan/i.test(c));
    check('and touched no submission or scanning tables', touched.length === 0, touched.slice(0, 4).join(' '));
    const after = statSync(MASTER);
    check('the original 443 MB master is byte for byte unchanged', (await sha256(MASTER)) === masterBefore.sha && after.size === masterBefore.stat.size && after.mtimeMs === masterBefore.stat.mtimeMs, `${masterBefore.sha.slice(0, 16)}… ${after.size} bytes`);
  });
}
