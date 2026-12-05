// Stage D.0: where does the memory go? One condition per fresh browser. Chrome's own memory reports (memory-infra)
// say which part of which process holds it; counters in the page say which resources are alive. At the end of each
// condition garbage is collected and Chrome is told memory is critically short, to see what it will give back.
//   node --env-file=<.env.integration> tests/signal-control/d0-memory.mjs <condition,condition,...>
//   Conditions: one-window, playback, switching, effects, animation-small, animation-large
//   SC_ANIM_SMALL, SC_ANIM_LARGE: animated PNGs for the animation conditions. SC_SCALE: multiply every duration.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { env, identities, openShow, sleep } from './d0-harness.mjs';

const { work } = env();
const SCALE = Number(process.env.SC_SCALE ?? 1);
const wanted = (process.argv[2] ?? 'playback').split(',');

/** Counts what stays alive in a page. It changes no behaviour. */
const LEDGER = () => {
  const urls = new Set();
  const make = URL.createObjectURL.bind(URL); const drop = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (o) => { const u = make(o); urls.add(u); return u; };
  URL.revokeObjectURL = (u) => { urls.delete(u); drop(u); };
  const made = { video: [], canvas: [], img: [] };
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, options) { const e = create.call(this, tag, options); const k = String(tag).toLowerCase(); if (made[k]) made[k].push(new WeakRef(e)); return e; };
  const gl = {};
  for (const proto of [window.WebGL2RenderingContext?.prototype, window.WebGLRenderingContext?.prototype].filter(Boolean)) {
    for (const kind of ['Texture', 'Framebuffer', 'Renderbuffer', 'Buffer', 'Program', 'Shader']) {
      const add = proto[`create${kind}`]; const remove = proto[`delete${kind}`];
      if (!add) continue;
      gl[kind] ??= { made: 0, deleted: 0 };
      proto[`create${kind}`] = function (...a) { gl[kind].made += 1; return add.apply(this, a); };
      proto[`delete${kind}`] = function (...a) { if (a[0]) gl[kind].deleted += 1; return remove.apply(this, a); };
    }
  }
  let sent = 0; let received = 0;
  const post = BroadcastChannel.prototype.postMessage;
  BroadcastChannel.prototype.postMessage = function (m) { sent += 1; return post.call(this, m); };
  addEventListener('message', () => { received += 1; });
  window.__ledger = () => {
    const alive = (list) => list.map((r) => r.deref()).filter(Boolean);
    const videos = alive(made.video);
    return {
      blobUrls: urls.size, videosAlive: videos.length, detachedVideosWithSource: videos.filter((v) => !v.isConnected && (v.getAttribute('src') || v.srcObject)).length,
      videosCreated: made.video.length, canvasesAlive: alive(made.canvas).length, imagesAlive: alive(made.img).length,
      gl: Object.fromEntries(Object.entries(gl).map(([k, v]) => [k, v.made - v.deleted])), glMade: Object.fromEntries(Object.entries(gl).map(([k, v]) => [k, v.made])),
      channelSent: sent, windowMessages: received,
    };
  };
};

/** A minimal DevTools connection to the whole browser, for memory reports and the memory-pressure signal. */
async function devtools(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('no DevTools connection')); });
  let id = 0; const waiting = new Map(); const listeners = new Map();
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(new Error(`${w.method}: ${m.error.message}`)); else w.resolve(m.result); } else listeners.get(m.method)?.(m.params);
  };
  socket.onclose = (event) => { for (const w of waiting.values()) w.reject(new Error(`DevTools connection closed during ${w.method} (${event.code})`)); waiting.clear(); };
  const limit = (what, promise, ms = 90_000) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`DevTools timed out: ${what}`)), ms); })]).finally(() => clearTimeout(timer)); };
  const send = (method, params = {}) => limit(method, new Promise((resolve, reject) => { id += 1; waiting.set(id, { resolve, reject, method }); socket.send(JSON.stringify({ id, method, params })); }));
  const once = (method) => limit(method, new Promise((resolve) => listeners.set(method, (p) => { listeners.delete(method); resolve(p); })));
  return { send, once, close: () => socket.close() };
}

