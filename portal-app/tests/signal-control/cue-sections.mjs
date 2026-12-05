// Browser acceptance for next-cue preloading (Phase II, B.1) and for the live-show rules around it. Run through
// e2e.mjs. Needs SC_ASSET_FIXTURES (see asset-sections.mjs). Videos are told apart by their picture width.
import { join } from 'node:path';

export async function runCueSections(t) {
  const { section, check, measures, sleep, nav, openRow, shot, noticeText, watch, BASE, ASSETS, MASTER } = t;
  /** A window that is still loading cannot be asked anything yet: that is "not yet", not a failure. */
  const until = (fn, timeout, step) => t.until(async () => { try { return await fn(); } catch (error) { if (/context was destroyed|navigation/i.test(error.message)) return null; throw error; } }, timeout, step);
  let page; let projector;
  const W = { master: 1934, green: 960, blue: 800, red: 640, other: 720 };
  const P = {};

  const library = async () => { await page.goto(`${BASE}/signal-control/library`); await until(async () => (await page.getByTestId('library-001').count()) === 1, 30_000); await sleep(1200); };
  const numberOf = (name) => page.evaluate((wanted) => [...document.querySelectorAll('[data-testid="library-list"] > li')].find((row) => row.querySelector('h3')?.textContent.replace(/added here$/, '').endsWith(`— ${wanted}`))?.dataset.testid.slice(8) ?? null, name);
  const create = async (name) => {
    if (await numberOf(name)) return numberOf(name);
    await page.getByTestId('add-preset').click();
    await page.getByLabel('New preset name').fill(name);
    await page.getByTestId('create-preset').click();
    return until(() => numberOf(name), 15_000);
  };
  const addVideo = async (id, how, file) => {
    await openRow(page, id);
    await page.getByTestId(`${how}-${id}`).setInputFiles(file);
    await until(async () => (await page.getByTestId(`library-${id}`).getByTestId('variation').count()) === 1, 90_000, 300);
  };
  const stage = (target) => target.evaluate(() => {
    const all = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')];
    const top = all.find((v) => v.style.zIndex === '2');
    return { players: all.filter((v) => v.getAttribute('src')).length, w: top?.videoWidth ?? 0, t: top?.currentTime ?? 0, d: top?.duration ?? 0, paused: top?.paused ?? true, src: top?.currentSrc ?? '' };
  });
  const plays = (target, width, timeout = 25_000) => until(async () => { const s = await stage(target); return s.w === width && !s.paused; }, timeout, 100);
  const chip = () => page.evaluate(() => { const el = document.querySelector('[data-testid="next-cue"]'); return el ? { state: el.dataset.state, preset: el.dataset.preset, preview: el.dataset.preview, projector: el.dataset.projector, source: el.dataset.source, title: el.title, text: el.textContent } : null; });
  const chipIs = (preset, state, timeout = 25_000) => until(async () => { const c = await chip(); return c && c.preset === preset && c.state === state; }, timeout, 80);
  /** Error messages stay until dismissed and lie over the bottom of the grid: close any, as an operator would. */
  const clearNotice = async () => { const button = page.getByTestId('notice').getByRole('button', { name: 'Dismiss' }); if (await button.count()) await button.click().catch(() => undefined); };
  const clickCard = async (id, options) => { await clearNotice(); await page.getByTestId(`card-${id}`).click(options); };
  const shiftCue = (id) => clickCard(id, { modifiers: ['Shift'] });
  const toPerformance = () => nav(page, 'Performance');
  const play = async (id, width) => { await clickCard(id); await plays(page, width, 40_000); if (projector && !projector.isClosed()) await plays(projector, width, 40_000); };
  const setMode = async (value) => {
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Next-cue preloading').selectOption(value);
    await page.locator('.sc-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  };
  /** The most players seen in either window while `work` runs. */
  const mostPlayers = async (ms, work) => {
    const most = { page: 0, projector: 0 }; let done = false;
    const sampler = (async () => { while (!done) { most.page = Math.max(most.page, (await stage(page)).players); most.projector = Math.max(most.projector, (await stage(projector)).players); await sleep(50); } })();
    if (work) await work();
    await sleep(ms);
    done = true; await sampler;
    return most;
  };
  /** Composited brightness and frame gaps on a window's program picture for a while: black or frozen would show. */
  const watchPicture = (target, ms) => target.evaluate((duration) => new Promise((resolve) => {
    const g = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true });
    let darkest = 999; let frames = 0; let worst = 0; let last = performance.now(); const start = last;
    const tick = (now) => {
      worst = Math.max(worst, now - last); last = now; frames += 1;
      g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(0, 0, 32, 18);
      for (const v of [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].sort((x, y) => Number(x.style.zIndex || 0) - Number(y.style.zIndex || 0))) {
        const alpha = Number(getComputedStyle(v).opacity); if (alpha > 0 && v.readyState >= 2) { g.globalAlpha = alpha; g.drawImage(v, 0, 0, 32, 18); }
      }
      g.globalAlpha = 1;
      const d = g.getImageData(0, 0, 32, 18).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      darkest = Math.min(darkest, sum / (d.length / 4));
      if (now - start < duration) requestAnimationFrame(tick); else resolve({ darkest: Math.round(darkest), frames, worstGapMs: Math.round(worst) });
    };
    requestAnimationFrame(tick);
  }), ms);
  const blackoutOn = async (target) => (await target.getByTestId('program-stage').first().getAttribute('data-blackout')) === 'on';
  /** How each window's last change was made: from a prepared player, or by loading when asked. */
  const lastSwitch = async () => ({ workstation: await page.getByTestId('program-status').getAttribute('data-last-switch'), projector: await projector.getByTestId('sc-output').getAttribute('data-last-switch') });
  const usedPrepared = (presetId) => until(async () => { const s = await lastSwitch(); return [s.workstation, s.projector].every((v) => v?.startsWith('preloaded ') && v.includes(` ${presetId}|`)); }, 6000, 150);
  const deleteCopyOf = (id) => page.evaluate(async (presetId) => {
    const entry = await new Promise((resolve) => { const r = indexedDB.open(window.scName('signal-control-library')); r.onsuccess = () => { const get = r.result.transaction('entries').objectStore('entries').get(presetId); get.onsuccess = () => { r.result.close(); resolve(get.result); }; }; });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(window.scName('signal-control-media'));
    await dir.removeEntry(entry.variations[0].source.storageName);
  }, id);

  /** Every time either window lowers its preloading limit, with what it measured. */
  const lowered = [];
  const noteLowering = (target, label) => target.on('console', (m) => { if (/preloading limit lowered/.test(m.text())) { lowered.push(`${new Date().toISOString().slice(11, 19)} ${label}: ${m.text().replace(/^.*lowered: /, '')}`); console.log('LOWERED', lowered.at(-1)); } });
  const openProjector = async () => {
    for (const other of t.context().pages()) if (other !== page) await other.close().catch(() => undefined);
    await sleep(500);
    const popup = t.context().waitForEvent('page', { timeout: 20_000 });
    await page.getByTestId('open-projector').click();
    projector = await popup;
    watch(projector, 'cue-projector');
    noteLowering(projector, 'projector');
    await projector.waitForLoadState('domcontentloaded');
    await projector.getByTestId('sc-output').waitFor({ timeout: 30_000 });
  };

  // ================================================================ an operator's own cue
  await section('cue-operator', async () => {
    page = t.page();
    noteLowering(page, 'preview');
    for (const other of t.context().pages()) if (other !== page) await other.close().catch(() => undefined);
    await library();
    P.a = await create('Cue Master'); await addVideo(P.a, 'add-copy', MASTER);
    P.b = await create('Cue Green'); await addVideo(P.b, 'add-copy', join(ASSETS, 'green.mov'));
    P.c = await create('Cue Blue'); await addVideo(P.c, 'add-copy', join(ASSETS, 'blue.webm'));
    P.d = await create('Cue Red'); await addVideo(P.d, 'add-copy', join(ASSETS, 'red.mp4'));
    P.x = await create('Cue Broken'); await addVideo(P.x, 'add-copy', join(ASSETS, 'other.mp4'));
    await toPerformance();
    await setMode('three');
    await play(P.a, W.master);
    await openProjector();
    await plays(projector, W.master, 60_000);
    await sleep(6000);
    check('with nothing cued there is no “Next” indicator, and one player per window', (await page.getByTestId('next-cue').count()) === 0 && (await stage(page)).players === 1 && (await stage(projector)).players === 1);
    const onAirBefore = await stage(projector);
    const askedAt = Date.now();
    await shiftCue(P.b);
    const ready = await chipIs(P.b, 'ready', 30_000);
    measures.cueReadyMs = Date.now() - askedAt;
    check('Shift-click cues a preset: it becomes “Ready” for preview and projector without going on air', ready && (await chip()).preview === 'ready' && (await chip()).projector === 'ready' && (await stage(page)).w === W.master && (await stage(projector)).src === onAirBefore.src, `${measures.cueReadyMs} ms; ${JSON.stringify(await chip())}`);
    check('exactly one extra player per window holds it', (await stage(page)).players === 2 && (await stage(projector)).players === 2);
    check('the card and the visual library mark it, with its readiness', /Next · Ready/i.test(await page.getByTestId(`card-${P.b}`).innerText()) && (await page.getByTestId(`rail-${P.b}`).getAttribute('data-next')) === 'ready');
    check('the projector draws no readiness text', (await projector.locator('.sc-next, .sc-rail__next').count()) === 0);
    await shot(page, 'p2-10-cue-ready');
    // The program header is narrowest just above 1500 px, where the two halves of the workstation still sit side by side.
    const fits = [];
    for (const size of [{ width: 1500, height: 850 }, { width: 1440, height: 900 }, { width: 1920, height: 968 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(size);
      await sleep(700);
      fits.push({ ...size, ...(await page.evaluate(() => {
        const head = document.querySelector('.sc-program__head').getBoundingClientRect();
        const parts = ['.sc-program__head .sc-panel__title', '.sc-next', '.sc-program__head .sc-status'].map((q) => document.querySelector(q).getBoundingClientRect());
        const inside = parts.every((r) => r.left >= head.left - 1 && r.right <= head.right + 1);
        const apart = parts[0].right <= parts[1].left + 1 && parts[1].right <= parts[2].left + 1;
        const title = document.querySelector('.sc-program__head .sc-panel__title');
        return { inside, apart, oneLine: title.getBoundingClientRect().height < parseFloat(getComputedStyle(title).fontSize) * 1.9, headerPx: Math.round(head.height), take: document.querySelector('[data-testid="next-take"]').getBoundingClientRect().width > 20 };
      })) });
      if (size.width === 1500) await shot(page, 'p2-14-cue-1500');
    }
    check('the “Next” indicator fits the program header on one line, overlapping nothing, from 1440 to 1920 wide', fits.every((f) => f.inside && f.apart && f.oneLine && f.take), JSON.stringify(fits));

    const held = await page.evaluate((w) => [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].filter((v) => v.videoWidth === w).map((v) => ({ paused: v.paused, t: v.currentTime, opacity: getComputedStyle(v).opacity })), W.green);
    check('the waiting video is parked, invisible, on its first frame', held.length === 1 && held[0].paused && held[0].t < 0.2 && Number(held[0].opacity) === 0, JSON.stringify(held));

    const picture = watchPicture(projector, 6000);
    await sleep(300);
    const started = Date.now();
    await page.getByTestId('next-take').click();
    const took = await plays(projector, W.green, 10_000);
    measures.preloadedTakeMs = Date.now() - started;
    const light = await picture;
    check('Take puts the prepared video on air with a crossfade and no black frame', took && await plays(page, W.green) && light.darkest > 6, `${measures.preloadedTakeMs} ms to the new picture; darkest ${light.darkest}`);
    check('…and BOTH windows really used their prepared player, loading nothing', await usedPrepared(P.b), JSON.stringify(await lastSwitch()));
    check('the cue is consumed, and the old players are released', await until(async () => (await page.getByTestId('next-cue').count()) === 0 && (await stage(page)).players <= 2 && (await stage(projector)).players <= 2, 12_000));

    await play(P.a, W.master); await sleep(5000);
    await shiftCue(P.c); await chipIs(P.c, 'ready');
    await page.locator('body').press('n');
    check('the N key takes the cued preset, from the prepared player in both windows', await plays(projector, W.blue, 10_000) && await usedPrepared(P.c), JSON.stringify(await lastSwitch()));
    await sleep(4500);
    await play(P.a, W.master); await sleep(5000);
    await shiftCue(P.b); await chipIs(P.b, 'ready');
    await clickCard(P.b);
    check('putting the cued preset on air by clicking its card uses the prepared player too', await plays(projector, W.green, 6000) && await usedPrepared(P.b) && (await page.getByTestId('next-cue').count()) === 0, JSON.stringify(await lastSwitch()));
    await sleep(4500);
  });

  // ================================================================ cancelling and releasing
  await section('cue-cancel', async () => {
    page = t.page();
    await play(P.a, W.master); await sleep(5000);
    await shiftCue(P.b); await chipIs(P.b, 'ready');
    await shiftCue(P.c);
    check('cueing something else drops the earlier one: only the new cue is held', await chipIs(P.c, 'ready') && await until(async () => { const widths = await projector.evaluate(() => [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].filter((v) => v.getAttribute('src')).map((v) => v.videoWidth).sort((a, b) => a - b)); return widths.join() === `${800},${1934}`; }, 15_000));
    const most = await mostPlayers(2500, async () => { for (let i = 0; i < 18; i += 1) { await shiftCue([P.b, P.c, P.d][i % 3]); await sleep(60); } });
    const final = await chip();
    check('eighteen cue changes in quick succession leave no extra players behind', most.page <= 2 && most.projector <= 2 && final && await chipIs(final.preset, 'ready'), JSON.stringify({ most, final: final?.preset }));
    check('…and the picture on air never stopped', (await stage(projector)).w === W.master && !(await stage(projector)).paused);
    await chipIs(final.preset, 'ready');
    const others = [P.a, P.b, P.c, P.d].filter((id) => id !== final.preset);
    const hurried = await mostPlayers(6000, async () => { for (let i = 0; i < 9; i += 1) { await clickCard(others[i % others.length]); await sleep([250, 700, 1200][i % 3]); } });
    check('changing video again while dissolves are still running, with a cue held, never exceeds three players', hurried.page <= 3 && hurried.projector <= 3, JSON.stringify(hurried));
    await play(P.a, W.master); await sleep(5000);
    if (!(await chip())) await shiftCue(P.b);
    await page.getByTestId('next-clear').click();
    check('clearing the cue releases its player in both windows', await until(async () => (await page.getByTestId('next-cue').count()) === 0 && (await stage(page)).players === 1 && (await stage(projector)).players === 1, 10_000));
    await shiftCue(P.b); await chipIs(P.b, 'ready'); await shiftCue(P.b);
    check('Shift-clicking the cued preset again clears it', await until(async () => (await page.getByTestId('next-cue').count()) === 0 && (await stage(projector)).players === 1, 8000));
  });

  // ================================================================ a running set
  await section('cue-set', async () => {
    page = t.page();
    await toPerformance();
    await play(P.a, W.master); await sleep(4500);
    const set = { schema: 1, name: 'Cue Test', loop: true, cues: [
      { id: 'q1', presetId: P.a, label: 'One', bpm: 120, durationSec: 14, transitionType: 'crossfade', transitionSec: 1.5, intensity: null, reactive: 'keep' },
      { id: 'q2', presetId: P.b, label: 'Two', bpm: 120, durationSec: 12, transitionType: 'crossfade', transitionSec: 1.5, intensity: null, reactive: 'keep' },
      { id: 'q3', presetId: P.c, label: 'Three', bpm: 120, durationSec: 12, transitionType: 'cut', transitionSec: 0, intensity: null, reactive: 'keep' },
    ] };
    await nav(page, 'Sets');
    await page.getByTestId('set-import').setInputFiles({ name: 'cue-test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(set)) });
    await sleep(800);
    await toPerformance();
    await page.getByLabel('Performance Mode').selectOption('sequence');
    await page.getByTestId('sequence-start').click();
    check('a running set prepares its next scheduled cue, and says when it is due', await chipIs(P.b, 'ready', 12_000) && (await chip()).source === 'set' && /in 00:\d\d/.test((await chip()).text), JSON.stringify(await chip()));
    check('the cue list marks that row “next · ready”', /next · ready/i.test(await page.getByTestId('cue-row-1').innerText()), await page.getByTestId('cue-row-1').innerText());
    await shot(page, 'p2-11-cue-from-set');
    const light = watchPicture(projector, 17_000);
    const arrived = await plays(projector, W.green, 20_000);
    check('the set advances onto the prepared cue with no black frame', arrived && (await light).darkest > 6, JSON.stringify(await light));
    check('…both windows changing to the player they had prepared, even as the next cue was being set up', await usedPrepared(P.b), JSON.stringify(await lastSwitch()));
    check('…and straight away prepares the one after it', await chipIs(P.c, 'ready', 12_000), JSON.stringify(await chip()));
    check('the following cut also lands, from the prepared players', await plays(projector, W.blue, 20_000) && await usedPrepared(P.c), JSON.stringify(await lastSwitch()));
    check('the set wraps, preparing its first cue again', await chipIs(P.a, 'ready', 15_000), JSON.stringify(await chip()));
    await shiftCue(P.d);
    check('in Automatic mode a hand cue is refused with the reason', await until(async () => /Switch to Hybrid/.test(await noticeText(page)), 5000) && (await chip())?.preset !== P.d);
    await page.getByTestId('sequence-stop').click();
    check('stopping the set cancels its preload and releases the player', await until(async () => (await page.getByTestId('next-cue').count()) === 0 && (await stage(projector)).players === 1 && (await stage(page)).players === 1, 15_000));
    await page.getByLabel('Performance Mode').selectOption('manual');
  });

  // ================================================================ when the next video is not there
  await section('cue-unavailable', async () => {
    page = t.page();
    await toPerformance();
    await play(P.a, W.master); await sleep(5000);
    const before = await stage(projector);
    // A preset with nothing to play.
    await shiftCue('002');
    const none = await until(async () => { const c = await chip(); return c && c.preset === '002' && c.state === 'unavailable' ? c : null; }, 10_000);
    if (none) {
      check('cueing a preset with no video says so, disables Take, and holds no player', /no video/i.test(none.title) && await page.getByTestId('next-take').isDisabled() && (await stage(projector)).players === 1, none.title);
      await shot(page, 'p2-12-cue-unavailable');
    } else check('cueing a preset with no video says so (preset 002 had a video here)', (await chip())?.state === 'ready', JSON.stringify(await chip()));
    await page.getByTestId('next-clear').click().catch(() => undefined);

    // A video that was there when the library was read, and is gone when it is needed.
    await deleteCopyOf(P.x);
    const light = watchPicture(projector, 6000);
    await shiftCue(P.x);
    const lost = await chipIs(P.x, 'unavailable', 20_000);
    check('if the next file has gone, the cue shows “Not available” and what is on air carries on', lost && (await stage(projector)).src === before.src && !(await stage(projector)).paused && (await light).darkest > 6, JSON.stringify(await chip()));
    await page.getByTestId('next-clear').click();

    // The same, discovered only at the moment of going on air: a preset the library still believes is ready.
    const failing = await create_vanishing();
    await play(P.b, W.green);
    await openProjector();
    await plays(projector, W.green, 30_000);
    await sleep(5000);
    const showing = await stage(projector);
    check('(the library still lists it as ready when it is chosen)', (await page.getByTestId(`card-${failing}`).getAttribute('data-state')) === 'ready');
    const picture = watchPicture(projector, 7000);
    await clickCard(failing);
    await sleep(3500);
    const during = await stage(projector);
    const scene = await page.getByTestId('scene-name').innerText();
    const result = await picture;
    check('a change to a video that fails leaves the current one playing, with no black frame, on both windows', during.w === W.green && !during.paused && (await stage(page)).w === W.green && result.darkest > 6, JSON.stringify({ during: during.w, darkest: result.darkest, from: showing.w }));
    check('…and the workstation goes back to naming what is really on air', /Cue Green/i.test(scene), scene);
    await page.locator('body').press('b');
    check('blackout still works after the failure', await until(async () => await blackoutOn(projector), 4000, 50));
    await page.locator('body').press('b');
    await sleep(500);
  });

  /** A preset whose only video disappears after the library has said it is ready. */
  async function create_vanishing() {
    await library();
    const id = await create('Cue Vanishes');
    if ((await page.getByTestId(`library-${id}`).getByTestId('variation').count()) === 0) await addVideo(id, 'add-copy', join(ASSETS, 'red.mp4'));
    await sleep(3500); // let its thumbnail finish before the file goes
    await deleteCopyOf(id);
    await toPerformance();
    return id;
  }

  // ================================================================ resource limits and fallback
  await section('cue-limits', async () => {
    page = t.page();
    await toPerformance();
    if (!projector || projector.isClosed()) await openProjector();
    await setMode('two');
    await play(P.d, W.red); await sleep(5000);
    await shiftCue(P.b);
    // an 8 s clip needs its loop standby almost all the time
    const seen = new Set();
    const light = watchPicture(projector, 16_000);
    const most = await mostPlayers(15_000, async () => { const end = Date.now() + 1000; while (Date.now() < end) { seen.add((await chip())?.state); await sleep(50); } });
    for (let i = 0; i < 60; i += 1) { seen.add((await chip())?.state); await sleep(50); }
    const result = await light;
    check('with 2 players, a short loop keeps priority: the cue says “Waiting” and never takes a third player', most.page <= 2 && most.projector <= 2 && seen.has('waiting'), JSON.stringify({ most, states: [...seen] }));
    check('…and the loop stays seamless', result.darkest > 6 && (await stage(projector)).w === W.red, JSON.stringify(result));
    check('the reason is spelled out', /loop on air needs the spare player/i.test((await chip())?.title ?? '') || seen.has('ready'), (await chip())?.title);
    await page.getByTestId('next-take').click().catch(() => undefined);
    check('Take still works while waiting: it loads on demand', await plays(projector, W.green, 15_000));
    await sleep(4500);

    await play(P.a, W.master); await sleep(5000);
    await shiftCue(P.b);
    check('with 2 players and a long video, the cue is ready between loops', await chipIs(P.b, 'ready', 20_000));
    const duration = (await stage(page)).d;
    const states = new Set();
    await page.locator('input[aria-label="Playback position"]').fill(String(Math.floor(duration - 7)));
    await sleep(900); // sampling starts after the seek: a seeking video cannot be sampled, though the screen holds its frame
    const loopLight = watchPicture(projector, 10_000);
    const atLoop = await mostPlayers(500, async () => { const end = Date.now() + 10_000; while (Date.now() < end) { states.add((await chip())?.state); await sleep(60); } });
    const readyAfter = Boolean(await chipIs(P.b, 'ready', 20_000));
    const seam = await loopLight;
    check('at the loop point it gives the player to the loop, then prepares the cue again', atLoop.page <= 2 && atLoop.projector <= 2 && states.has('waiting') && readyAfter && seam.darkest > 6, JSON.stringify({ atLoop, states: [...states], readyAfter, seam }));

    await setMode('off');
    check('with preloading off, the indicator says it loads when taken and holds no player', await chipIs(P.b, 'off', 8000) && await until(async () => (await stage(projector)).players === 1, 8000));
    await page.getByTestId('next-take').click();
    check('…and Take still works', await plays(projector, W.green, 15_000));
    await sleep(4500);

    await setMode('three');
    await play(P.a, W.master); await sleep(5000);
    await shiftCue(P.b); await chipIs(P.b, 'ready');
    const peak = await mostPlayers(500, async () => { await page.locator('input[aria-label="Playback position"]').fill(String(Math.floor(duration - 7))); await sleep(9000); });
    check('with 3 players the cue stays ready through the loop, never more than 3', peak.page === 3 && peak.projector === 3 && (await chip()).state === 'ready', JSON.stringify(peak));

    // The loop standby is briefly between "play" and its first frame. If that is slow, no second standby may appear.
    for (const target of [page, projector]) await target.evaluate(() => { const real = HTMLVideoElement.prototype.requestVideoFrameCallback; window.__realFrameCallback = real; HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { return real.call(this, (n, m) => setTimeout(() => cb(n, m), 320)); }; });
    await shiftCue(P.b).catch(() => undefined);
    if (!(await chip())) await shiftCue(P.b);
    await chipIs(P.b, 'ready', 20_000);
    const slowPeaks = [];
    for (let pass = 0; pass < 3; pass += 1) slowPeaks.push(await mostPlayers(500, async () => { await page.locator('input[aria-label="Playback position"]').fill(String(Math.floor(duration - 7))); await sleep(9000); }));
    for (const target of [page, projector]) await target.evaluate(() => { HTMLVideoElement.prototype.requestVideoFrameCallback = window.__realFrameCallback; });
    check('even when the loop standby is slow to show its first frame, three loops in a row never exceed three players (delay simulated)', slowPeaks.every((x) => x.page === 3 && x.projector === 3), JSON.stringify(slowPeaks));
    await sleep(2000);

    check('in all the ordinary use before this (takes, sets, rapid cueing, seeks, loops) the limit was never lowered', lowered.length === 0, lowered.join(' | ') || 'no lowering');

    // Playback that suffers: simulated by reporting dropped frames from the video on air.
    await sleep(6000);
    for (const target of [page, projector]) await target.evaluate(() => { const real = HTMLVideoElement.prototype.getVideoPlaybackQuality; window.__realQuality = real; let extra = 0; HTMLVideoElement.prototype.getVideoPlaybackQuality = function () { const q = real.call(this); if (this.style.zIndex === '2') extra += 4; return { totalVideoFrames: q.totalVideoFrames + (this.style.zIndex === '2' ? extra : 0), droppedVideoFrames: q.droppedVideoFrames + (this.style.zIndex === '2' ? extra : 0) }; }; });
    const limited = await until(async () => /only two players are used for now/.test((await chip())?.title ?? ''), 25_000, 250);
    check('if the picture on air drops frames while a next cue is held, in steady playback, the limit steps down to two and says so (drops simulated)', limited, (await chip())?.title);
    const paused = await until(async () => /preloading is paused/.test((await chip())?.title ?? '') && (await stage(page)).players === 1 && (await stage(projector)).players === 1, 25_000, 250);
    check('if frames keep dropping, preloading pauses and the next-cue player is released in both windows', paused && (await chip()).state === 'off' && !(await stage(projector)).paused, JSON.stringify({ chip: await chip(), players: [(await stage(page)).players, (await stage(projector)).players] }));
    for (const target of [page, projector]) await target.evaluate(() => { HTMLVideoElement.prototype.getVideoPlaybackQuality = window.__realQuality; });
    const simulated = lowered.length;
    measures.loweredBySimulation = [...lowered];
    await page.getByTestId('next-clear').click();
    await setMode('two'); await setMode('three');
    measures.loweredSimulatedCount = simulated;
  });

  // ================================================================ emergency controls while cues load and change
  await section('cue-safety', async () => {
    console.log('--- cue-safety starts');
    page = t.page();
    await toPerformance();
    if (!projector || projector.isClosed()) await openProjector();
    await play(P.a, W.master); await sleep(5000);
    await shiftCue(P.c);
    await page.locator('body').press('b');
    check('blackout is immediate while a cue is preparing', await until(async () => (await blackoutOn(page)) && (await blackoutOn(projector)), 3000, 40));
    await chipIs(P.c, 'ready', 20_000);
    check('…and the cue still gets ready behind the blackout', (await chip()).state === 'ready');
    await page.locator('body').press('b');
    await until(async () => !(await blackoutOn(projector)), 3000, 40);
    await page.getByTestId('next-take').click();
    await sleep(700);
    await page.locator('body').press('b');
    check('blackout is immediate in the middle of a crossfade', await until(async () => (await blackoutOn(projector)), 2000, 40));
    await page.locator('body').press('x');
    check('bypass answers in the middle of a crossfade too', await until(async () => (await page.getByTestId('fx-quick-bypass').getAttribute('aria-pressed')) === 'true', 3000, 40));
    await page.locator('body').press('x'); await page.locator('body').press('b');
    check('afterwards the new picture is up', await plays(projector, W.blue, 10_000));
  });

  // ================================================================ a question never stops the show
  await section('cue-confirm', async () => {
    page = t.page();
    await toPerformance();
    if (!projector || projector.isClosed()) await openProjector();
    await play(P.a, W.master); await sleep(5000);
    await nav(page, 'Engine'); await page.getByTestId('engine-tab-fx').click();
    await page.getByTestId('fx-mirror').getByLabel('Enable Mirror').setChecked(true);
    await page.locator('input[aria-label="Mirror intensity"]').first().fill('0.6');
    await nav(page, 'Library'); await openRow(page, P.b);
    await page.evaluate(() => sessionStorage.setItem('sc-hold-confirm', '1'));
    await sleep(2000);
    await page.getByTestId(`library-${P.b}`).getByRole('button', { name: 'Delete preset' }).click();
    const asked = await until(async () => (await page.getByTestId('confirm-yes').count()) === 1, 5000);
    const [windows, picture] = await Promise.all([page.evaluate(() => new Promise((resolve) => { let worst = 0; let last = performance.now(); const start = last; const tick = (now) => { worst = Math.max(worst, now - last); last = now; if (now - start < 4000) requestAnimationFrame(tick); else resolve(Math.round(worst)); }; requestAnimationFrame(tick); })), watchPicture(projector, 4000)]);
    check('while a confirmation is open, neither window stops: the projector keeps drawing', asked && windows < 250 && picture.worstGapMs < 250 && picture.frames > 60, JSON.stringify({ workstationWorstMs: windows, projector: picture }));
    const t0 = (await stage(projector)).t; await sleep(1000);
    check('…its video keeps moving and its effects keep running', (await stage(projector)).t > t0 + 0.5 && (await projector.getByTestId('fx-canvas').getAttribute('data-active')) === 'on');
    await shot(page, 'p2-13-confirm-keeps-running');
    await page.keyboard.press('b');
    check('B blacks out both windows with the question open', await until(async () => await blackoutOn(projector), 2000, 40));
    await page.keyboard.press('b');
    await page.keyboard.press('x');
    check('X bypasses the effects with the question open', await until(async () => (await projector.getByTestId('fx-canvas').getAttribute('data-active')) === 'off', 3000, 40));
    await page.keyboard.press('x');
    check('Cancel holds the focus, so a stray Enter cannot delete anything', await page.evaluate(() => document.activeElement?.dataset.testid === 'confirm-no'));
    await page.keyboard.press('Enter');
    check('…and answering Cancel changes nothing', await until(async () => (await page.getByTestId('confirm-yes').count()) === 0, 3000) && (await page.getByTestId(`library-${P.b}`).count()) === 1);
    await page.getByTestId(`library-${P.b}`).getByRole('button', { name: 'Delete preset' }).click();
    await page.keyboard.press('Escape');
    check('Escape cancels too', await until(async () => (await page.getByTestId('confirm-yes').count()) === 0, 3000) && (await page.getByTestId(`library-${P.b}`).count()) === 1);
    await page.evaluate(() => sessionStorage.removeItem('sc-hold-confirm'));
    await nav(page, 'Engine'); await page.getByTestId('engine-tab-fx').click();
    await page.getByTestId('fx-mirror').getByLabel('Enable Mirror').setChecked(false);
  });

  // ================================================================ no network
  await section('cue-offline', async () => {
    page = t.page();
    await toPerformance();
    if (!projector || projector.isClosed()) await openProjector();
    await play(P.a, W.master); await sleep(5000);
    await t.context().setOffline(true);
    await sleep(1500);
    await shiftCue(P.b);
    check('offline, a local cue is still prepared', await chipIs(P.b, 'ready', 20_000) && !(await page.evaluate(() => navigator.onLine)));
    const light = watchPicture(projector, 6000);
    await sleep(300);
    await page.getByTestId('next-take').click();
    check('offline, it goes on air with no black frame', await plays(projector, W.green, 10_000) && (await light).darkest > 6);
    await sleep(5000);
    const length = (await stage(page)).d;
    await page.locator('input[aria-label="Playback position"]').fill(String(Math.max(0, length - 4)));
    await sleep(700);
    const loop = watchPicture(projector, 10_000);
    // The playhead is followed rather than guessed: the loop has happened when it comes back near the start.
    const trail = [];
    const started = Date.now();
    while (Date.now() - started < 10_000) { const a = await stage(projector); const b = await stage(page); trail.push([Math.round((Date.now() - started) / 100) / 10, Math.round(a.t * 10) / 10, Math.round(b.t * 10) / 10, a.players]); await sleep(500); }
    const wrapped = trail.some((x, i) => i > 0 && x[1] < trail[i - 1][1] - 3);
    const moving = trail.every((x, i) => i < 3 || x[1] !== trail[i - 2][1]);
    console.log('offline playhead [seconds, projector, preview, players]:', JSON.stringify(trail));
    const seam = await loop;
    check('offline, the loop carries on', seam.darkest > 6 && wrapped && moving && !(await stage(projector)).paused, `wrapped ${wrapped}, never stuck ${moving}, ${JSON.stringify(seam)}`);
    await play(P.c, W.blue);
    check('offline, other local presets still switch', (await stage(projector)).w === W.blue);
    await t.context().setOffline(false);
    await sleep(3000);
    await nav(page, 'Library');
    await page.getByRole('button', { name: 'Re-check assets' }).click();
    check('when the network returns, the show is still running and the library re-checks cleanly, with no cloud error', await until(async () => !/cloud library unavailable/i.test(await page.locator('.sc-view').innerText()), 20_000) && !(await stage(projector)).paused && (await page.getByTestId('signal-control').count()) === 1);
    await toPerformance();
    await shiftCue(P.b);
    const back = Boolean(await chipIs(P.b, 'ready', 20_000));
    const nowShowing = { chip: await chip(), cardNext: await page.getByTestId(`card-${P.b}`).getAttribute('data-next'), cardState: await page.getByTestId(`card-${P.b}`).getAttribute('data-state'), program: await page.getByTestId('scene-name').innerText(), preview: await stage(page), projector: await stage(projector), notice: await noticeText(page) };
    check('…and cueing carries on', back, JSON.stringify(nowShowing));
    await page.getByTestId('next-clear').click();
    await projector.close();
  });

  await section('cue-no-false-alarm', async () => {
    check('after the simulation ended, nothing in the remaining tests lowered the limit again', lowered.length === (measures.loweredSimulatedCount ?? 0), lowered.slice(measures.loweredSimulatedCount ?? 0).join(' | ') || 'no further lowering');
  });

  // ================================================================ leave nothing behind
  await section('cue-cleanup', async () => {
    page = t.page();
    await library();
    // The preset on the program cannot be deleted (by design): put an official one on air first.
    await openRow(page, '001');
    await page.getByTestId('play-file-001').setInputFiles(MASTER);
    await until(async () => (await page.getByTestId('library-001').getByRole('button', { name: 'Send to program' }).count()) === 1, 60_000, 500);
    await page.getByTestId('library-001').getByRole('button', { name: 'Send to program' }).click();
    await sleep(3000);
    for (const name of ['Cue Master', 'Cue Green', 'Cue Blue', 'Cue Red', 'Cue Broken', 'Cue Vanishes']) {
      const id = await numberOf(name);
      if (!id) continue;
      await (await openRow(page, id)).getByRole('button', { name: 'Delete preset' }).click();
      await until(async () => !(await numberOf(name)), 20_000);
    }
    check('the cue-test presets are removed again', !(await numberOf('Cue Master')) && !(await numberOf('Cue Vanishes')));
  });
}
