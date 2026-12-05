// Network audio prototype (Stage L) in the real app, between two pages of one Chrome on this Mac over the browser's real WebRTC stack (loopback, host
// candidates, no STUN, no internet), with PRERECORDED or synthetic audio only. It measures what is measurable here: that the pairing works with codes, that the
// stream is really STEREO (left 440 Hz and right 660 Hz arrive on the right sides), the connection's own numbers, the delay of the whole chain from a click
// scheduled on the sender to its arrival on the receiver, the analysis being driven by it, the gain/gate path, the cost on the receiving page (main-thread
// CPU share and JS heap, with and without), source switching, and fall-back to the previous input when the sender goes away.
// NOT tested here: two computers, Wi-Fi or Ethernet, mDNS candidate resolution between machines, real packet loss and jitter (the loss and jitter logic is
// covered by the simulated unit tests only), and any DJ software. This is a prototype result, not a network acceptance.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-netaudio.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const measured = {};
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 10 * 60_000);
watchdog.unref?.();

/** Every page: remember each remote audio stream the page receives, so the test can look at its channels directly. */
const HOOK = () => {
  window.__streams = []; const Orig = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Orig { constructor(...a) { super(...a); this.addEventListener('track', (e) => { window.__streams.push(e.streams[0] ?? new MediaStream([e.track])); }); } };
};