const MB = (hex) => Math.round(Number.parseInt(hex, 16) / 104857.6) / 10;
async function memoryReport(browser) {
  await browser.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { recordMode: 'recordContinuously', excludedCategories: ['*'], includedCategories: ['disabled-by-default-memory-infra'] } });
  const dumped = await browser.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' });
  const complete = browser.once('Tracing.tracingComplete');
  await browser.send('Tracing.end');
  const { stream } = await complete;
  let text = '';
  const chunks = [];
  for (let n = 0; ; n += 1) { const part = await browser.send('IO.read', { handle: stream, size: 262_144 }); chunks.push(Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8')); if (part.eof) break; if (n > 4000) throw new Error('memory report did not end'); }
  text = Buffer.concat(chunks).toString('utf8');
  await browser.send('IO.close', { handle: stream });
  const parsed = JSON.parse(text); const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
  const names = new Map(events.filter((e) => e.name === 'process_name').map((e) => [e.pid, e.args.name]));
  const processes = new Map();
  for (const e of events.filter((x) => x.ph === 'v' && x.args?.dumps)) {
    const entry = processes.get(e.pid) ?? { pid: e.pid, residentMB: null, parts: {} };
    const totals = e.args.dumps.process_totals;
    // macOS reports a private footprint; other systems a resident set.
    const whole = totals?.private_footprint_bytes ?? totals?.resident_set_bytes;
    if (whole) entry.residentMB = MB(whole);
    for (const [key, value] of Object.entries(e.args.dumps.allocators ?? {})) {
      const pieces = key.split('/');
      const size = value.attrs?.effective_size?.value ?? value.attrs?.size?.value;
      // Top two levels only; deeper rows are already counted inside them. SC_DEEP also keeps one more level of the
      // page allocators, to name the partition or player that holds the memory (do not add these to their parents).
      const deeper = process.env.SC_DEEP && pieces.length === 3 && /^(partition_alloc|media|malloc|blink_gc)\//.test(key);
      if (size && (pieces.length <= 2 || deeper)) entry.parts[key] = MB(size);
      // A partition's own effective size is mostly credited to the objects inside it, so SC_DEEP also keeps each
      // partition's whole size, which names where the objects live.
      if (process.env.SC_DEEP && pieces.length === 3 && key.startsWith('partition_alloc/partitions/')) {
        entry.partitions ??= {};
        entry.partitions[pieces[2]] = Object.fromEntries(['size', 'allocated_objects_size', 'virtual_size'].filter((a) => value.attrs?.[a]).map((a) => [a, MB(value.attrs[a].value)]));
      }
    }
    processes.set(e.pid, entry);
  }
  return { ok: dumped.success, processes: [...processes.values()].map((p) => ({ ...p, name: names.get(p.pid) ?? '?' })) };
}

const { ids, cleanup } = await identities(work);
const results = {};
const save = () => writeFileSync(join(work, `d0-memory-${wanted.join('-')}.json`), JSON.stringify(results, null, 1));
let open = null; let link = null;
try {
  for (const condition of wanted) {
    const animation = condition === 'animation-small' ? process.env.SC_ANIM_SMALL : condition === 'animation-large' ? process.env.SC_ANIM_LARGE : null;
    if (condition.startsWith('animation') && !animation) throw new Error(`Set the animated PNG for ${condition}`);
    const show = await openShow({ ids, name: condition, projectorWindow: condition !== 'one-window', artwork: animation ? [animation] : [], initScripts: [LEDGER], debugPort: true });
    open = show;
    console.log(`${condition}: workstation ready`);
    const browser = await devtools(await show.devtoolsUrl());
    link = browser;
    console.log(`${condition}: DevTools connected`);
    const points = []; const started = Date.now();
    results[condition] = { points, pageErrors: show.pageErrors };
    const rss = () => Math.round(execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 32_000_000 }).split('\n').filter((l) => l.includes(`--user-data-dir=${show.profile}`)).reduce((n, l) => n + Number(l.trim().split(/\s+/)[0]), 0) / 1024);
    const point = async (label) => {
      const processMB = rss(); // read first: taking a report allocates a little itself
      const report = await memoryReport(browser);
      const pages = { workstation: await show.page.evaluate(() => window.__ledger()), projector: show.projector ? await show.projector.evaluate(() => window.__ledger()) : null };
      const entry = { minute: Math.round((Date.now() - started) / 6000) / 10, label, rssMB: processMB, report, pages };
      points.push(entry); save();
      const renderers = report.processes.filter((p) => /Renderer/.test(p.name)).reduce((n, p) => n + (p.residentMB ?? 0), 0);
      console.log(`${condition} m${entry.minute} ${label}: all processes ${processMB} MB, renderers ${Math.round(renderers)} MB · videos alive ${pages.workstation.videosAlive}/${pages.projector?.videosAlive ?? '-'} (made ${pages.workstation.videosCreated}/${pages.projector?.videosCreated ?? '-'}) · urls ${pages.workstation.blobUrls}/${pages.projector?.blobUrls ?? '-'} · GL textures ${pages.workstation.gl.Texture ?? 0}/${pages.projector?.gl.Texture ?? 0}`);
      return entry;
    };
    const relieve = async () => {
      for (const target of [show.page, show.projector].filter(Boolean)) { const s = await show.context.newCDPSession(target); await s.send('HeapProfiler.collectGarbage'); await s.detach(); }
      await sleep(20_000); await point('after garbage collection');
      await browser.send('Memory.simulatePressureNotification', { level: 'critical' });
      await sleep(30_000); await point('after critical memory pressure');
      await sleep(90_000); await point('90 s after pressure, still playing');
    };
    await show.take('002');
    await sleep(8000);
    await point('start');
    if (condition.startsWith('animation')) {
      const asset = basename(animation).replace(/\.[^.]+$/, '');
      await sleep(120_000 * SCALE); await point('before placing');
      await show.place(asset); await show.nav('Performance');
      await sleep(30_000 * SCALE); await point('placed 30 s');
      await sleep(150_000 * SCALE); await point('placed 3 min');
      await show.removeAll(); await show.nav('Performance');
      await sleep(30_000 * SCALE); await point('removed 30 s');
      await sleep(150_000 * SCALE); await point('removed 3 min');
      await show.place(asset); await show.nav('Performance'); await sleep(45_000 * SCALE); await point('placed again');
      await show.removeAll(); await show.nav('Performance'); await sleep(45_000 * SCALE); await point('removed again');
    } else {
      // 'playback' is the long one: it answers whether growth levels off.
      const minutes = (condition === 'playback' ? 24 : condition === 'one-window' ? 9 : 13) * SCALE;
      const order = ['016', '001', '002']; let turn = 0; let nextDump = Date.now() + 60_000 * SCALE;
      const end = Date.now() + minutes * 60_000;
      let nextSwitch = Date.now() + 45_000;
      let effectsOn = false; let rounds = 0;
      const toggleEffects = async () => {
        effectsOn = !effectsOn; rounds += 1;
        await show.nav('Engine'); await show.page.getByTestId('engine-tab-fx').click();
        for (const [id, label] of [['rgbsplit', 'RGB separation'], ['hue', 'Hue shift'], ['bloom', 'Bloom'], ['scanlines', 'Scanlines'], ['vignette', 'Vignette'], ['feedback', 'Feedback trails']]) {
          await show.page.getByTestId(`fx-${id}`).getByLabel(`Enable ${label}`).setChecked(effectsOn);
        }
        await show.nav('Performance');
      };
      while (Date.now() < end) {
        await sleep(1000);
        if ((condition === 'switching' || condition === 'effects') && Date.now() >= nextSwitch) {
          if (condition === 'switching') { await show.take(order[turn % 3]); turn += 1; } else await toggleEffects();
          nextSwitch += 45_000;
        }
        if (Date.now() >= nextDump) { await point(condition === 'switching' ? `after ${turn} switches` : condition === 'effects' ? `effects ${effectsOn ? 'on' : 'off'} after ${rounds} changes` : 'playing'); nextDump += 120_000 * SCALE; }
      }
      if (effectsOn) await toggleEffects();
    }
    await relieve();
    browser.close();
    await show.close();
    save();
  }
} catch (error) {
  console.log('FAILED', error.message.split('\n').slice(0, 5).join(' / '));
  process.exitCode = 1;
} finally {
  link?.close();
  await open?.close();
  await cleanup();
  save();
}
// A hung DevTools socket must never keep a finished run alive.
process.exit(process.exitCode ?? 0);
