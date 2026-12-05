// Browser acceptance for the Graphic Overlay Studio (Stage C). Run through e2e.mjs. Needs SC_OVERLAY_FIXTURES, made by
// make-overlay-fixtures.sh (transparent APNG/GIF/WebP/WebM and some large files).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmsAsked } from './confirm-helper.mjs';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const GENERATORS = ['particles', 'starfield', 'rings', 'grid', 'spectrum', 'radial', 'waveform', 'scan', 'trails', 'typography'];
const AUDIO_GENERATORS = ['spectrum', 'radial', 'waveform'];

export async function runOverlaySections(t) {
  const { section, check, measures, sleep, nav, openRow, shot, noticeText, watch, BASE, WORK, MASTER, FIXTURES, ART, service, ids } = t;
  const until = (fn, timeout, step) => t.until(async () => { try { return await fn(); } catch (error) { if (/context was destroyed|navigation|has been closed/i.test(error.message)) return null; throw error; } }, timeout, step);
  let page;
  let projector;
  const m = (measures.overlays = {});
  const file = (name) => join(ART, name);
  const made = (name) => join(WORK, name);

  // ---------------------------------------------------------------- helpers
  const clearNotice = async (target = page) => { const button = target.getByTestId('notice').getByRole('button', { name: 'Dismiss' }); if (await button.count()) await button.first().click().catch(() => undefined); };
  const studio = async (tab = 'stack') => {
    await clearNotice();
    if (!page.url().endsWith('/signal-control/engine')) await nav(page, 'Engine');
    await page.getByTestId('engine-tab-overlays').click();
    await page.getByTestId(`overlay-tab-${tab}`).click();
  };
  const assetCards = () => page.locator('[data-testid="overlay-assets"] .sc-ovcard');
  const assetNames = () => assetCards().evaluateAll((els) => els.map((e) => e.dataset.name));
  const card = (name) => page.locator(`[data-testid="overlay-assets"] .sc-ovcard[data-name="${name}"]`);
  const openAsset = async (name) => { const c = card(name); await c.waitFor(); if ((await c.getByRole('button', { name: `Manage ${name}`, exact: true }).getAttribute('aria-expanded')) !== 'true') await c.getByRole('button', { name: `Manage ${name}`, exact: true }).click(); return c; };
  const idle = () => until(async () => (await page.getByTestId('overlay-busy').count()) === 0, 60_000, 200);
  const importLibrary = async (...paths) => { await page.getByTestId('overlay-lib-import').setInputFiles(paths); await sleep(400); await idle(); await sleep(500); };
  const stackRows = () => page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li');
  const removeAll = async () => { await studio('stack'); for (let n = await stackRows().count(); n > 0; n -= 1) await stackRows().first().locator('button[aria-label$=" remove"]').click(); };
  const openRowByName = async (name) => { const button = page.locator('[data-testid="overlay-panel"] .sc-fx__name', { has: page.locator(`span:text-is("${name}")`) }).first(); if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click(); };
  /** The performance limits sit in a panel that is closed whenever the studio is opened afresh. */
  const limit = async (label, value) => { await studio('stack'); const panel = page.locator('.sc-ovlimits'); if ((await panel.getAttribute('open')) === null) await panel.locator('summary').click(); await page.getByLabel(label, { exact: true }).selectOption(value); };
  const set = (label, value) => page.locator(`input[type="range"][aria-label="${label}"]`).first().fill(String(value));
  const pickOption = (label, value) => page.getByLabel(label, { exact: true }).first().selectOption(value);

  /** The overlays a window is drawing right now. */
  const drawn = (target) => target.evaluate(() => [...document.querySelectorAll('.sc-program__frame [data-overlay], .sc-output__frame [data-overlay]')].map((e) => ({
    id: e.dataset.overlay, kind: e.dataset.kind, generator: e.dataset.generator ?? '', state: e.dataset.state, alpha: Number(e.dataset.alpha ?? 0), phase: Number(e.dataset.phase ?? 0), energy: Number(e.dataset.energy ?? 0),
    opacity: Number(e.style.opacity), left: e.style.left, top: e.style.top, transform: e.style.transform, blend: e.style.mixBlendMode, filter: e.style.filter,
    canvas: Boolean(e.querySelector('canvas')), img: e.querySelector('img')?.naturalWidth ?? 0, video: e.querySelector('video') ? { playing: !e.querySelector('video').paused, t: e.querySelector('video').currentTime, rate: e.querySelector('video').playbackRate, w: e.querySelector('video').videoWidth } : null,
  })));
  /** What one overlay canvas holds, reduced to 96×54: the share of lit pixels, and the pixels themselves. */
  const pixels = (target, selector) => target.evaluate((sel) => {
    const canvas = document.querySelector(`.sc-program__frame ${sel} canvas, .sc-output__frame ${sel} canvas, .sc-ovpreview ${sel} canvas`);
    if (!canvas || !canvas.width) return null;
    const g = new OffscreenCanvas(96, 54).getContext('2d', { willReadFrequently: true });
    g.drawImage(canvas, 0, 0, 96, 54);
    const data = g.getImageData(0, 0, 96, 54).data;
    let lit = 0; let cx = 0; let cy = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 12) { lit += 1; cx += (i / 4) % 96; cy += Math.floor(i / 4 / 96); }
    return { lit: lit / (96 * 54), cx: lit ? cx / lit : -1, cy: lit ? cy / lit : -1, data: [...data], w: canvas.width, h: canvas.height };
  }, selector);
  const difference = (a, b) => { let sum = 0; for (let i = 0; i < a.data.length; i += 4) sum += Math.abs(a.data[i + 3] - b.data[i + 3]) + (a.data[i + 3] + b.data[i + 3] ? Math.abs(a.data[i] - b.data[i]) / 3 : 0); return sum / (a.data.length / 4); };
  const grab = async (target) => (await target.locator('.sc-program__frame .sc-stage, .sc-output__frame .sc-stage').first().screenshot()).toString('base64');
  /** Average colour of a small square (percent of frame) in a screenshot. */
  const colourAt = (image, x, y, size = 3) => page.evaluate(async ([data, px, py, s]) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const g = new OffscreenCanvas(960, 540).getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 960, 540);
    const d = g.getImageData(Math.round((px - s / 2) * 9.6), Math.round((py - s / 2) * 5.4), Math.round(s * 9.6), Math.round(s * 5.4)).data;
    const sum = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
    return sum.map((v) => Math.round(v / (d.length / 4)));
  }, [image, x, y, size]);
  const distance = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

  /** Records, every animation frame in a window, overlay opacities and the gaps between frames. */
  const startWatch = (target) => target.evaluate(() => {
    const record = { stop: false, samples: [], worstGapMs: 0, frames: 0 };
    window.__ovwatch = record;
    let last = performance.now();
    const tick = (now) => {
      if (record.stop) return;
      record.worstGapMs = Math.max(record.worstGapMs, now - last); last = now; record.frames += 1;
      record.samples.push({ at: now, o: Object.fromEntries([...document.querySelectorAll('.sc-program__frame [data-overlay], .sc-output__frame [data-overlay]')].map((e) => [e.dataset.overlay, Number(e.style.opacity)])) });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const stopWatch = (target) => target.evaluate(() => { window.__ovwatch.stop = true; const r = window.__ovwatch; return { worstGapMs: Math.round(r.worstGapMs), frames: r.frames, samples: r.samples }; });
  /** Rises of more than a small step, counted per overlay, grouping ones that begin together: the most in any second. */
  const risesPerSecond = (samples) => {
    // What is already on screen when watching starts is where it starts from, not a rise from dark.
    const state = new Map(Object.entries(samples[0]?.o ?? {}).map(([id, value]) => [id, { trough: value, peak: value, rising: false }])); const starts = [];
    for (const sample of samples) for (const [id, value] of Object.entries(sample.o)) {
      const s = state.get(id) ?? { trough: 0, peak: 0, rising: false };
      if (s.rising) { if (value < s.peak - 0.04) { s.rising = false; s.trough = value; } else s.peak = Math.max(s.peak, value); }
      else { s.trough = Math.min(s.trough, value); if (value > s.trough + 0.045) { s.rising = true; s.peak = value; starts.push(sample.at); } }
      state.set(id, s);
    }
    const grouped = starts.sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > 80);
    let most = 0; let from = null;
    for (const v of grouped) { const n = grouped.filter((u) => u >= v && u < v + 1000).length; if (n > most) { most = n; from = v; } }
    // Over the limit: keep what the window really showed around that second, so it can be examined.
    if (most > 3) m.flashTrace = { starts: grouped.filter((u) => u >= from && u < from + 1000).map((u) => Math.round(u - from)), samples: samples.filter((x) => x.at >= from - 400 && x.at < from + 1100).map((x) => [Math.round(x.at - from), Object.values(x.o).map((v) => Math.round(v * 1000) / 1000)]) };
    return { most, total: grouped.length };
  };

  const openProjector = async () => {
    for (const other of t.context().pages()) if (other !== page) await other.close().catch(() => undefined);
    await sleep(300);
    const popup = t.context().waitForEvent('page', { timeout: 20_000 });
    await clearNotice();
    await page.getByTestId('open-projector').click();
    projector = await popup;
    watch(projector, 'projector-overlays');
    await projector.setViewportSize({ width: 1920, height: 1080 });
    await until(async () => (await projector.getByTestId('sc-output').getAttribute('data-linked')) === 'yes', 30_000, 300);
    return projector;
  };
  const ensureMedia = async () => {
    await page.goto(`${BASE}/signal-control/library`);
    await until(async () => (await page.getByTestId('library-status-001').count()) === 1, 30_000);
    await sleep(1200);
    for (const [id, source] of [['001', MASTER], ['002', join(FIXTURES, 'test-clip-a.mp4')]]) {
      if (/Video ready/.test(await page.getByTestId(`library-status-${id}`).innerText())) continue;
      await openRow(page, id);
      await page.getByTestId(`import-${id}`).setInputFiles(source);
      await until(async () => /Video ready/.test(await page.getByTestId(`library-status-${id}`).innerText()), 90_000, 500);
    }
  };
  const live = async (id) => { await nav(page, 'Performance'); await clearNotice(); await page.getByTestId(`card-${id}`).click(); await until(async () => (await page.getByTestId(`card-${id}`).getAttribute('data-state')) === 'program', 20_000); await sleep(4800); };
  /** Layers shown, and the overlays' host layer fully opaque, so measured opacity and colour are the overlay's own. */
  const showLayers = async () => { await nav(page, 'Performance'); for (const name of ['L3 Reactive visible', 'L4 Effects visible']) { const eye = page.getByRole('button', { name }); if ((await eye.getAttribute('aria-pressed')) === 'false') await eye.click(); } await page.getByLabel('L4 opacity').fill('1'); };
  const audio = async (on) => {
    if (!page.url().endsWith('/signal-control/engine')) await nav(page, 'Engine');
    await page.getByTestId('engine-tab-audio').click();
    const stop = page.getByTestId('audio-stop');
    if (!on) { if (await stop.count()) await stop.click(); return; }
    if (await page.getByTestId('audio-start').count()) await page.getByTestId('audio-start').click();
    await until(async () => /LISTENING/.test(await page.getByTestId('audio-state').innerText()), 10_000);
  };
  const records = (store) => page.evaluate((name) => new Promise((resolve) => {
    const open = indexedDB.open(window.scName('signal-control-overlays'));
    open.onsuccess = () => { const get = open.result.transaction(name).objectStore(name).getAll(); get.onsuccess = () => { open.result.close(); resolve(get.result.map((r) => ({ ...r, blob: r.blob ? r.blob.size : undefined }))); }; };
  }), store);

  // ---------------------------------------------------------------- test files that are plain text or drawn in the page
  const prepare = async () => {
    const badge = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 400; const g = c.getContext('2d'); g.fillStyle = '#ffdd00'; g.beginPath(); g.arc(200, 200, 120, 0, 7); g.fill(); return c.toDataURL('image/png').split(',')[1]; });
    const bar = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 400; const g = c.getContext('2d'); g.fillStyle = '#00ff66'; g.fillRect(60, 60, 280, 280); return c.toDataURL('image/png').split(',')[1]; });
    writeFileSync(made('badge.png'), Buffer.from(badge, 'base64'));
    writeFileSync(made('block.png'), Buffer.from(bar, 'base64'));
    writeFileSync(made('logo.svg'), `<?xml version="1.0"?><svg ${NS} xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.0.dtd" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 200"><sodipodi:namedview pagecolor="#fff"/><defs><linearGradient id="g"><stop offset="0" stop-color="#00ffcc"/><stop offset="1" stop-color="#0066ff"/></linearGradient><path id="p" d="M40 40h120v120H40z"/></defs><style>.a{fill:url(#g)}</style><use xlink:href="#p" class="a"/></svg>`);
    const nest = (name, ref) => `<g id="${name}">${`<use href="#${ref}"/>`.repeat(40)}</g>`;
    const hostile = {
      'script.svg': `<svg ${NS} onload="window.__pwned=1"><script>window.__pwned=1</script></svg>`,
      'prefixed-script.svg': `<svg ${NS} xmlns:x="http://www.w3.org/2000/svg"><x:script>window.__pwned=1</x:script></svg>`,
      'prefixed-foreign.svg': `<svg ${NS} xmlns:x="http://www.w3.org/2000/svg"><x:foreignObject/></svg>`,
      'html-inside.svg': `<svg ${NS}><h:img xmlns:h="http://www.w3.org/1999/xhtml" src="x"/></svg>`,
      'css-escape.svg': `<svg ${NS}><style>rect{fill:u\\72l(https://example.com/a.png)}</style><rect width="9" height="9"/></svg>`,
      'outside-link.svg': `<svg ${NS}><image href="https://example.com/track.png" width="9" height="9"/></svg>`,
      'copy-bomb.svg': `<svg ${NS}><defs><g id="a"><rect width="1" height="1"/><rect width="1" height="1"/></g>${nest('b', 'a')}${nest('c', 'b')}${nest('d', 'c')}</defs><use href="#d"/></svg>`,
      'loop.svg': `<svg ${NS}><g id="a"><use href="#a"/></g></svg>`,
      'broken.svg': `<svg ${NS}><rect></svg>`,
      'disguised.png': '<html><script>window.__pwned=1</script></html>',
    };
    for (const [name, text] of Object.entries(hostile)) writeFileSync(made(name), text);
    return Object.keys(hostile);
  };

  // ================================================================ C.1 the library
  await section('ov-library', async () => {
    page = t.page();
    await ensureMedia();
    await live('001');
    await showLayers();
    const hostile = await prepare();
    await studio('assets');
    await importLibrary(made('badge.png'), made('logo.svg'), file('anim.apng'), file('anim.gif'), file('anim.webp'), file('alpha-disc.webm'), made('block.png'));
    await until(async () => (await assetCards().count()) === 7, 60_000, 300);
    const names = await assetNames();
    check('transparent PNG, SVG, animated PNG, GIF and WebP and transparent WebM can all be imported, with no code change', names.length === 7, names.join());
    const kinds = Object.fromEntries((await records('assets')).map((a) => [a.name, `${a.variations[0].kind}:${a.variations[0].frames}`]));
    check('animated pictures are recognised with their frame counts; stills and video as what they are', kinds.badge === 'image:1' && kinds.logo === 'image:1' && kinds.anim?.startsWith('animation:20') && kinds['alpha-disc'] === 'video:0' && Object.values(kinds).filter((v) => v === 'animation:20').length === 3, JSON.stringify(kinds));
    check('every asset gets a thumbnail', await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard__face img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length)) === 7, 20_000, 300));
    await shot(page, 'c-01-asset-library');

    const before = await assetCards().count();
    const refusals = [];
    for (const name of hostile) {
      await clearNotice();
      await importLibrary(made(name));
      refusals.push({ name, why: await until(async () => noticeText(page), 8000, 200) ?? '' });
    }
    check(`hostile files are all refused, each with a reason (${hostile.length}: scripts however spelled, web content, escaped and outside links, copy bomb, loop, broken, disguised)`, (await assetCards().count()) === before && refusals.every((r) => /refused|Use a PNG|cannot read/.test(r.why)) && (await page.evaluate(() => window.__pwned === undefined)), refusals.filter((r) => !/refused|Use a PNG|cannot read/.test(r.why)).map((r) => r.name).join());
    m.refusals = refusals;
    for (const [name, pattern] of [['too-wide.png', /limit is 4096/]]) {
      // A 660-frame GIF is no longer refused: heavy animations are converted once to a playable video (covered by e1-importretry / e1-animations).
      await clearNotice(); await importLibrary(file(name));
      check(`${name} is refused with its limit named`, await until(async () => pattern.test(await noticeText(page)), 20_000, 300), await noticeText(page));
    }
    check('…and nothing refused was kept on this machine', (await assetCards().count()) === before && (await records('blobs')).length === 7, `${(await records('blobs')).length} stored files`);

    // organize
    const c = await openAsset('badge');
    await c.getByLabel('badge asset name').fill('Sun badge');
    await c.getByLabel('badge asset name').press('Enter');
    check('assets can be renamed', await until(async () => (await assetNames()).includes('Sun badge'), 8000));
    const renamed = await openAsset('Sun badge');
    await renamed.getByLabel('Sun badge category').fill('Branding');
    await renamed.getByLabel('Sun badge category').press('Enter');
    await sleep(800);
    await pickOption('Overlay category', 'Branding');
    check('…and organized into categories, which filter the library', (await assetNames()).join() === 'Sun badge', (await assetNames()).join());
    await pickOption('Overlay category', '');
    await page.getByLabel('Search overlay artwork').fill('anim');
    check('…and found by search', (await assetCards().count()) === 3);
    await page.getByLabel('Search overlay artwork').fill('');
    const order = await assetNames();
    await (await openAsset('block')).getByRole('button', { name: 'block move earlier' }).click();
    check('…and reordered', await until(async () => (await assetNames()).indexOf('block') === order.indexOf('block') - 1, 8000), (await assetNames()).join());
    await (await openAsset('block')).getByRole('button', { name: 'Duplicate', exact: true }).click();
    check('assets can be duplicated without storing the artwork twice', await until(async () => (await assetNames()).includes('block copy'), 8000) && (await records('blobs')).length === 7);

    // variations, replace, remove
    const sun = await openAsset('Sun badge');
    await sun.getByRole('button', { name: 'Place Sun badge on the picture' }).click();
    await sleep(600);
    await openAsset('Sun badge');
    await sun.locator('input[type="file"][data-testid^="add-variation-"]').setInputFiles(made('block.png'));
    await idle();
    check('an asset can hold several variations', await until(async () => (await sun.locator('li.sc-ovvar').count()) === 2, 20_000, 300));
    await openProjector();
    await studio('assets'); await openAsset('Sun badge');
    await until(async () => (await drawn(projector)).some((o) => o.img === 400 && o.alpha > 0.8), 20_000, 300);
    await sleep(800);
    const steady = (await drawn(projector))[0].opacity;
    const yellow = await colourAt(await grab(projector), 50, 50);
    await startWatch(projector);
    await sun.getByRole('button', { name: 'Sun badge block use' }).click();
    const green = await until(async () => { const now = await colourAt(await grab(projector), 50, 50); return now[1] > 180 && now[0] < 100 ? now : null; }, 15_000, 250);
    const switching = await stopWatch(projector);
    const lowest = Math.min(...switching.samples.map((s) => Math.max(0, ...Object.values(s.o))));
    check('choosing another variation changes the picture on the projector, with the old one held until the new one is ready', Boolean(green) && yellow[0] > 180 && lowest >= steady - 0.005, JSON.stringify({ yellow, green, steady, lowestOpacityWhileSwitching: lowest }));
    await openAsset('Sun badge');
    const original = sun.locator('li.sc-ovvar').first();
    await original.getByRole('button', { name: /use$/ }).click();
    await sleep(1200);
    await openAsset('Sun badge');
    await original.locator('input[type="file"]').setInputFiles(made('block.png'));
    await idle();
    const replaced = await until(async () => { const now = await colourAt(await grab(projector), 50, 50); return now[1] > 180 && now[0] < 100 ? now : null; }, 15_000, 250);
    check('replacing a variation’s file updates every overlay that shows it, without re-placing anything', Boolean(replaced) && (await drawn(projector)).length === 1, JSON.stringify(replaced));
    await openAsset('Sun badge');
    await sun.locator('li.sc-ovvar').nth(1).getByRole('button', { name: /remove variation$/ }).click();
    check('a variation can be removed, after asking', await until(async () => (await sun.locator('li.sc-ovvar').count()) === 1, 10_000) && (await confirmsAsked(page)).some((x) => /Remove the variation/.test(x)));
    await openAsset('Sun badge');
    await sun.getByRole('button', { name: 'Delete Sun badge' }).click();
    check('deleting an asset removes it and every overlay that showed it, after saying so; the others stay', await until(async () => (await assetCards().count()) === 7 && (await drawn(projector)).length === 0, 15_000, 300) && (await confirmsAsked(page)).some((x) => /every overlay that shows it[\s\S]*original files are not touched/.test(x)));
  });

  // ================================================================ C.1 / C.2 transparency, animation, synchronization
  await section('ov-transparency', async () => {
    page = t.page();
    await live('001');
    await showLayers();
    await openProjector();
    await page.getByLabel('Playback position').fill('20');
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await sleep(1500);
    await studio('stack'); await removeAll();
    const plain = [await grab(page), await grab(projector)];
    const results = [];
    for (const [name, source] of [['anim', 'APNG'], ['anim 2', 'GIF'], ['anim 3', 'WebP']]) {
      await studio('assets');
      await card(name).getByRole('button', { name: `Place ${name} on the picture` }).click();
      await studio('stack');
      await openRowByName(name);
      await set(`${name} scale`, 40);
      await set(`${name} animation speed`, 0);
      await sleep(1500);
      const [p, o] = [await grab(page), await grab(projector)];
      // The disc starts left of centre; the corners of the artwork box are transparent.
      const clear = [await colourAt(p, 66, 35), await colourAt(o, 66, 35)];
      const preview = await pixels(page, '[data-kind="image"]');
      const wall = await pixels(projector, '[data-kind="image"]');
      results.push({ source, transparentPixelsUntouched: distance(clear[0], await colourAt(plain[0], 66, 35)) < 4 && distance(clear[1], await colourAt(plain[1], 66, 35)) < 4, lit: [preview?.lit, wall?.lit], same: preview && wall ? Math.round(difference(preview, wall) * 10) / 10 : null });
      if (name === 'anim') {
        await set(`${name} animation speed`, 1);
        const xs = [];
        for (let i = 0; i < 10; i += 1) { xs.push((await pixels(projector, '[data-kind="image"]'))?.cx); await sleep(190); }
        const [a] = await drawn(page); const [b] = await drawn(projector);
        check('an animated picture really animates on the projector, on the shared clock (not a clock of its own)', new Set(xs.map((x) => Math.round(x / 4))).size >= 4 && Math.abs(a.phase - b.phase) < 0.4, JSON.stringify({ centresSeen: xs.map(Math.round), phases: [a.phase, b.phase] }));
        const rate = async () => { const x = (await drawn(projector))[0].phase; await sleep(2000); return ((await drawn(projector))[0].phase - x) / 2; };
        await set(`${name} animation speed`, 2); await sleep(500); const fast = await rate();
        await set(`${name} animation speed`, 0.5); await sleep(500); const slow = await rate();
        check('animation speed is controllable on the projector', fast > 1.7 && fast < 2.3 && slow > 0.4 && slow < 0.6, JSON.stringify({ at2x: fast, atHalf: slow }));
      }
      await studio('stack'); await removeAll();
    }
    m.animated = results;
    check('APNG, GIF and WebP animations keep their transparency in both windows', results.every((r) => r.transparentPixelsUntouched && r.lit[0] > 0.02 && r.lit[1] > 0.02), JSON.stringify(results));
    check('held at one moment, preview and projector draw the same animation frame', results.every((r) => r.same !== null && r.same < 6), JSON.stringify(results.map((r) => r.same)));
    await studio('assets');
    await card('alpha-disc').getByRole('button', { name: 'Place alpha-disc on the picture' }).click();
    await studio('stack'); await openRowByName('alpha-disc'); await set('alpha-disc scale', 50);
    await set('alpha-disc animation speed', 2); await sleep(4000);
    const video = (await drawn(projector))[0].video;
    const corner = distance(await colourAt(await grab(projector), 28, 28), await colourAt(plain[1], 28, 28));
    check('transparent WebM plays on the projector at the chosen speed and keeps its transparency', video?.playing && video.w === 320 && video.rate > 1.7 && video.rate < 2.3 && corner < 4, JSON.stringify({ video, cornerChange: corner }));
    const drift = await (async () => { const out = []; for (let i = 0; i < 6; i += 1) { const [a, b] = await Promise.all([drawn(page), drawn(projector)]); const d = Math.abs(a[0].video.t - b[0].video.t); out.push(Math.min(d, 4 - d)); await sleep(700); } return out.sort((x, y) => x - y)[3]; })();
    m.overlayVideoDriftSec = drift;
    check('overlay video stays together in preview and projector', drift < 0.35, `median difference ${drift.toFixed(3)} s`);
    await removeAll();
    await page.getByRole('button', { name: 'Play', exact: true }).click().catch(() => undefined);
  });

  // ================================================================ C.2 independent controls
  await section('ov-controls', async () => {
    page = t.page();
    await live('001');
    await showLayers();
    await openProjector();
    await page.getByLabel('Playback position').fill('20');
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await sleep(1500);
    await studio('stack'); await removeAll();
    await studio('assets');
    await card('block').getByRole('button', { name: 'Place block on the picture' }).click();
    await studio('stack'); await openRowByName('block');
    await set('block opacity', 1);
    await sleep(1200);
    const green = await colourAt(await grab(projector), 50, 50);
    await page.getByLabel('block tint colour').fill('#ff0000');
    await set('block tint amount', 1);
    await sleep(900);
    const [tintedPreview, tintedWall] = [await colourAt(await grab(page), 50, 50), await colourAt(await grab(projector), 50, 50)];
    check('colour tint recolours the overlay in both windows', green[1] > 200 && tintedWall[0] > 200 && tintedWall[1] < 40 && tintedPreview[0] > 200 && tintedPreview[1] < 40, JSON.stringify({ green, tintedPreview, tintedWall }));
    await pickOption('block tint method', 'multiply');
    await sleep(800);
    const multiplied = await colourAt(await grab(projector), 50, 50);
    check('…and the multiply method filters through the colour instead', multiplied[0] < 40 && multiplied[1] < 40, JSON.stringify(multiplied));
    await set('block tint amount', 0);
    const blends = {};
    for (const blend of ['normal', 'add', 'screen', 'multiply', 'difference']) { await pickOption('block blend mode', blend); await sleep(700); blends[blend] = await colourAt(await grab(projector), 50, 50); }
    check('normal, additive, screen, multiply and difference blending each give their own picture on the projector', new Set(Object.values(blends).map((v) => v.map((x) => Math.round(x / 6)).join())).size >= 4 && blends.add[1] >= blends.normal[1] - 2, JSON.stringify(blends));
    await pickOption('block blend mode', 'normal');
    await set('block opacity limit', 0.3); await sleep(900);
    const limited = (await drawn(projector))[0].alpha;
    check('an opacity limit is never exceeded', limited > 0.25 && limited <= 0.301, String(limited));
    await set('block opacity limit', 1);
    await page.locator('.sc-ovcontrols input[aria-label="Overlay intensity"]').fill('0.5'); await sleep(900);
    check('the master overlay intensity scales every overlay', Math.abs((await drawn(projector))[0].alpha - 0.5) < 0.02, String((await drawn(projector))[0].alpha));
    await page.locator('.sc-ovcontrols input[aria-label="Overlay intensity"]').fill('1');
    // a second overlay above, to prove ordering
    await page.getByTestId('overlay-add-text').click();
    await openRowByName('Title'); await set('Title scale', 100); await sleep(900);
    const order = async () => (await drawn(projector)).map((o) => o.kind).join();
    const first = await order();
    await page.getByRole('button', { name: 'Title move down in the stack' }).click(); await sleep(700);
    check('layer ordering changes what is drawn on top, in both windows', first === 'image,text' && (await order()) === 'text,image' && (await drawn(page)).map((o) => o.kind).join() === 'text,image', `${first} -> ${await order()}`);
    await page.getByRole('button', { name: 'Title duplicate' }).click(); await sleep(700);
    check('an overlay can be duplicated', (await stackRows().count()) === 3);
    await page.getByRole('button', { name: 'Title copy remove' }).click();
    await page.getByRole('button', { name: 'Title visible', exact: true }).click(); await sleep(900);
    check('each overlay can be bypassed on its own', (await drawn(projector)).map((o) => o.kind).join() === 'image');
    await page.getByRole('button', { name: 'Title visible', exact: true }).click(); await sleep(900);
    // global bypass: immediate, by button and key
    await page.locator('body').press('Tab').catch(() => undefined);
    await startWatch(projector);
    const pressed = await projector.evaluate(() => performance.now());
    await nav(page, 'Performance');
    await page.keyboard.press('o');
    await sleep(500);
    const bypass = await stopWatch(projector);
    const gone = bypass.samples.find((s) => s.at > pressed && Object.values(s.o).every((v) => v === 0));
    check('O bypasses every overlay on the projector at once', Boolean(gone) && (await drawn(projector)).every((o) => o.opacity === 0) && (await page.getByTestId('overlay-quick-bypass').getAttribute('aria-pressed')) === 'true');
    await page.keyboard.press('o'); await sleep(900);
    check('…and O restores them', (await drawn(projector)).every((o) => o.opacity > 0.5));
    await page.getByTestId('overlay-quick').click();
    check('the Performance view has quick overlay controls without opening the Engine', (await page.getByTestId('overlay-quick-panel').innerText()).includes('Overlay intensity') && (await page.getByRole('button', { name: 'Quick toggle overlay block' }).count()) === 1);
    await page.getByRole('button', { name: 'Quick toggle overlay block' }).click(); await sleep(900);
    check('…including switching one overlay off during the show', (await drawn(projector)).map((o) => o.kind).join() === 'text');
    await page.getByRole('button', { name: 'Quick toggle overlay block' }).click();
    await shot(page, 'c-02-performance-quick-overlays');
    await page.keyboard.press('Escape');
    await page.getByTestId('blackout').click(); await sleep(600);
    const black = await colourAt(await grab(projector), 50, 50, 50);
    check('emergency blackout covers every overlay', Math.max(...black) <= 1, JSON.stringify(black));
    await page.getByTestId('blackout').click();
    await removeAll();
    await page.getByRole('button', { name: 'Play', exact: true }).click().catch(() => undefined);
  });

  // ================================================================ C.3 generators
  await section('ov-generators', async () => {
    page = t.page();
    await live('001');
    await showLayers();
    await openProjector();
    await audio(false);
    await studio('generators');
    check('all ten generators are offered, each with a picture of itself', (await page.locator('[data-testid="overlay-generators"] li').count()) === 10 && await page.locator('[data-testid="overlay-generators"] canvas').evaluateAll((els) => els.every((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 12) return true; return false; })));
    await shot(page, 'c-03-generators');
    await removeAll();
    await limit('Overlay generator limit', '12');
    const results = {};
    for (const id of GENERATORS) {
      await studio('generators');
      await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click();
      await sleep(1100);
      const selector = `[data-generator="${id}"]`;
      const one = await pixels(projector, selector);
      await sleep(900);
      const two = await pixels(projector, selector);
      const preview = await pixels(page, selector);
      results[id] = { litBefore: Math.round((two?.lit ?? 0) * 1000) / 1000, moved: one && two ? Math.round(difference(one, two) * 10) / 10 : null, previewLit: Math.round((preview?.lit ?? 0) * 1000) / 1000 };
      await studio('stack'); await removeAll();
    }
    const silent = GENERATORS.filter((id) => !AUDIO_GENERATORS.includes(id));
    check('the seven generators that need no sound draw and keep evolving on the projector and in the preview', silent.every((id) => results[id].litBefore > 0.001 && results[id].previewLit > 0.001 && results[id].moved > 0.05), JSON.stringify(Object.fromEntries(silent.map((id) => [id, results[id]]))));
    check('with no audio input the three audio generators draw nothing: no imitation of sound', AUDIO_GENERATORS.every((id) => results[id].litBefore === 0), JSON.stringify(AUDIO_GENERATORS.map((id) => results[id])));
    await studio('generators');
    await page.getByTestId('generator-spectrum').getByRole('button', { name: /^Add / }).click();
    await studio('stack');
    check('…and the editor says why nothing shows', /draws nothing without an audio input/.test(await page.getByTestId('overlay-panel').innerText()));
    await removeAll();
    await audio(true);
    const sounding = {};
    for (const id of AUDIO_GENERATORS) {
      await studio('generators');
      await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click();
      const seen = [];
      for (let i = 0; i < 6; i += 1) { await sleep(500); seen.push(await pixels(projector, `[data-generator="${id}"]`)); }
      const lit = Math.max(...seen.map((x) => x?.lit ?? 0));
      sounding[id] = { lit: Math.round(lit * 1000) / 1000, changed: Math.round(Math.max(...seen.slice(1).map((x, i) => (x && seen[i] ? difference(x, seen[i]) : 0))) * 10) / 10 };
      await studio('stack'); await removeAll();
    }
    check('with audio they draw the live sound on the projector', AUDIO_GENERATORS.every((id) => sounding[id].lit > 0.001 && sounding[id].changed > 0.05), JSON.stringify(sounding));
    m.generators = { ...results, ...Object.fromEntries(AUDIO_GENERATORS.map((id) => [`${id} with audio`, sounding[id]])) };

    // synchronization, held still
    const sync = {};
    for (const id of ['particles', 'rings', 'trails', 'typography', 'grid', 'starfield', 'scan']) {
      await studio('generators');
      await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click();
      await studio('stack');
      const name = await stackRows().last().locator('.sc-fx__name span').innerText();
      await openRowByName(name);
      const energyLink = page.getByRole('button', { name: `${name} Energy link unlink` });
      if (await energyLink.count()) await energyLink.click();
      await sleep(900);
      const phases = (await Promise.all([drawn(page), drawn(projector)])).map((x) => x[0].phase);
      await set(`${name} animation speed`, 0); await sleep(1000);
      const [a, b] = [await pixels(page, `[data-generator="${id}"]`), await pixels(projector, `[data-generator="${id}"]`)];
      sync[id] = { phaseGapSec: Math.round(Math.abs(phases[0] - phases[1]) * 1000) / 1000, pictureDifference: a && b ? Math.round(difference(a, b) * 10) / 10 : null };
      await removeAll();
    }
    m.generatorSync = sync;
    check('preview and projector run each generator on one clock (phase within 0.15 s while moving)', Object.values(sync).every((v) => v.phaseGapSec < 0.15), JSON.stringify(sync));
    check('…and held at one moment they draw the same picture', Object.values(sync).every((v) => v.pictureDifference !== null && v.pictureDifference < 14), JSON.stringify(sync));

    // editing a generator reaches the projector
    await studio('generators');
    await page.getByTestId('generator-typography').getByRole('button', { name: /^Add / }).click();
    await studio('stack'); await openRowByName('Text and typography');
    const before = await pixels(projector, '[data-generator="typography"]');
    await page.getByLabel('Text and typography words', { exact: true }).fill('NEO TOKYO|SQUADRON');
    await sleep(1200);
    check('custom words and typography controls change the projector’s picture', difference(before, await pixels(projector, '[data-generator="typography"]')) > 1);
    await removeAll();

    // limits
    await limit('Overlay generator limit', '4');
    for (const id of ['particles', 'rings', 'grid', 'scan', 'trails', 'starfield']) { await studio('generators'); await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click(); }
    await studio('stack'); await sleep(1200);
    const held = await page.locator('[data-testid="overlay-panel"] li[data-kind="generator"]', { hasText: 'held back: generator limit' }).count();
    check('the generator limit holds back the extra ones, says which, and gives them no canvas', held === 2 && (await drawn(projector)).length === 4 && (await drawn(page)).length === 4, `${held} held, ${(await drawn(projector)).length} on the projector`);
    await limit('Overlay generator limit', '6'); await sleep(1500);
    check('…and raising it brings them in', (await drawn(projector)).length === 6);
    await sleep(3000);
    await shot(projector, 'c-04-projector-six-generators');
    await shot(page, 'c-05-six-generators-workstation');
    await removeAll();
    await audio(false);
  });

  // ================================================================ C.4 modulation and flash safety
  await section('ov-audio', async () => {
    page = t.page();
    await live('001');
    await showLayers();
    await openProjector();
    await audio(false);
    await studio('stack'); await removeAll();
    await page.getByTestId('overlay-add-atmosphere').click();
    await openRowByName('Atmosphere');
    await set('Atmosphere opacity', 0.1);
    await page.getByLabel('Atmosphere add a link').selectOption('opacity');
    await pickOption('Atmosphere Opacity link source', 'manual');
    await set('Atmosphere Opacity link lower limit', 0); await set('Atmosphere Opacity link upper limit', 1); await set('Atmosphere Opacity link smoothing', 0);
    const manual = page.locator('.sc-ovcontrols input[aria-label="Manual control fader"]');
    await manual.fill('0'); await sleep(900);
    const low = (await drawn(projector))[0].alpha;
    await manual.fill('1'); await sleep(1200);
    const high = (await drawn(projector))[0].alpha;
    check('the manual control fader drives a linked value on the projector, within the safe swing for a full-frame overlay', low < 0.02 && high > 0.18 && high <= 0.225, JSON.stringify({ low, high }));
    // adversarial: the fader slammed as fast as the page allows
    await startWatch(projector);
    for (let i = 0; i < 60; i += 1) { await manual.fill(i % 2 ? '1' : '0'); await sleep(70); }
    const hammered = await stopWatch(projector);
    const rises = risesPerSecond(hammered.samples);
    m.flashManual = rises;
    check('slamming the fader on and off cannot flash the projector more than 3 times a second', rises.most <= 3 && rises.total >= 4, JSON.stringify(rises));
    // toggling the overlay as fast as possible
    await manual.fill('1');
    await page.getByLabel('Atmosphere Opacity link unlink', { exact: true }).click();
    await set('Atmosphere opacity', 1); await sleep(800);
    const eye = page.getByRole('button', { name: 'Atmosphere visible', exact: true });
    await startWatch(projector);
    for (let i = 0; i < 40; i += 1) { await eye.click(); await sleep(90); }
    const toggled = await stopWatch(projector);
    const toggles = risesPerSecond(toggled.samples);
    m.flashToggle = toggles;
    check('switching a full-frame overlay on and off repeatedly stays within 3 flashes a second', toggles.most <= 3, JSON.stringify(toggles));
    if ((await eye.getAttribute('aria-pressed')) === 'false') await eye.click();

    // every source, on the real audio engine
    await removeAll();
    await page.locator('.sc-ovcontrols:not([data-testid="media-sync-global"])').first().waitFor();
    await studio('generators');
    await page.getByTestId('generator-rings').getByRole('button', { name: /^Add / }).click();
    await studio('stack'); await openRowByName('Geometric rings');
    await page.getByRole('button', { name: 'Geometric rings Energy link unlink' }).click();
    await set('Geometric rings energy', 0.3);
    await page.getByLabel('Geometric rings add a link').selectOption('energy');
    await set('Geometric rings Energy link smoothing', 0);
    await set('Geometric rings Energy link sensitivity', 2);
    await audio(true);
    await studio('stack'); await openRowByName('Geometric rings');
    const measured = {};
    for (const source of ['sub', 'bass', 'mid', 'high', 'level', 'beat', 'bpm']) {
      await pickOption('Geometric rings Energy link source', source);
      const seen = [];
      for (let i = 0; i < 24; i += 1) { await sleep(125); seen.push((await drawn(projector))[0].energy); }
      measured[source] = [Math.min(...seen), Math.max(...seen)].map((v) => Math.round(v * 100) / 100);
    }
    m.sources = measured;
    check('sub-bass, bass, midrange, treble, amplitude, beat detection and manual BPM each drive the projector from the live engine', Object.values(measured).every(([a, b]) => b > a + 0.03 || b > 0.35), JSON.stringify(measured));
    await set('Geometric rings Energy link upper limit', 0.5);
    await pickOption('Geometric rings Energy link source', 'level');
    const capped = []; for (let i = 0; i < 16; i += 1) { await sleep(120); capped.push((await drawn(projector))[0].energy); }
    check('a link’s limits bound what it may do', Math.max(...capped) <= 0.501, String(Math.max(...capped)));
    await set('Geometric rings audio sensitivity', 0); await sleep(1200);
    const deaf = []; for (let i = 0; i < 8; i += 1) { await sleep(150); deaf.push((await drawn(projector))[0].energy); }
    check('audio sensitivity 0 makes an overlay ignore the sound', new Set(deaf.map((v) => v.toFixed(2))).size === 1 && Math.abs(deaf[0] - 0.3) < 0.02, JSON.stringify(deaf));
    await set('Geometric rings audio sensitivity', 1);
    await pickOption('Geometric rings Energy link response curve', 'gate');
    const gated = []; for (let i = 0; i < 16; i += 1) { await sleep(110); gated.push((await drawn(projector))[0].energy); }
    // Limits 0.2 and 0.5 around a manual 0.3 at 65% reactive depth: the only two values a gate can give are 0.235 and 0.43.
    check('response curves apply (a gate only ever gives its two ends)', gated.every((v) => Math.abs(v - 0.235) < 0.012 || Math.abs(v - 0.43) < 0.012), JSON.stringify([...new Set(gated.map((v) => v.toFixed(3)))]));
    // brightness from real beats, flash safety on
    await removeAll();
    await page.getByTestId('overlay-add-atmosphere').click();
    await openRowByName('Atmosphere'); await set('Atmosphere opacity', 0.6);
    await page.getByLabel('Atmosphere add a link').selectOption('opacity');
    await pickOption('Atmosphere Opacity link source', 'level');
    await set('Atmosphere Opacity link lower limit', 0); await set('Atmosphere Opacity link upper limit', 1); await set('Atmosphere Opacity link smoothing', 0); await set('Atmosphere Opacity link sensitivity', 4);
    await sleep(800);
    await startWatch(projector); await sleep(8000);
    const real = await stopWatch(projector);
    const realRises = risesPerSecond(real.samples);
    m.flashAudio = { ...realRises, swing: [Math.min(...real.samples.map((s) => Object.values(s.o)[0] ?? 0)), Math.max(...real.samples.map((s) => Object.values(s.o)[0] ?? 0))] };
    check('driven by live audio with flash safety on, the projector stays within 3 flashes a second', realRises.most <= 3, JSON.stringify(m.flashAudio));
    await removeAll();
    await audio(false);
  });

  // ================================================================ C.5 configurations, quick keys, off-air editor, assignment
  await section('ov-looks', async () => {
    page = t.page();
    await live('001');
    await showLayers();
    await openProjector();
    await studio('stack'); await removeAll();
    await studio('assets');
    await card('block').getByRole('button', { name: 'Place block on the picture' }).click();
    await studio('stack'); await openRowByName('block'); await set('block scale', 25); await set('block horizontal position', 20); await set('block vertical position', 25);
    await studio('generators'); await page.getByTestId('generator-rings').getByRole('button', { name: /^Add / }).click();
    await studio('looks');
    await page.getByLabel('New configuration name').fill('Brand rings');
    await page.getByTestId('config-save').click();
    const row = (name) => page.locator(`.sc-ovconfig[data-name="${name}"]`);
    check('the overlays on the picture can be saved as a reusable configuration', await until(async () => (await row('Brand rings').count()) === 1, 10_000));
    await removeAll(); await sleep(700);
    await studio('looks');
    await pickOption('Brand rings quick key', '1');
    await sleep(500);
    await nav(page, 'Performance');
    await page.keyboard.press('1'); await sleep(1500);
    const quick = await drawn(projector);
    check('quick key 1 puts the configuration on the projector from Performance', quick.length === 2 && quick.every((o) => o.alpha > 0.5), JSON.stringify(quick.map((o) => [o.kind, o.alpha])));
    await studio('stack');
    check('…above the look, without changing what is saved', (await stackRows().count()) === 0 && /quick overlays: block, Geometric rings/.test(await page.getByTestId('overlay-quick-note').innerText()));
    await nav(page, 'Performance');
    await page.keyboard.press('1'); await sleep(1500);
    check('…and the same key takes it off', (await drawn(projector)).length === 0);
    await studio('looks');
    await row('Brand rings').getByRole('button', { name: 'Brand rings add to the look on air' }).click(); await sleep(900);
    check('a configuration can be added to the look on air', (await drawn(projector)).length === 2);
    await removeAll(); await sleep(800);

    // off-air editor
    await studio('looks');
    await page.getByTestId('config-new').click();
    const editor = page.getByTestId('overlay-editor');
    await editor.waitFor();
    await editor.getByLabel('Add a generator').selectOption('trails');
    await editor.getByLabel('Add a generator').selectOption('typography');
    await editor.getByLabel('Add artwork').selectOption({ label: 'logo' });
    await sleep(2500);
    const offAir = await editor.locator('[data-overlay]').evaluateAll((els) => els.map((e) => ({ kind: e.dataset.kind, opacity: Number(e.style.opacity), state: e.dataset.state })));
    check('the off-air editor combines generators and artwork with a live preview', offAir.length === 3 && offAir.every((o) => o.opacity > 0.4 && o.state === 'ready'), JSON.stringify(offAir));
    check('…while nothing changes on the projector', (await drawn(projector)).length === 0 && (await drawn(page)).length === 0);
    check('…and its test signal is labelled as one', /OFF AIR · TEST SIGNAL \(not your audio\)/.test(await editor.innerText()));
    await editor.getByLabel('Add a generator').selectOption('spectrum');
    await sleep(1500);
    const tested = await pixels(page, '[data-generator="spectrum"]');
    await editor.getByLabel('Preview with a test signal').uncheck(); await sleep(1200);
    const untested = await pixels(page, '[data-generator="spectrum"]');
    check('audio graphics can be tried with the test signal, which stops when switched off', tested?.lit > 0.01 && untested?.lit === 0, JSON.stringify([tested?.lit, untested?.lit]));
    await editor.getByLabel('Preview with a test signal').check();
    // emergency keys while the editor dialog is open
    await editor.locator('.sc-ovpreview').click();
    await page.keyboard.press('b'); await sleep(500);
    const dialogBlackout = await projector.getByTestId('program-stage').getAttribute('data-blackout');
    await page.keyboard.press('b'); await sleep(300);
    await page.keyboard.press('o'); await sleep(500);
    const dialogBypass = await page.getByTestId('overlay-quick-bypass').getAttribute('aria-pressed');
    await page.keyboard.press('o'); await sleep(300);
    await page.keyboard.press('x'); await sleep(500);
    const dialogFx = await page.getByTestId('fx-quick-bypass').getAttribute('aria-pressed');
    await page.keyboard.press('x'); await sleep(300);
    check('B, O and X all work while the off-air editor is open', dialogBlackout === 'on' && dialogBypass === 'true' && dialogFx === 'true', JSON.stringify({ dialogBlackout, dialogBypass, dialogFx }));
    await shot(page, 'c-06-off-air-editor');
    await editor.getByLabel('Configuration name').fill('Squadron titles');
    // the confirmation question while closing with unsaved work: hold it open and use the emergency keys
    await page.evaluate(() => sessionStorage.setItem('sc-hold-confirm', '1'));
    await editor.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByTestId('confirm-yes').waitFor();
    await startWatch(projector);
    await sleep(2500);
    const during = await stopWatch(projector);
    await page.keyboard.press('b'); await sleep(500);
    const confirmBlackout = await projector.getByTestId('program-stage').getAttribute('data-blackout');
    await page.keyboard.press('b');
    check('closing with unsaved work asks first; the projector keeps running and B still works while the question is open', during.worstGapMs < 150 && confirmBlackout === 'on', JSON.stringify({ worstGapMs: during.worstGapMs, confirmBlackout }));
    await page.getByTestId('confirm-no').click();
    // Escape asks the same question, and keeping the work leaves the editor on screen, not closed behind the question.
    for (let press = 0; press < 2; press += 1) {
      await editor.locator('.sc-ovpreview').click();
      await page.keyboard.press('Escape');
      const asked = await page.getByTestId('confirm-no').waitFor({ timeout: 5000 }).then(() => true, () => false);
      if (asked) await page.getByTestId('confirm-no').click();
      await sleep(500);
      check(`Escape with unsaved work asks too, and keeping it leaves the editor open (press ${press + 1})`, asked && await editor.isVisible() && await page.locator('dialog[open] [data-testid="overlay-editor"]').count() === 1, JSON.stringify({ asked, visible: await editor.isVisible() }));
    }
    await page.evaluate(() => sessionStorage.removeItem('sc-hold-confirm'));
    await editor.getByTestId('editor-save-new').click();
    await sleep(800);
    await editor.getByRole('button', { name: 'Close', exact: true }).last().click();
    check('the off-air combination is saved as its own configuration', await until(async () => (await row('Squadron titles').count()) === 1, 10_000));
    await shot(page, 'c-07-looks');

    // assignment and crossfade
    await pickOption('Brand rings preset to assign to', '001');
    await row('Brand rings').getByRole('button', { name: 'Brand rings assign' }).click();
    await pickOption('Squadron titles preset to assign to', '002');
    await row('Squadron titles').getByRole('button', { name: 'Squadron titles assign' }).click();
    await sleep(1200);
    check('configurations can be assigned to cinematic presets, and the assignments are listed', /from “Brand rings”/.test(await page.getByTestId('assignment-001').innerText()) && /from “Squadron titles”/.test(await page.getByTestId('assignment-002').innerText()));
    check('the live preset shows its assigned overlays at once', (await drawn(projector)).length === 2);
    await nav(page, 'Performance'); await sleep(2500);
    // cue the next preset: its artwork is read before Take, in the projector too
    await clearNotice();
    await page.getByTestId('card-002').click({ modifiers: ['Shift'] });
    const prepared = await until(async () => (await projector.getByTestId('sc-output').getAttribute('data-next-artwork')) === 'ready' && (await page.getByTestId('next-cue').getAttribute('data-state')) === 'ready', 30_000, 200);
    check('cueing a preset reads its overlay artwork ahead in the projector, alongside the video', Boolean(prepared), `${await projector.getByTestId('sc-output').getAttribute('data-next-artwork')} / ${await page.getByTestId('next-cue').getAttribute('data-state')}`);
    check('…without showing it early', (await drawn(projector)).length === 2);
    await startWatch(projector);
    const picture = projector.evaluate(() => new Promise((resolve) => {
      const g = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true });
      let darkest = 999; const start = performance.now();
      const tick = (now) => {
        g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(0, 0, 32, 18);
        for (const v of [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].sort((x, y) => Number(x.style.zIndex || 0) - Number(y.style.zIndex || 0))) { const a = Number(getComputedStyle(v).opacity); if (a > 0 && v.readyState >= 2) { g.globalAlpha = a; g.drawImage(v, 0, 0, 32, 18); } }
        const d = g.getImageData(0, 0, 32, 18).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
        darkest = Math.min(darkest, sum / (d.length / 4) / 3);
        if (now - start < 6000) requestAnimationFrame(tick); else resolve(Math.round(darkest * 10) / 10);
      };
      requestAnimationFrame(tick);
    }));
    await page.keyboard.press('n');
    const usedPrepared = await until(async () => (await projector.getByTestId('sc-output').getAttribute('data-last-switch'))?.startsWith('preloaded'), 8000, 150);
    await sleep(1500);
    const mid = await drawn(projector);
    const midPreview = await drawn(page);
    await shot(projector, 'c-08-crossfade-with-overlays');
    const darkest = await picture;
    await sleep(500);
    const through = await stopWatch(projector);
    const after = await drawn(projector);
    const fading = (list) => list.filter((o) => o.alpha > 0.03 && o.alpha < 0.97).length;
    check('during a cinematic crossfade the old overlays leave as the new ones arrive, in both windows', mid.length >= 4 && fading(mid) >= 3 && midPreview.length === mid.length, JSON.stringify({ mid: mid.map((o) => [o.kind, o.generator, o.alpha]) }));
    check('…ending with only the new preset’s overlays', after.length === 4 && after.every((o) => o.alpha > 0.4), JSON.stringify(after.map((o) => [o.kind, o.generator, o.alpha])));
    check('…with the prepared video used, no black frame and no stall on the projector', Boolean(usedPrepared) && darkest > 5 && through.worstGapMs < 150, JSON.stringify({ darkest, worstGapMs: through.worstGapMs }));
    m.crossfadeWithOverlays = { darkest, worstGapMs: through.worstGapMs };
    await live('001');
    await studio('looks');
    await page.getByTestId('assignment-001').getByRole('button', { name: 'Use global overlays' }).click();
    await sleep(900);
    check('a preset can be returned to the global overlays', (await page.getByTestId('assignment-001').count()) === 0 && (await drawn(projector)).length === 0);
  });

  // ================================================================ C.5 export and import
  await section('ov-bundle', async () => {
    page = t.page();
    await live('001');
    await studio('looks');
    const download = page.waitForEvent('download');
    await page.getByTestId('bundle-export').click();
    const bundle = made('everything.sc-overlays');
    await (await download).saveAs(bundle);
    const bytes = readFileSync(bundle);
    const headEnd = bytes.indexOf('\n', 24) + 1;
    const length = Number(bytes.subarray(24, headEnd).toString());
    const manifest = JSON.parse(bytes.subarray(headEnd, headEnd + length).toString());
    const text = JSON.stringify(manifest);
    check('everything exports to one bundle: configurations, artwork records, the files and preset assignments', manifest.configs.length === 2 && manifest.assets.length === 7 && manifest.assets.every((a) => a.variations.every((v) => v.embedded)) && Boolean(manifest.assignments['002']), `${manifest.configs.length} configs, ${manifest.assets.length} assets`);
    check('…with no full file path, signed address or token inside', !/\/Users\/|file:\/\/|token=|https?:\/\//.test(text) && !text.includes(WORK));
    const had = { assets: (await records('assets')).length, configs: (await records('configs')).length };
    await page.getByTestId('bundle-import').setInputFiles(bundle);
    await page.getByTestId('bundle-preview').waitFor();
    check('importing what is already here would add nothing, and says so before doing anything', /^0 asset\(s\) and 0 configuration\(s\) will be added/.test(await page.getByTestId('bundle-preview').innerText()), await page.getByTestId('bundle-preview').innerText());
    await page.locator('.sc-dialog').getByRole('button', { name: 'Cancel' }).click();
    // wipe: delete configurations, assets and assignments, then bring them back from the file
    await page.getByTestId('assignment-002').getByRole('button', { name: 'Use global overlays' }).click();
    for (const name of ['Brand rings', 'Squadron titles']) await page.locator(`.sc-ovconfig[data-name="${name}"]`).getByRole('button', { name: `${name} delete` }).click().then(() => sleep(500));
    await studio('assets');
    for (let n = await assetCards().count(); n > 0; n -= 1) { const name = (await assetNames())[0]; await (await openAsset(name)).getByRole('button', { name: `Delete ${name}` }).click(); await until(async () => (await assetCards().count()) === n - 1, 15_000); }
    check('deleting everything frees every stored file', (await records('assets')).length === 0 && (await records('blobs')).length === 0 && (await records('thumbs')).length === 0 && (await records('configs')).length === 0, JSON.stringify([(await records('blobs')).length, (await records('thumbs')).length]));
    await studio('looks');
    await page.getByTestId('bundle-import').setInputFiles(bundle);
    await page.getByTestId('bundle-preview').waitFor();
    await page.getByLabel(/Also give presets 002/).check();
    await shot(page, 'c-09-bundle-import');
    await page.getByTestId('bundle-apply').click();
    const restored = await until(async () => (await records('assets')).length === had.assets && (await records('configs')).length === had.configs, 90_000, 500);
    check('importing the bundle restores the artwork, configurations and (when chosen) the preset assignment', Boolean(restored) && await until(async () => (await page.getByTestId('assignment-002').count()) === 1, 10_000));
    await studio('assets');
    check('…with thumbnails made again', await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard__face img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length)) === had.assets, 30_000, 400));
    await openProjector();
    await live('002');
    check('…and the restored overlays draw on the projector', await until(async () => { const list = await drawn(projector); return list.length === 4 && list.every((o) => o.state === 'ready' && o.alpha > 0.4); }, 20_000, 400), JSON.stringify((await drawn(projector)).map((o) => [o.kind, o.state, o.alpha])));
    // a bundle that carries hostile artwork under an innocent description
    const evil = Buffer.from(`<svg ${NS}><script>window.__pwned=1</script></svg>`);
    const hostileManifest = { kind: 'signal-control.overlays', schema: 1, exportedAt: '', configs: [], assignments: {}, assets: [{ id: 'gfx-hostile-0001', name: 'Innocent', category: 'Other', activeId: 'av-hostile-0001', order: 99, addedAt: '', variations: [{ id: 'av-hostile-0001', label: 'Original', fileName: 'ok.png', mime: 'image/png', kind: 'image', bytes: evil.length, width: 1, height: 1, durationSec: 0, frames: 1, fingerprint: '', source: { kind: 'copy', blobId: 'blob-hostile-0001' }, addedAt: '', embedded: { offset: 0, length: evil.length } }] }] };
    const json = Buffer.from(JSON.stringify(hostileManifest));
    writeFileSync(made('hostile.sc-overlays'), Buffer.concat([Buffer.from(`SIGNAL-CONTROL-OVERLAYS\n${String(json.length).padStart(10, '0')}\n`), json, evil]));
    await studio('looks');
    await page.getByTestId('bundle-import').setInputFiles(made('hostile.sc-overlays'));
    await page.getByTestId('bundle-apply').click();
    check('artwork inside a bundle is checked like any file: a script labelled as a picture is refused', await until(async () => /Refused/.test(await noticeText(page)), 20_000, 300) && (await records('assets')).length === had.assets && (await page.evaluate(() => window.__pwned === undefined)), await noticeText(page));
    await clearNotice();
    writeFileSync(made('not-a-bundle.sc-overlays'), '{"kind":"signal-control.overlays"}');
    await page.getByTestId('bundle-import').setInputFiles(made('not-a-bundle.sc-overlays'));
    check('another kind of file is refused', await until(async () => /not a Signal Control overlay bundle/.test(await noticeText(page)), 10_000, 300));
  });

  // ================================================================ C.1 show folder: missing, changed, relinked
  await section('ov-folder', async () => {
    page = t.page();
    // A stand-in show folder in this origin's private storage, chosen through the app's own folder button.
    await page.goto(`${BASE}/signal-control/library`);
    await until(async () => (await page.getByTestId('library-status-001').count()) === 1, 30_000);
    const art = [...readFileSync(made('badge.png'))];
    const other = [...readFileSync(made('block.png'))];
    await page.evaluate(async ([bytes]) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry('sc-ov-folder', { recursive: true }).catch(() => undefined);
      const graphics = await (await root.getDirectoryHandle('sc-ov-folder', { create: true })).getDirectoryHandle('graphics', { create: true });
      const w = await (await graphics.getFileHandle('folder-badge.png', { create: true })).createWritable();
      await w.write(new Uint8Array(bytes)); await w.close();
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('sc-ov-folder');
    }, [art]);
    await page.getByTestId('folder-link').click();
    await sleep(2500);
    await live('001');
    await openProjector();
    await studio('assets');
    await page.getByTestId('overlay-from-folder').click();
    await page.locator('.sc-ovpick input').first().check();
    await page.getByTestId('folder-pick').click();
    await idle();
    const added = await until(async () => (await card('folder-badge').count()) === 1, 20_000);
    const record = (await records('assets')).find((a) => a.name === 'folder-badge');
    check('artwork can be added from the show folder and stays where it is: only its relative path is stored', Boolean(added) && record.variations[0].source.kind === 'folder' && record.variations[0].source.path === 'graphics/folder-badge.png', JSON.stringify(record?.variations[0].source));
    await card('folder-badge').getByRole('button', { name: 'Place folder-badge on the picture' }).click();
    check('…and shows on the projector', await until(async () => (await drawn(projector)).some((o) => o.img === 400 && o.alpha > 0.5), 20_000, 300));
    const move = (from, to) => page.evaluate(async ([a, b]) => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-ov-folder');
      const walk = async (path, create) => { const parts = path.split('/'); let d = folder; for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create }); return [d, parts.at(-1)]; };
      const [fromDir, fromName] = await walk(a, false);
      const bytes = await (await (await fromDir.getFileHandle(fromName)).getFile()).arrayBuffer();
      const [toDir, toName] = await walk(b, true);
      const w = await (await toDir.getFileHandle(toName, { create: true })).createWritable(); await w.write(bytes); await w.close();
      await fromDir.removeEntry(fromName);
    }, [from, to]);
    await move('graphics/folder-badge.png', 'moved/elsewhere/renamed.png');
    await page.getByTestId('overlay-check').click();
    await until(async () => /need attention/.test(await noticeText(page)), 15_000);
    await openAsset('folder-badge');
    check('a moved file is reported missing, by name, and nothing else is shown in its place', (await card('folder-badge').locator('li.sc-ovvar[data-state="missing"]').count()) === 1 && /is not in the linked show folder/.test(await card('folder-badge').innerText()));
    await clearNotice();
    await page.getByTestId('overlay-relink-all').click();
    check('“Relink missing from show folder” finds it by size and contents, wherever it went', await until(async () => /Relinked 1 of 1/.test(await noticeText(page)), 20_000, 300) && (await records('assets')).find((a) => a.name === 'folder-badge').variations[0].source.path === 'moved/elsewhere/renamed.png');
    check('…and it is back on the projector', await until(async () => (await drawn(projector)).some((o) => o.img === 400 && o.state === 'ready'), 20_000, 300));
    await page.evaluate(async ([bytes]) => {
      const d = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-ov-folder')).getDirectoryHandle('moved')).getDirectoryHandle('elsewhere');
      const w = await (await d.getFileHandle('renamed.png')).createWritable(); await w.write(new Uint8Array(bytes)); await w.close();
    }, [other]);
    await clearNotice();
    await page.getByTestId('overlay-check').click();
    await sleep(2500);
    await openAsset('folder-badge');
    check('a file whose contents changed is reported as changed rather than silently shown', (await card('folder-badge').locator('li.sc-ovvar[data-state="changed"]').count()) === 1);
    await projector.reload();
    await sleep(4000);
    check('…and a reloaded projector does not show the changed file', await until(async () => { const list = await drawn(projector); return list.length === 1 && list[0].img === 0 && list[0].state === 'changed'; }, 20_000, 400), JSON.stringify(await drawn(projector)));
    const row = card('folder-badge').locator('li.sc-ovvar').first();
    await row.locator('input[type="file"]').setInputFiles(made('badge.png'));
    await idle();
    check('choosing the file by hand relinks it, keeping the overlay where it was', await until(async () => (await drawn(projector)).some((o) => o.img === 400 && o.state === 'ready'), 20_000, 300));
    await removeAll();
    await studio('assets');
    await (await openAsset('folder-badge')).getByRole('button', { name: 'Delete folder-badge' }).click();
    await sleep(1000);
    await page.goto(`${BASE}/signal-control/library`);
    await until(async () => (await page.getByTestId('library-status-001').count()) === 1, 30_000);
    await page.getByRole('button', { name: /Unlink/ }).first().click().catch(() => undefined);
    await page.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('sc-ov-folder', { recursive: true }); });
  });

  // ================================================================ C.1 private cloud (DEV project only)
  await section('ov-cloud', async () => {
    page = t.page();
    const objectPath = `presets/990/sc5-ov-test-${ids.manifest.run}.png`;
    const put = await service.storage.from('signal-control-media').upload(objectPath, readFileSync(made('badge.png')), { contentType: 'image/png' });
    if (put.error) throw new Error(`test upload: ${put.error.message}`);
    ids.manifest.objectPaths.push(objectPath);
    writeFileSync(join(WORK, 'e2e-manifest.json'), JSON.stringify(ids.manifest, null, 2));
    await live('001');
    await openProjector();
    await studio('assets');
    await page.getByRole('button', { name: 'Add from private cloud…' }).click();
    await page.getByLabel('Cloud preset folder').fill('990');
    await page.locator('.sc-dialog').getByRole('button', { name: 'List' }).click();
    const listed = await until(async () => (await page.locator('.sc-ovpick li', { hasText: objectPath }).count()) === 1, 25_000, 300);
    check('artwork already in the private bucket can be listed by an authorized operator', Boolean(listed));
    await page.locator('.sc-ovpick li', { hasText: objectPath }).getByRole('button', { name: 'Add' }).click();
    await idle();
    const name = `sc5-ov-test-${ids.manifest.run}`.slice(0, 60);
    await until(async () => (await card(name).count()) === 1, 30_000);
    const record = (await records('assets')).find((a) => a.name === name);
    check('registering it stores only its bucket path: no signed address or token', record?.variations[0].source.kind === 'cloud' && record.variations[0].source.path === objectPath && !/token=|https?:\/\//.test(JSON.stringify(record)));
    await card(name).getByRole('button', { name: `Place ${name} on the picture` }).click();
    check('…and it draws on the projector', await until(async () => (await drawn(projector)).some((o) => o.img === 400 && o.alpha > 0.5), 30_000, 300));
    const gone = await service.storage.from('signal-control-media').remove([objectPath]);
    if (gone.error) throw new Error(gone.error.message);
    await studio('assets');
    await clearNotice();
    await page.getByTestId('overlay-check').click();
    await sleep(5000);
    await openAsset(name);
    check('a cloud object that has gone is reported, and the show carries on', (await card(name).locator('li.sc-ovvar[data-state="offline"], li.sc-ovvar[data-state="missing"]').count()) === 1);
    await removeAll();
    await studio('assets');
    await (await openAsset(name)).getByRole('button', { name: `Delete ${name}` }).click();
  });

  // ================================================================ C.6 recovery
  await section('ov-recovery', async () => {
    page = t.page();
    await live('001');
    await studio('stack'); await removeAll();
    await studio('assets');
    await card('block').getByRole('button', { name: 'Place block on the picture' }).click();
    await card('anim').getByRole('button', { name: 'Place anim on the picture' }).click();
    await studio('generators'); await page.getByTestId('generator-grid').getByRole('button', { name: /^Add / }).click();
    await studio('stack'); await openRowByName('block'); await set('block horizontal position', 20); await set('block scale', 20);
    await sleep(900);
    // the stored copy of one picture disappears (cleared storage, a damaged profile)
    const blobId = (await records('assets')).find((a) => a.name === 'block').variations[0].source.blobId;
    await page.evaluate((id) => new Promise((resolve) => { const open = indexedDB.open(window.scName('signal-control-overlays')); open.onsuccess = () => { const tx = open.result.transaction('blobs', 'readwrite'); tx.objectStore('blobs').delete(id); tx.oncomplete = () => { open.result.close(); resolve(); }; }; }), blobId);
    await page.reload();
    await until(async () => (await page.getByTestId('signal-control').count()) === 1, 30_000);
    // The workstation says what is wrong by itself, as soon as the overlay is on air: read it before anything dismisses it.
    const told = await until(async () => { const text = await noticeText(page); return /Overlay “block” is not showing/.test(text) ? text : null; }, 25_000, 250);
    await live('001');
    await openProjector();
    await sleep(4000);
    const list = await drawn(projector);
    const lost = list.find((o) => o.state === 'missing');
    check('with an overlay’s file gone, that one is blank and the video and other overlays carry on', list.length === 3 && Boolean(lost) && lost.img === 0 && list.filter((o) => o.state === 'ready').length === 2 && list.filter((o) => o.state === 'ready').every((o) => o.alpha > 0.4), JSON.stringify(list.map((o) => [o.kind, o.state, o.alpha])));
    check('…the operator is told which one and why, and that the rest carries on', /gone[\s\S]*video and other overlays continue/.test(told ?? ''), String(told));
    await studio('stack');
    check('…and the stack marks it', /gone/.test(await page.getByTestId('overlay-panel').innerText()));
    await studio('assets');
    await openAsset('block');
    await card('block').locator('li.sc-ovvar').first().locator('input[type="file"]').setInputFiles(made('block.png'));
    await idle();
    check('relinking restores it in both windows', await until(async () => [await drawn(page), await drawn(projector)].every((w) => w.length === 3 && w.every((o) => o.state === 'ready')), 20_000, 400));
    // an overlay that throws while drawing is switched off alone
    await projector.evaluate(() => { const original = CanvasRenderingContext2D.prototype.moveTo; CanvasRenderingContext2D.prototype.moveTo = function (...args) { if (this.canvas.closest?.('[data-generator="grid"]')) throw new Error('test fault'); return original.apply(this, args); }; });
    await sleep(2500);
    const faulted = await drawn(projector);
    check('an overlay whose drawing fails is switched off by itself in that window, and the operator is told', faulted.find((o) => o.generator === 'grid')?.opacity === 0 && faulted.filter((o) => o.generator !== 'grid').every((o) => o.opacity > 0.4) && await until(async () => /could not be drawn in the projector/.test(await noticeText(page)), 10_000, 300), await noticeText(page));
    await removeAll();
  });

  // ================================================================ C.6 graceful degradation under real slowness
  await section('ov-degrade', async () => {
    page = t.page();
    await live('001');
    await showLayers();
    await openProjector();
    await audio(false);
    await studio('stack'); await removeAll();
    await studio('assets');
    await card('block').getByRole('button', { name: 'Place block on the picture' }).click();
    // The budget first learns this window's own pace with no optional load.
    await sleep(8000);
    for (const id of ['particles', 'rings']) { await studio('generators'); await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click(); }
    await sleep(4000);
    const level = () => projector.getByTestId('fx-canvas').getAttribute('data-level').then(Number);
    const widths = () => projector.evaluate(() => [...document.querySelectorAll('.sc-output__frame [data-generator] canvas')].map((c) => c.width));
    const before = { level: await level(), widths: await widths() };
    // Make every generator redraw expensive in the projector window only: a stand-in for a Mac that cannot keep up.
    await projector.evaluate(() => {
      const original = CanvasRenderingContext2D.prototype.clearRect;
      window.__restoreClear = () => { CanvasRenderingContext2D.prototype.clearRect = original; };
      CanvasRenderingContext2D.prototype.clearRect = function (...args) { if (this.canvas.classList?.contains('sc-ov__canvas')) { const end = performance.now() + 22; while (performance.now() < end) { /* busy */ } } return original.apply(this, args); };
    });
    const seen = [];
    let paused = null;
    const end = Date.now() + 45_000;
    while (Date.now() < end && !paused) {
      const now = await level();
      if (!seen.length || seen.at(-1).level !== now) seen.push({ level: now, widths: await widths() });
      if (now === 4) { await sleep(700); paused = { list: await drawn(projector), video: await projector.evaluate(() => { const v = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].find((x) => x.style.zIndex === '2'); return v ? !v.paused : false; }) }; }
      await sleep(250);
    }
    m.degrade = { before, steps: seen };
    check('when generator drawing makes the projector miss its frame rate, the budget steps down and draws them smaller', seen.some((x) => x.level >= 2 && x.widths.length && Math.max(...x.widths) < Math.max(...before.widths)), JSON.stringify({ before, steps: seen }));
    check('…at the last step the generators pause, while pictures stay and the video keeps playing', Boolean(paused) && paused.video && paused.list.find((o) => o.kind === 'image')?.opacity > 0.5, JSON.stringify(paused && { video: paused.video, overlays: paused.list.map((o) => [o.kind, o.opacity]) }));
    await projector.evaluate(() => window.__restoreClear());
    const restored = await until(async () => (await level()) <= 1, 90_000, 1000);
    check('once the slowness ends, quality comes back by itself', Boolean(restored) && (await widths()).some((w) => w > 0), `level ${await level()}`);
    await removeAll();
  });

  // ================================================================ C.6 / C.8 editing never freezes the projector
  await section('ov-no-freeze', async () => {
    page = t.page();
    await live('001');
    await openProjector();
    await studio('stack'); await removeAll();
    await studio('generators'); await page.getByTestId('generator-particles').getByRole('button', { name: /^Add / }).click();
    await sleep(3000);
    const timings = {};
    const during = async (label, work) => {
      await startWatch(projector);
      const started = Date.now();
      await work();
      await sleep(800);
      const r = await stopWatch(projector);
      timings[label] = { worstProjectorGapMs: r.worstGapMs, frames: r.frames, tookMs: Date.now() - started };
    };
    await studio('assets');
    await during('quiet (nothing happening)', () => sleep(3000));
    await during('import a 4096×4096 PNG', () => importLibrary(file('huge.png')));
    await during('import a 240-frame 640×360 animation', () => importLibrary(file('long-animation.apng')));
    await during('import a 22 MB overlay video', () => importLibrary(file('big-overlay.webm')));
    await during('refuse a copy-bomb SVG', () => importLibrary(made('copy-bomb.svg')));
    await during('place the large picture, animation and video', async () => { for (const name of ['huge', 'long-animation', 'big-overlay']) { await card(name).getByRole('button', { name: `Place ${name} on the picture` }).click(); await sleep(900); } });
    await during('replace the file of an overlay on air', async () => { await (await openAsset('huge')).locator('li.sc-ovvar input[type="file"]').setInputFiles(made('badge.png')); await idle(); await sleep(1000); });
    await during('export a bundle with all files', async () => { await studio('looks'); const download = page.waitForEvent('download'); await page.getByTestId('bundle-export').click(); await (await download).saveAs(made('large.sc-overlays')); await studio('assets'); });
    await during('delete assets that are on air', async () => { for (const name of ['huge', 'long-animation', 'big-overlay']) { await (await openAsset(name)).getByRole('button', { name: `Delete ${name}` }).click(); await sleep(1000); } });
    m.freeze = timings;
    const worst = Math.max(...Object.values(timings).map((v) => v.worstProjectorGapMs));
    check('importing, placing, replacing, exporting and removing never froze the projector (no gap of a quarter second or more)', worst < 250, JSON.stringify(Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, v.worstProjectorGapMs]))));
    await removeAll();
  });

  // ================================================================ C.8 offline and persistence
  await section('ov-offline', async () => {
    page = t.page();
    await live('001');
    await openProjector();
    await studio('stack'); await removeAll();
    await t.context().setOffline(true);
    try {
      await studio('assets');
      await card('anim').getByRole('button', { name: 'Place anim on the picture' }).click();
      await importLibrary(made('badge.png'));
      await card('badge').getByRole('button', { name: 'Place badge on the picture' }).click();
      await studio('generators'); await page.getByTestId('generator-trails').getByRole('button', { name: /^Add / }).click();
      check('offline: artwork can be imported and placed, and generators added', await until(async () => { const l = await drawn(projector); return l.length === 3 && l.every((o) => o.state === 'ready' && o.alpha > 0.4); }, 20_000, 400));
      await live('002');
      check('offline: switching presets brings their assigned overlays', await until(async () => { const l = await drawn(projector); return l.length === 4 && l.every((o) => o.state === 'ready' && o.alpha > 0.4); }, 20_000, 400), JSON.stringify((await drawn(projector)).map((o) => [o.kind, o.state, o.alpha])));
      await studio('looks');
      const download = page.waitForEvent('download');
      await page.getByTestId('bundle-export').click();
      await (await download).saveAs(made('offline.sc-overlays'));
      check('offline: a bundle can still be exported', readFileSync(made('offline.sc-overlays')).length > 1000);
    } finally {
      await t.context().setOffline(false);
    }
    await live('001');
    await removeAll();
  });

  await section('ov-persistence', async () => {
    page = t.page();
    await studio('stack'); await removeAll();
    await studio('assets');
    await card('anim').getByRole('button', { name: 'Place anim on the picture' }).click();
    await studio('stack'); await openRowByName('anim'); await set('anim rotation', 33); await set('anim animation speed', 1.5);
    await page.locator('.sc-ovcontrols input[aria-label="Overlay intensity"]').fill('0.9');
    await studio('looks');
    await pickOption('Brand rings quick key', '3');
    await sleep(500);
    await nav(page, 'Performance');
    await page.keyboard.press('3');
    await page.keyboard.press('o');
    await sleep(1500);
    const kept = { assets: (await records('assets')).map((a) => a.name).sort().join(), configs: (await records('configs')).map((c) => `${c.name}:${c.quickSlot}`).sort().join() };
    page = await t.restart();
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await page.getByTestId('signal-control').count()) === 1, 30_000);
    await sleep(3000);
    const after = { assets: (await records('assets')).map((a) => a.name).sort().join(), configs: (await records('configs')).map((c) => `${c.name}:${c.quickSlot}`).sort().join() };
    check('after quitting and restarting Chrome: the library, configurations and quick keys are all there', JSON.stringify(kept) === JSON.stringify(after) && after.configs.includes('Brand rings:3'), JSON.stringify(after));
    await studio('stack'); await openRowByName('anim');
    check('…the overlay on air keeps its settings, and the master intensity is remembered', (await page.getByLabel('anim rotation', { exact: true }).inputValue()) === '33' && (await page.getByLabel('anim animation speed', { exact: true }).inputValue()) === '1.5' && (await page.locator('.sc-ovcontrols input[aria-label="Overlay intensity"]').inputValue()) === '0.9');
    check('…overlay bypass and quick overlays are live controls and start off', (await page.getByTestId('overlay-bypass').getAttribute('aria-pressed')) === 'false' && (await page.getByTestId('overlay-clear-quick').count()) === 0);
    await studio('assets');
    check('…thumbnails and preset assignments survive too', await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard__face img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length)) === (await assetCards().count()), 20_000, 400));
    await studio('looks');
    check('…including the assignment to the second preset', (await page.getByTestId('assignment-002').count()) === 1);
    await openProjector();
    await studio('stack');
    check('a projector opened after the restart draws the look from this machine', await until(async () => (await drawn(projector)).some((o) => o.state === 'ready' && o.canvas && o.alpha > 0.4), 20_000, 400));
    await page.locator('.sc-ovcontrols input[aria-label="Overlay intensity"]').fill('1');
    await removeAll();
    await projector.close();
  });
}
