// Edge blending and border styling in the real app, in real Chrome, in both windows: every media type, the fifteen styles (distinct,
// genuinely moving, nothing drawn outside the line), silhouette outlines on a transparent subject, the feather leaving the centre
// of the picture untouched, edge-only blur, and six bordered animations at 1080p with the cost measured.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-edgeborder.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { makeGif, movingSquare } from './gif-make.mjs';

const { work } = env();
const fixtures = process.env.SC_OVERLAY_FIXTURES;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 18 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 1_080_000);
watchdog.unref?.();
const STYLES = ['solid', 'double', 'dashed', 'dotted', 'neon', 'chrome', 'gradient', 'cyberpunk', 'glitch', 'electric', 'liquid', 'holographic', 'gothic', 'hud', 'feathered'];
const MOVING = STYLES.filter((s) => !['solid', 'double', 'feathered'].includes(s));
const residentMB = () => { try { let kb = 0; for (const line of execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 20_000_000 }).split('\n')) if (line.includes('d0-profile-e1-edgeborder')) kb += Number(line.trim().split(/\s+/)[0]) || 0; return Math.round(kb / 1024); } catch { return 0; } };

const checker = Buffer.from(makeGif({ width: 160, height: 120, frames: Array.from({ length: 4 }, (_, n) => ({ delayCs: 20, pixel: (x, y) => (((x >> 2) + (y >> 2) + n) % 2 ? 1 : 3) })) }));
const art = [
  { name: 'subject gif.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(160, 120, 12, { delaysCs: [8], transparent: true })) },
  { name: 'checker gif.gif', mimeType: 'image/gif', buffer: checker },
  { name: 'wavy webp.webp', mimeType: 'image/webp', buffer: readFileSync(join(fixtures, 'anim.webp')) },
  { name: 'alpha disc.webm', mimeType: 'video/webm', buffer: readFileSync(join(fixtures, 'alpha-disc.webm')) },
  { name: 'red clip.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(process.env.SC_ASSET_FIXTURES ?? '', 'red.mp4')) },
  { name: 'still card.png', mimeType: 'image/png', buffer: readFileSync(join(process.env.SC_ASSET_FIXTURES ?? '', 'thumb.png')) },
];

try {
  show = await openShow({ ids, name: 'e1-edgeborder', projectorWindow: true, artwork: art });
  const { page, projector } = show;
  // A border or edge that fails switches itself off with a console warning: collect them, they are failures here.
  const switchedOff = [];
  const watch = (win, label) => win.on('console', (m) => { if (/switched off in this window/.test(m.text())) switchedOff.push(`${label}: ${m.text().slice(0, 200)}`); });
  watch(page, 'workstation'); watch(projector, 'projector');
  await show.take('002'); await sleep(2500);

  // ---------------------------------------------------------------- helpers
  const row = (name) => page.locator('[data-testid^="overlay-ov-"]', { hasText: name }).first();
  const idOf = async (name) => { await show.studio('stack'); return (await row(name).getAttribute('data-testid')).replace('overlay-', ''); };
  const open = async (name) => { await show.studio('stack'); const r = row(name); if ((await r.locator('.sc-fx__name').getAttribute('aria-expanded')) !== 'true') await r.locator('.sc-fx__name').click(); return r; };
  const section = async (name, which) => { const r = await open(name); const d = r.locator(`[data-testid="${which}-section"]`); if (!(await d.evaluate((el) => el.open))) await d.locator('summary').click(); return r; };
  const range = async (r, label, value) => r.getByLabel(label, { exact: true }).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const place = async (name) => { await show.place(name); return name; };
  const setBorder = async (name, o) => {
    const r = await section(name, 'border');
    const on = r.getByLabel(`${name} border`, { exact: true });
    if (o.on !== undefined && (await on.isChecked()) !== o.on) await on.setChecked(o.on);
    if (o.style) await r.getByLabel(`${name} border style`).selectOption(o.style);
    if (o.geometry) await r.getByLabel(`${name} border geometry`).selectOption(o.geometry);
    if (o.position) await r.getByLabel(`${name} border position`).selectOption(o.position);
    for (const [k, label] of [['thickness', 'border thickness'], ['glow', 'border glow'], ['glowRadius', 'border glow radius'], ['speed', 'border animation speed'], ['radius', 'border corner radius'], ['opacity', 'border opacity']]) if (o[k] !== undefined) await range(r, `${name} ${label}`, o[k]);
    await sleep(250);
    return r;
  };
  const setEdge = async (name, o) => {
    const r = await section(name, 'edge');
    const on = r.getByLabel(`${name} edge blending`, { exact: true });
    if (o.on !== undefined && (await on.isChecked()) !== o.on) await on.setChecked(o.on);
    if (o.shape) await r.getByLabel(`${name} edge shape`).selectOption(o.shape);
    if (o.curve) await r.getByLabel(`${name} feather curve`).selectOption(o.curve);
    for (const [k, label] of [['feather', 'feather width'], ['blur', 'edge blur'], ['opacity', 'edge opacity'], ['radius', 'edge corner radius']]) if (o[k] !== undefined) await range(r, `${name} ${label}`, o[k]);
    await sleep(250);
    return r;
  };
  /** The border canvas of one overlay in one window, summarised: how much it covers, its colour, and a 24×24 signature. */
  const read = (win, id) => win.evaluate((overlayId) => {
    const c = document.querySelector(`[data-overlay="${overlayId}"] canvas.sc-ov__border`);
    if (!c) return null;
    const n = 24; const g = document.createElement('canvas'); g.width = n; g.height = n;
    const x = g.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data; const sig = Array.from(d);
    let cov = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 16) cov += 1;
    const full = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    let corner = 0; for (const [px, py] of [[1, 1], [c.width - 2, 1], [1, c.height - 2], [c.width - 2, c.height - 2]]) corner += full[(py * c.width + px) * 4 + 3];
    let strong = 0; for (let i = 3; i < full.length; i += 4) if (full[i] > 200) strong += 1;
    // "coverage": how much of the canvas is line or glow, judged from the full-size picture as well as the 24×24 view, so a thin line in a small window is still seen.
    return { sig, coverage: Math.max(cov / (n * n), strong / (full.length / 4)), cornerAlpha: corner, strong: strong / (full.length / 4), w: c.width, h: c.height, blend: c.style.mixBlendMode };
  }, id);
  const distance = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
  const png = async (win, id, file) => { const data = await win.evaluate((overlayId) => document.querySelector(`[data-overlay="${overlayId}"] canvas.sc-ov__border`)?.toDataURL('image/png') ?? '', id); if (data) writeFileSync(join(work, file), Buffer.from(data.split(',')[1], 'base64')); };

  // ================================================== every media type
  const kinds = [['subject gif', 'a transparent GIF'], ['checker gif', 'an opaque GIF'], ['wavy webp', 'an animated WebP'], ['alpha disc', 'a transparent WebM'], ['red clip', 'a standard video'], ['still card', 'a static image']];
  for (const [name, what] of kinds) {
    await place(name);
    const id = await idOf(name);
    await setBorder(name, { on: true, style: 'solid', thickness: 8 });
    // A picture that is still loading has no box yet: wait for the line to be drawn in both windows.
    await until(async () => { const x = await read(page, id); const y = await read(projector, id); return x && y && x.coverage > 0.02 && y.coverage > 0.02; }, 8000, 200);
    const a = await read(page, id); const b = await read(projector, id);
    check(`${what}: a border is drawn in the workstation and on the projector`, a && b && a.coverage > 0.02 && b.coverage > 0.02, `${a?.coverage?.toFixed(3)} / ${b?.coverage?.toFixed(3)}`);
    check(`${what}: nothing is drawn but the line (no black or tinted background; the corners of the canvas stay clear)`, a && a.cornerAlpha === 0 && a.strong < 0.2, `corner alpha ${a?.cornerAlpha}, strong ${a?.strong?.toFixed(3)}`);
    await setEdge(name, { on: true, shape: 'rounded', feather: 30 });
    const filtered = await projector.evaluate((overlayId) => { const e = document.querySelector(`[data-overlay="${overlayId}"] .sc-ov__edge`); return e ? e.style.filter : null; }, id);
    const masked = await projector.evaluate((overlayId) => document.querySelector(`[data-overlay="${overlayId}"] .sc-ov__edge`)?.style.maskImage ?? '', id);
    check(`${what}: the edge feather is applied to the picture in the projector (a mask, or a filter where one is needed)`, /url\(/.test(masked) || /url\("?#eb/.test(filtered ?? ''), `mask ${masked ? 'yes' : 'no'}, filter ${filtered || 'none'}`);
    await setEdge(name, { on: false }); await setBorder(name, { on: false });
    const left = await projector.evaluate((overlayId) => ({ canvas: !!document.querySelector(`[data-overlay="${overlayId}"] canvas.sc-ov__border`), svg: !!document.querySelector(`[data-overlay="${overlayId}"] svg.sc-ov__edgesvg`), filter: document.querySelector(`[data-overlay="${overlayId}"] .sc-ov__edge`)?.style.filter ?? '' }), id);
    check(`${what}: switching both off leaves nothing behind`, !left.canvas && !left.svg && left.filter === '', JSON.stringify(left));
    await show.studio('stack'); await row(name).getByRole('button', { name: /remove$/ }).click(); await sleep(300);
  }

  // ================================================== the fifteen styles
  await place('alpha disc');
  const discId = await idOf('alpha disc');
  const bright = {};
  for (const style of STYLES) {
    // No glow, so the line itself is what is compared (neon and the feathered edge always carry their own); judged on the projector at 1080p.
    await setBorder('alpha disc', { on: true, style, thickness: 14, speed: 1, glow: 0, geometry: 'canvas' });
    await sleep(600);
    const first = await read(projector, discId); await sleep(700); const second = await read(projector, discId);
    const workstationLook = await read(page, discId);
    bright[style] = { first, second };
    check(`${style}: drawn in both windows, only the line and its glow`, first?.coverage > 0.003 && workstationLook?.coverage > 0.003 && first.cornerAlpha === 0, `coverage ${first?.coverage?.toFixed(3)}`);
    const moved = distance(first.sig, second.sig);
    if (MOVING.includes(style)) check(`${style}: genuinely moves (the picture changes between samples)`, moved > 0.15, `change ${moved.toFixed(2)}`);
    else check(`${style}: holds still`, moved < 0.35, `change ${moved.toFixed(2)}`);
    await png(projector, discId, `border-${style}.png`);
  }
  let closest = { d: 1e9, pair: '' };
  for (let i = 0; i < STYLES.length; i += 1) for (let j = i + 1; j < STYLES.length; j += 1) { const d = distance(bright[STYLES[i]].first.sig, bright[STYLES[j]].first.sig); if (d < closest.d) closest = { d, pair: `${STYLES[i]} / ${STYLES[j]}` }; }
  check('all fifteen styles look different from each other', closest.d > 0.6, `closest pair ${closest.pair}: ${closest.d.toFixed(2)}`);
  // speed 0 holds every animated style still
  let stillOk = true; const stillDetail = [];
  for (const style of MOVING) {
    await setBorder('alpha disc', { style, speed: 0 }); await sleep(900);
    // A redraw can follow the style change by a moment; once settled, a picture that is held must not change at all.
    await read(projector, discId); await sleep(600);
    const a = await read(projector, discId); await sleep(600); const b = await read(projector, discId);
    const d = distance(a.sig, b.sig); if (d > 0.35) { stillOk = false; stillDetail.push(`${style} ${d.toFixed(2)}`); }
  }
  check('animation speed 0 holds every moving style still', stillOk, stillDetail.join(', '));
  await setBorder('alpha disc', { style: 'neon', speed: 1 });

  // ================================================== positions, radius, blend, opacity
  await setBorder('alpha disc', { style: 'solid', glow: 0, thickness: 14 });
  const sigs = {};
  for (const position of ['inside', 'center', 'outside']) { await setBorder('alpha disc', { position }); await sleep(300); sigs[position] = await read(page, discId); }
  check('inside, centred and outside put the line in different places', distance(sigs.inside.sig, sigs.outside.sig) > 0.4 && distance(sigs.inside.sig, sigs.center.sig) > 0.1, `${distance(sigs.inside.sig, sigs.outside.sig).toFixed(2)}`);
  const r0 = await read(page, discId); await setBorder('alpha disc', { radius: 40 }); await sleep(300); const r1 = await read(page, discId);
  check('corner radius reshapes the line', distance(r0.sig, r1.sig) > 0.1);
  const blendRow = await open('alpha disc'); await blendRow.getByLabel('alpha disc border blend mode').selectOption('add'); await sleep(300);
  check('the border’s blend mode is applied', (await read(page, discId)).blend === 'plus-lighter');
  await blendRow.getByLabel('alpha disc border blend mode').selectOption('normal');

  // ================================================== the alpha silhouette outline (GPU filter)
  const baselineRect = await projector.evaluate((overlayId) => { const r = document.querySelector(`[data-overlay="${overlayId}"]`).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, discId);
  const shot = async (clip) => (await projector.screenshot({ clip: { x: Math.max(0, clip.x), y: Math.max(0, clip.y), width: Math.max(8, clip.w), height: Math.max(8, clip.h) } })).toString('base64');
  const analyse = (b64, target) => page.evaluate(async ([data, want]) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data; const [tr, tg, tb] = want; let near = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - tr) + Math.abs(d[i + 1] - tg) + Math.abs(d[i + 2] - tb) < 90) near += 1;
    return { w: c.width, h: c.height, near: near / (d.length / 4) };
  }, [b64, target]);
  await setBorder('alpha disc', { on: false }); await sleep(500);
  const grow = { x: baselineRect.x - 40, y: baselineRect.y - 40, w: baselineRect.w + 80, h: baselineRect.h + 80 };
  const noBorder = await analyse(await shot(grow), [0, 229, 255]);
  await setBorder('alpha disc', { on: true, geometry: 'silhouette', style: 'solid', thickness: 20, position: 'outside', glow: 0 }); await sleep(900);
  // The disc is a video and may not be showing a frame the instant the outline appears: look for a few seconds.
  let withSil = await analyse(await shot(grow), [0, 229, 255]);
  for (let tries = 0; tries < 6 && !(withSil.near > noBorder.near + 0.004); tries += 1) { await sleep(900); withSil = await analyse(await shot(grow), [0, 229, 255]); }
  check('a silhouette border draws an outline in the border colour around the visible subject on the projector', withSil.near > noBorder.near + 0.004, `${(noBorder.near * 100).toFixed(2)}% → ${(withSil.near * 100).toFixed(2)}% of the area is the border colour`);
  const filterKinds = {};
  for (const style of ['solid', 'double', 'dashed', 'neon', 'cyberpunk', 'glitch', 'electric', 'liquid', 'holographic', 'gothic', 'hud', 'feathered']) {
    await setBorder('alpha disc', { geometry: 'silhouette', style }); await sleep(350);
    filterKinds[style] = await projector.evaluate((overlayId) => ({ filter: document.querySelector(`[data-overlay="${overlayId}"] .sc-ov__edge`)?.style.filter ?? '', nodes: document.querySelectorAll(`[data-overlay="${overlayId}"] svg.sc-ov__edgesvg filter *`).length, errors: 0 }), discId);
  }
  check('every style builds a silhouette filter in the projector', Object.values(filterKinds).every((f) => /url\("?#eb/.test(f.filter) && f.nodes > 8), JSON.stringify(Object.fromEntries(Object.entries(filterKinds).map(([k, v]) => [k, v.nodes]))));
  check('silhouette outlines leave no canvas border behind', await projector.evaluate((overlayId) => !document.querySelector(`[data-overlay="${overlayId}"] canvas.sc-ov__border`), discId));
  await setBorder('alpha disc', { on: false });

  // ================================================== the feather leaves the centre alone
  await show.studio('stack'); await row('alpha disc').getByRole('button', { name: /remove$/ }).click(); await sleep(300);
  // A fine checker, held still and fully opaque: any change in the centre would show.
  await place('checker gif');
  const redId = await idOf('checker gif');
  let r = await open('checker gif');
  await range(r, 'checker gif animation speed', 0);
  await range(r, 'checker gif opacity', 1);
  await range(r, 'checker gif scale', 45); await sleep(900);
  const box = await projector.evaluate((overlayId) => { const e = document.querySelector(`[data-overlay="${overlayId}"]`).getBoundingClientRect(); return { x: e.x, y: e.y, w: e.width, h: e.height }; }, redId);
  const grab = async () => projector.screenshot({ clip: { x: box.x, y: box.y, width: box.w, height: box.h } });
  const compare = (a, b, inset) => page.evaluate(async ([x, y, edge]) => {
    const load = async (s) => { const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob()); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
    const A = await load(x); const B = await load(y); let inner = 0; let innerN = 0; let band = 0; let bandN = 0;
    for (let py = 0; py < A.height; py += 1) for (let px = 0; px < A.width; px += 1) {
      const i = (py * A.width + px) * 4; const d = (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2])) / 3;
      const dist = Math.min(px, py, A.width - 1 - px, A.height - 1 - py);
      if (dist > edge + 6) { inner += d; innerN += 1; } else if (dist < edge * 0.5) { band += d; bandN += 1; }
    }
    return { inner: inner / innerN, band: band / bandN, w: A.width, h: A.height };
  }, [a.toString('base64'), b.toString('base64'), inset]);
  const alpha = await projector.evaluate((overlayId) => Number(document.querySelector(`[data-overlay="${overlayId}"]`).dataset.alpha), redId);
  const before = await grab(); await sleep(500); const before2 = await grab(); await sleep(700); const before3 = await grab();
  // What the centre changes by with nothing touched at all (the cinematic behind, video noise): the floor every later reading is judged against.
  // (the cinematic behind the layer shows through a little and moves: the floor is the largest change seen between untouched shots)
  const f1 = await compare(before, before2, 50); const f2 = await compare(before, before3, 50);
  const floor = { inner: Math.max(f1.inner, f2.inner), band: Math.max(f1.band, f2.band) };
  console.log(`  (picture alpha ${alpha}; noise floor: centre ${floor.inner.toFixed(2)}, band ${floor.band.toFixed(2)})`);
  await setEdge('checker gif', { on: true, shape: 'rect', feather: 50, opacity: 0, curve: 'smooth' }); await sleep(700);
  const feathered = await grab();
  const diffFeather = await compare(before, feathered, 50);
  check('the feather changes the edge band and leaves the centre of the picture alone', diffFeather.band > floor.band + 15 && diffFeather.inner < floor.inner + 3, `centre changed by ${diffFeather.inner.toFixed(2)}, edge band by ${diffFeather.band.toFixed(2)} (of 255)`);
  await setEdge('checker gif', { on: true, feather: 0 }); await sleep(500);
  const noFeather = await compare(before, await grab(), 50);
  check('a feather of 0 leaves the picture exactly as it was', noFeather.band < floor.band + 3 && noFeather.inner < floor.inner + 3, `centre ${noFeather.inner.toFixed(2)}, band ${noFeather.band.toFixed(2)}`);

  // ---- edge-only blur: sharp centre, blurred band. The baseline has the same filter engaged with a negligible blur, so what
  // differs is the blur and nothing else (a filter resamples slightly differently from no filter at all).
  await setEdge('checker gif', { on: true, shape: 'rect', feather: 60, blur: 0.3, opacity: 1, curve: 'smooth' }); await sleep(900);
  const sharp = await grab();
  await setEdge('checker gif', { on: true, blur: 14 }); await sleep(900);
  const blurred = await grab();
  const diffBlur = await compare(sharp, blurred, 60);
  check('edge-only blur softens the band and does not blur the centre of the animation', diffBlur.band > floor.band + 6 && diffBlur.inner < floor.inner + 3, `centre ${diffBlur.inner.toFixed(2)}, band ${diffBlur.band.toFixed(2)}`);
  await setEdge('checker gif', { on: false });
  await show.studio('stack'); await row('checker gif').getByRole('button', { name: /remove$/ }).click(); await sleep(300);

  // ---- shapes: circle and oval clear the corners
  await place('subject gif');
  r = await open('subject gif'); await range(r, 'subject gif opacity', 1);
  for (const shape of ['circle', 'oval']) {
    await setEdge('subject gif', { on: true, shape, feather: 10, opacity: 0 }); await sleep(500);
    const mask = await projector.evaluate(async () => { const m = /url\("?(.*?)"?\)/.exec(document.querySelector('[data-overlay] .sc-ov__edge')?.style.maskImage ?? ''); const h = m?.[1]; if (!h) return null; const bmp = await createImageBitmap(await (await fetch(h)).blob()); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; const at = (x, y) => d[(y * c.width + x) * 4 + 3]; return { corner: at(1, 1), centre: at(c.width >> 1, c.height >> 1), side: at(c.width >> 1, 1) }; });
    check(`${shape}: the mask is clear in the corners and open in the middle`, mask && mask.corner < 10 && mask.centre === 255, JSON.stringify(mask));
  }
  await setEdge('subject gif', { on: true, shape: 'alpha', feather: 12, opacity: 0 }); await sleep(500);
  check('original alpha silhouette: the feather follows the picture’s own transparency (a filter, no stored mask image)', await projector.evaluate(() => !!document.querySelector('[data-overlay] svg.sc-ov__edgesvg feMorphology') && !document.querySelector('[data-overlay] feImage')));
  await setEdge('subject gif', { on: false });

  // ================================================== saved configurations and independence
  await setBorder('subject gif', { on: true, style: 'electric', thickness: 9 });
  r = await open('subject gif');
  await r.getByTestId('border-name').fill('Crackle');
  await r.getByTestId('border-save').click();
  check('a border configuration can be saved', await until(async () => /Saved “Crackle”/.test(await r.getByTestId('border-message').innerText().catch(() => '')), 5000, 120));
  const firstId = await idOf('subject gif');
  await place('subject gif'); // a second instance of the same animation
  await show.studio('stack');
  const rows = page.locator('[data-testid^="overlay-ov-"]', { hasText: 'subject gif' });
  check('two instances of the same animation, one stored copy', (await rows.count()) === 2);
  const ownIds = await rows.evaluateAll((els) => els.map((e) => e.dataset.testid.replace('overlay-', '')));
  const secondId = ownIds.find((x) => x !== firstId);
  const second = page.getByTestId(`overlay-${secondId}`);
  if ((await second.locator('.sc-fx__name').getAttribute('aria-expanded')) !== 'true') await second.locator('.sc-fx__name').click();
  const sec2 = second.locator('[data-testid="border-section"]'); if (!(await sec2.evaluate((el) => el.open))) await sec2.locator('summary').click();
  check('the second instance starts without a border (settings are per instance)', await second.getByLabel('subject gif border', { exact: true }).isChecked() === false);
  await second.getByTestId('border-saved').selectOption({ label: 'Crackle' });
  await second.getByTestId('border-apply').click(); await sleep(500);
  const applied = await read(projector, secondId);
  check('applying a saved configuration puts it on the other instance', applied && applied.coverage > 0.01);
  await second.getByTestId('border-name').fill('Crackle');
  await second.getByTestId('border-save').click(); await sleep(200);
  check('a name that is already taken is numbered, not replaced', (await second.getByTestId('border-saved').locator('option').allInnerTexts()).some((t) => /Crackle 2/.test(t)));
  await second.getByTestId('border-saved').selectOption({ label: 'Crackle 2' });
  await second.getByTestId('border-name').fill('Crackle renamed'); await second.getByRole('button', { name: 'Rename', exact: true }).click(); await sleep(200);
  check('a configuration can be renamed', (await second.getByTestId('border-saved').locator('option').allInnerTexts()).some((t) => /Crackle renamed/.test(t)));
  await second.getByTestId('border-saved').selectOption({ label: 'Crackle renamed' });
  await second.getByRole('button', { name: 'Duplicate', exact: true }).click(); await sleep(200);
  check('a configuration can be duplicated', (await second.getByTestId('border-saved').locator('option').allInnerTexts()).some((t) => /Crackle renamed copy/.test(t)));
  await second.getByTestId('border-reset').click(); await sleep(400);
  check('reset to defaults clears the border on that instance only', !(await read(projector, secondId)) && (await read(projector, firstId))?.coverage > 0.01);
  check('Preview off air is offered on the Overlays page', await second.getByTestId('border-preview').isEnabled());

  // ================================================== survives a restart; travels in a look
  check('the first instance still has its border before the restart', (await read(projector, firstId))?.coverage > 0.01);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Look name').fill('Bordered look'); await page.getByTestId('look-save').click();
  check('a complete look saves with the border inside it', await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Bordered look'), 8000, 150));
  await page.reload(); await sleep(4000);
  await show.studio('stack');
  const afterRows = page.locator('[data-testid^="overlay-ov-"]', { hasText: 'subject gif' });
  check('after a restart both instances are back', await until(async () => (await afterRows.count()) === 2, 20_000, 300));
  const survivors = [];
  for (let i = 0; i < 2; i += 1) survivors.push(await read(page, (await afterRows.nth(i).getAttribute('data-testid')).replace('overlay-', '')));
  check('after a restart the bordered instance still has its border and the other still has none', survivors.filter((s) => s && s.coverage > 0.01).length === 1, JSON.stringify(survivors.map((s) => s?.coverage)));
  await show.removeAll(); await sleep(300);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Take Bordered look live').click(); await sleep(1500);
  await show.studio('stack');
  const recalled = [];
  for (let i = 0; i < await page.locator('[data-testid^="overlay-ov-"]').count(); i += 1) recalled.push(await read(projector, (await page.locator('[data-testid^="overlay-ov-"]').nth(i).getAttribute('data-testid')).replace('overlay-', '')));
  check('recalling the look brings the border back on the projector', recalled.some((s) => s && s.coverage > 0.01), JSON.stringify(recalled.map((s) => s?.coverage)));

  // ================================================== six bordered animations at 1080p: cost
  await show.removeAll(); await sleep(400);
  await show.nav('Performance'); await sleep(500);
  const quality = () => projector.evaluate(() => { const v = [...document.querySelectorAll('video')].filter((x) => x.readyState >= 2 && x.videoWidth > 0).sort((a, b) => b.videoWidth - a.videoWidth)[0]; if (!v) return null; const q = v.getVideoPlaybackQuality(); return { total: q.totalVideoFrames, dropped: q.droppedVideoFrames, t: v.currentTime }; });
  const cdp = await projector.context().newCDPSession(projector);
  await cdp.send('Performance.enable');
  const busy = async (ms) => { const m0 = await cdp.send('Performance.getMetrics'); const g = (m, n) => m.metrics.find((x) => x.name === n)?.value ?? 0; const q0 = await quality(); const t0 = Date.now(); await sleep(ms); const m1 = await cdp.send('Performance.getMetrics'); const q1 = await quality(); const wall = (Date.now() - t0) / 1000; return { taskBusy: (g(m1, 'TaskDuration') - g(m0, 'TaskDuration')) / wall, scriptBusy: (g(m1, 'ScriptDuration') - g(m0, 'ScriptDuration')) / wall, frames: q1 && q0 ? q1.total - q0.total : null, dropped: q1 && q0 ? q1.dropped - q0.dropped : null, seconds: wall }; };
  const baseline = await busy(8000);
  const mem0 = residentMB();
  const plan = [['canvas', 'neon'], ['canvas', 'electric'], ['canvas', 'holographic'], ['silhouette', 'neon'], ['silhouette', 'glitch'], ['silhouette', 'liquid']];
  // (Animated GIFs: overlay videos are capped at two playing at once by design, so six videos could not all be shown.)
  for (let i = 0; i < plan.length; i += 1) await place('subject gif');
  await show.studio('stack');
  const names = page.locator('[data-testid^="overlay-ov-"]');
  const count = await names.count();
  for (let i = 0; i < count; i += 1) {
    const n = await names.nth(i).locator('.sc-fx__name span').first().innerText();
    const rowI = names.nth(i);
    if ((await rowI.locator('.sc-fx__name').getAttribute('aria-expanded')) !== 'true') await rowI.locator('.sc-fx__name').click();
    const d = rowI.locator('[data-testid="border-section"]'); if (!(await d.evaluate((el) => el.open))) await d.locator('summary').click();
    const [geometry, style] = plan[i];
    await rowI.getByLabel(`${n} border`, { exact: true }).setChecked(true);
    await rowI.getByLabel(`${n} border geometry`).selectOption(geometry); await rowI.getByLabel(`${n} border style`).selectOption(style);
    await range(rowI, `${n} border thickness`, 14); await range(rowI, `${n} border glow`, 0.7);
    await range(rowI, `${n} scale`, 38); await range(rowI, `${n} horizontal position`, 18 + (i % 3) * 32); await range(rowI, `${n} vertical position`, i < 3 ? 30 : 70);
    await rowI.locator('.sc-fx__name').click();
  }
  await show.nav('Performance'); await sleep(2500);
  const bordered = await busy(8000);
  const mem1 = residentMB();
  const drawn = await projector.evaluate(() => ({ canvases: document.querySelectorAll('canvas.sc-ov__border').length, filters: document.querySelectorAll('svg.sc-ov__edgesvg').length }));
  check('six bordered animations (three canvas, three silhouette) are drawn on the projector', drawn.canvases === 3 && drawn.filters === 3, JSON.stringify(drawn));
  const dropBase = baseline.frames ? baseline.dropped / baseline.frames : 0; const dropBorder = bordered.frames ? bordered.dropped / bordered.frames : 0;
  console.log(JSON.stringify({ baseline, bordered, mem0, mem1 }));
  check('the cinematic keeps playing: no more dropped frames than before', bordered.frames > 100 && dropBorder <= dropBase + 0.03, `dropped ${bordered.dropped}/${bordered.frames} (${(dropBorder * 100).toFixed(1)}%) against ${baseline.dropped}/${baseline.frames} (${(dropBase * 100).toFixed(1)}%)`);
  check('the projector stays responsive (main thread not saturated)', bordered.taskBusy < 0.85, `main thread busy ${(bordered.taskBusy * 100).toFixed(0)}% (was ${(baseline.taskBusy * 100).toFixed(0)}%)`);
  check('memory growth is modest', mem1 - mem0 < 600, `${mem0} → ${mem1} MB resident (sum of every browser process)`);
  check('no edge or border switched itself off in either window', switchedOff.length === 0, switchedOff.slice(0, 2).join(' | '));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-edgeborder.json'), JSON.stringify({ results, perf: { baseline, bordered, mem0, mem1 } }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nedge and border: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