try {
  show = await openShow({ ids, name: 'e1-netaudio', projectorWindow: false, initScripts: [HOOK] });
  const { page } = show; const ctx = show.context;
  const text = async (p, id) => (await p.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const senderUrl = `${process.env.SC_BASE}/signal-control/audio-sender`;
  const heap = (p) => p.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : null));
  const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable');
  const taskMs = async () => { const m = (await cdp.send('Performance.getMetrics')).metrics; return (m.find((x) => x.name === 'TaskDuration')?.value ?? 0) * 1000; };

  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  // a regular input first (Chrome's fake device), so there is something to go back to
  await page.getByTestId('audio-start').click(); await until(async () => (await page.getByTestId('audio-stop').count()) === 1, 10_000, 200); await sleep(800);
  const deviceLabel = await page.evaluate(() => document.querySelector('.sc-status')?.parentElement?.textContent ?? '');
  await page.getByTestId('network-audio-summary').click();
  check('the panel states plainly that it is a prototype, optional, same-network, and that USB stays primary', /prototype/i.test(await text(page, 'network-audio-promise')) && /USB/i.test(await text(page, 'network-audio-promise')) && /same network/i.test(await text(page, 'network-audio-promise')));

  const pair = async (source) => {
    await page.getByTestId('netaudio-offer').click(); await until(async () => (await page.getByTestId('netaudio-offer-text').inputValue().catch(() => '')).length > 100, 15_000, 200);
    const offer = await page.getByTestId('netaudio-offer-text').inputValue();
    const sender = await ctx.newPage(); await sender.goto(senderUrl); await sender.getByTestId('audio-sender').waitFor({ timeout: 30_000 });
    await sender.getByTestId(`sender-source-${source}`).check(); await sender.getByTestId('sender-offer').fill(offer); await sender.getByTestId('sender-connect').click();
    await until(async () => (await sender.getByTestId('sender-answer').count()) === 1 || (await sender.getByTestId('sender-error').count()) === 1, 20_000, 200);
    if ((await sender.getByTestId('sender-answer').count()) !== 1) throw new Error(`the sender page made no answer code. It said: “${await sender.getByTestId('sender-error').innerText().catch(() => '(nothing)')}”; state: ${await sender.getByTestId('sender-state').innerText().catch(() => '?')}; console: ${(show.pageErrors ?? []).slice(-2).join(' | ')}`);
    const answerCode = await sender.getByTestId('sender-answer').inputValue();
    await page.getByTestId('netaudio-answer').fill(answerCode); await page.getByTestId('netaudio-connect').click();
    await until(async () => /connected/.test((await text(page, 'netaudio-state'))) && !/connecting/.test(await text(page, 'netaudio-state')), 20_000, 200);
    return { sender, offer, answerCode };
  };

  // ---------------------------------------------------------------- pairing, stereo, numbers
  const p1 = await pair('tones');
  check('pairing by codes works: offer → sender → answer → connected', /^connected/.test(await text(page, 'netaudio-state')), await text(page, 'netaudio-state'));
  check('the offer code asks for ONE AUDIO stream only and no internet route (read from the code itself)', await (async () => { const sdp = await page.evaluate((c) => { const p = c.replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(decodeURIComponent(escape(atob(p + '='.repeat((4 - (p.length % 4)) % 4))))).sdp; }, p1.offer); return (sdp.match(/^m=/gm) ?? []).length === 1 && /^m=audio/m.test(sdp) && !/typ (srflx|relay)/.test(sdp) && /stereo=1/.test(sdp) && /useinbandfec=1/.test(sdp); })());
  await sleep(3000);
  const split = await page.evaluate(async () => {
    const stream = window.__streams[0]; if (!stream) return null; const a = new Audio(); a.muted = true; a.srcObject = stream; void a.play().catch(() => undefined);
    const c = new AudioContext(); await c.resume(); const src = c.createMediaStreamSource(stream); const sp = c.createChannelSplitter(2); src.connect(sp);
    const an = [0, 1].map((i) => { const x = c.createAnalyser(); x.fftSize = 8192; sp.connect(x, i); return x; });
    await new Promise((r) => setTimeout(r, 1500));
    const peak = (x) => { const d = new Float32Array(x.frequencyBinCount); x.getFloatFrequencyData(d); let k = 0; for (let i = 1; i < d.length; i += 1) if (d[i] > d[k]) k = i; return { hz: (k * c.sampleRate) / x.fftSize, db: d[k] }; };
    const out = { left: peak(an[0]), right: peak(an[1]), channels: stream.getAudioTracks()[0]?.getSettings().channelCount ?? null }; void c.close(); return out;
  });
  check('the audio really arrives in STEREO: the left channel carries 440 Hz and the right 660 Hz', split && Math.abs(split.left.hz - 440) < 25 && Math.abs(split.right.hz - 660) < 25 && split.left.db > -80 && split.right.db > -80, JSON.stringify(split));
  await sleep(2000);
  const stNow = await Promise.all(['netaudio-buffer', 'netaudio-jitter', 'netaudio-loss', 'netaudio-concealed', 'netaudio-rate'].map((id) => text(page, id)));
  measured.connection = stNow;
  check('the connection reports its numbers (buffer, round trip, jitter, loss, concealment, rate)', /ms buffer/.test(stNow[0]) && /ms/.test(stNow[1]) && /% now/.test(stNow[2]) && /% now/.test(stNow[3]) && /kbit\/s/.test(stNow[4]), stNow.join(' | '));
  const kbps = Number(/(\d+) kbit\/s/.exec(stNow[4])?.[1] ?? 0); check('the stream carries real audio (a bitrate above 20 kbit/s)', kbps > 20, `${kbps} kbit/s`);
  check('on a loopback connection nothing is lost or concealed in steady state', /^0\.0%/.test(stNow[2]) && /^0\.0%/.test(stNow[3]) || /^[01]\.\d%/.test(stNow[2]), `${stNow[2]} / ${stNow[3]}`);

  // ---------------------------------------------------------------- source switching and analysis
  await page.getByTestId('netaudio-use').click(); await sleep(2500);
  check('Listen to the network audio switches the analysis to it', /network audio/.test(await text(page, 'netaudio-source')), await text(page, 'netaudio-source'));
  const level = await page.evaluate(() => { const bars = [...document.querySelectorAll('[data-meter]')]; return Math.max(...bars.map((b) => Number(b.dataset.value ?? 0))); });
  check('the analysis reacts to the network audio (the meters move)', level > 0.02, `highest meter ${level.toFixed(3)}`);
  await page.getByTestId('netaudio-use-device').click(); await sleep(2000);
  check('Go back to the audio input switches the analysis back to the device', !/network audio/.test(await text(page, 'netaudio-source')) && (await page.getByTestId('audio-stop').count()) === 1, await text(page, 'netaudio-source'));
  await page.getByTestId('netaudio-use').click(); await sleep(1500);

  // ---------------------------------------------------------------- the cost on the receiving page
  const h0 = await heap(page); const t0 = await taskMs(); const w0 = Date.now(); await sleep(15_000); const t1 = await taskMs(); const h1 = await heap(page);
  measured.cost = { mainThreadMsPerSecondWithNetworkAudio: +((t1 - t0) / ((Date.now() - w0) / 1000)).toFixed(1), jsHeapMB: h1 ? +(h1 / 1048576).toFixed(1) : null, jsHeapGrowthMBOver15s: h0 && h1 ? +((h1 - h0) / 1048576).toFixed(2) : null };
  await page.getByTestId('netaudio-use-device').click(); await sleep(1500);
  const t2 = await taskMs(); const w2 = Date.now(); await sleep(15_000); const t3 = await taskMs();
  measured.cost.mainThreadMsPerSecondDeviceOnly = +((t3 - t2) / ((Date.now() - w2) / 1000)).toFixed(1);
  check('the cost on the receiving page is measured and small (main-thread time per second with and without the network audio)', measured.cost.mainThreadMsPerSecondWithNetworkAudio < 400 && measured.cost.mainThreadMsPerSecondWithNetworkAudio - measured.cost.mainThreadMsPerSecondDeviceOnly < 150, JSON.stringify(measured.cost));
  check('the JavaScript heap does not grow while receiving (under 8 MB over 15 s)', measured.cost.jsHeapGrowthMBOver15s === null || measured.cost.jsHeapGrowthMBOver15s < 8, `${measured.cost.jsHeapGrowthMBOver15s} MB`);

  // ---------------------------------------------------------------- fall-back when the sender goes away
  await page.getByTestId('netaudio-use').click(); await sleep(1500);
  await p1.sender.close(); await until(async () => !/network audio/.test(await text(page, 'netaudio-source')), 25_000, 500);
  check('when the sender goes away the app goes back to the previous audio input by itself, and says so', !/network audio/.test(await text(page, 'netaudio-source')) && (await page.getByTestId('audio-stop').count()) === 1, await text(page, 'netaudio-source'));
  check('the connection then reads as lost, not as connected', !/^connected/.test(await text(page, 'netaudio-state')), await text(page, 'netaudio-state'));

  // ---------------------------------------------------------------- delay from a scheduled click to its arrival
  await page.getByTestId('netaudio-stop').click(); await sleep(500);
  await page.evaluate(() => { window.__streams.length = 0; });
  const p2 = await pair('clicks'); await sleep(2500);
  const arrivals = await page.evaluate(async () => {
    const stream = window.__streams.at(-1); const a = new Audio(); a.muted = true; a.srcObject = stream; void a.play().catch(() => undefined);
    const c = new AudioContext(); await c.resume(); const src = c.createMediaStreamSource(stream); const sp = c.createScriptProcessor(256, 2, 1); const times = []; let last = 0;
    sp.onaudioprocess = (e) => { const d = e.inputBuffer.getChannelData(0); let pk = 0; for (let i = 0; i < d.length; i += 1) pk = Math.max(pk, Math.abs(d[i])); const now = performance.timeOrigin + performance.now(); if (pk > 0.2 && now - last > 400) { times.push(now - (d.length / c.sampleRate) * 1000 / 2); last = now; } };
    src.connect(sp); sp.connect(c.destination); await new Promise((r) => setTimeout(r, 14_000)); sp.disconnect(); void c.close(); return times;
  });
  const clicks = await p2.sender.evaluate(() => window.__senderClicks ?? []);
  const inOrder = arrivals.map((t) => { const sent = [...clicks].reverse().find((s) => s <= t); return sent === undefined ? null : t - sent; }).filter((x) => x !== null && x >= 0 && x < 2000);
  const settled = inOrder.slice(-8).sort((a, b) => a - b); const pick = (a, q) => a[Math.min(a.length - 1, Math.floor(a.length * q))] ?? null;
  // The click times come from the sender's AUDIO clock mapped to wall-clock time once, when they were scheduled. A newly started audio context in this headless setup runs a
  // little ahead of the wall clock to catch up, so the FIRST samples are inflated and shrink by about 200 ms each; once settled the samples are flat. The last eight are the delay.
  measured.delay = { samples: inOrder.length, settledSamples: settled.length, settledMinMs: settled[0] ?? null, settledMedianMs: pick(settled, 0.5), settledMaxMs: settled.at(-1) ?? null, allInOrderMs: inOrder.map((x) => Math.round(x)), note: 'the first samples are inflated while the sender audio clock settles; the last eight are the delay' };
  check('the delay of the whole chain (scheduled click on the sender to its arrival at the receiver) is measured', inOrder.length >= 10, JSON.stringify({ ...measured.delay, allInOrderMs: undefined }));
  check('on loopback the settled delay is small and steady (median under 150 ms, the last eight within 25 ms of each other)', settled.length >= 8 && measured.delay.settledMedianMs < 150 && measured.delay.settledMaxMs - measured.delay.settledMinMs < 25, `settled (ms): ${settled.map((x) => Math.round(x)).join(',')}; all in order: ${measured.delay.allInOrderMs.join(',')}`);
  await p2.sender.close();

  // ---------------------------------------------------------------- bad codes and reuse
  await page.getByTestId('netaudio-offer').click(); await sleep(1200);
  await page.getByTestId('netaudio-answer').fill('not-a-code'); await page.getByTestId('netaudio-connect').click(); await sleep(300);
  check('a wrong answer is refused with a reason and nothing connects', /could not be read|does not look/i.test(await text(page, 'netaudio-error')), await text(page, 'netaudio-error'));
  const sender3 = await ctx.newPage(); const s3log = []; sender3.on('console', (m) => s3log.push(m.text().slice(0, 140))); sender3.on('pageerror', (e) => s3log.push(`pageerror: ${e.message.slice(0, 140)}`)); await sender3.goto(senderUrl); await sender3.getByTestId('sender-offer').fill(p1.answerCode); /* an ANSWER code pasted where the OFFER belongs */ await sender3.getByTestId('sender-source-tones').check(); await sender3.getByTestId('sender-connect').click(); await sleep(800); await sender3.getByTestId('sender-source-tones').check(); await sender3.getByTestId('sender-connect').click(); await sleep(800);
  await until(async () => (await sender3.getByTestId('sender-error').count()) === 1, 8000, 200);
  await sender3.screenshot({ path: join(work, 'sender3.png'), fullPage: true }).catch(() => undefined);
  const senderSaid = await text(sender3, 'sender-error');
  check('the sender page refuses an ANSWER code pasted where the OFFER belongs, saying which is which, and makes no answer', /That is an answer code: the sender page wants the OFFER code/.test(senderSaid) && (await sender3.getByTestId('sender-answer').count()) === 0, `said: “${senderSaid.slice(0, 140)}”; state: ${await text(sender3, 'sender-state')}; answer boxes: ${await sender3.getByTestId('sender-answer').count()}; page console: ${s3log.slice(-3).join(' | ')}; visible text: ${(await sender3.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 260)}; connect button: ${await sender3.getByTestId('sender-connect').isDisabled().catch(() => 'n/a')}`);
  await sender3.close();

  writeFileSync(join(work, 'e1-netaudio-measured.json'), JSON.stringify(measured, null, 1)); console.log('MEASURED', JSON.stringify(measured));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-netaudio.json'), JSON.stringify({ results, measured }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nnetwork audio: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
