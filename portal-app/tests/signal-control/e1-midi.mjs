// MIDI controllers and MIDI clock in the real app against a SIMULATED MIDI device (a stand-in for the browser's MIDI interface
// that lets the test "play" a controller). It proves the app's behaviour: listen-only, only chosen ports, Learn, faders, buttons,
// guarded emergency controls, momentary and toggle buttons, relative encoders, mapping export/import/persistence, MIDI clock tempo
// and its recovery. It says NOTHING about any real controller, about djay Pro, or about how a real device behaves.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-midi.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const MOCK = `(() => {
  const mk = (id, name) => ({ id, name, manufacturer: 'Simulated', state: 'connected', type: 'input', onmidimessage: null, sent: 0 });
  const inputs = new Map([['sim-1', mk('sim-1', 'Sim Controller')], ['sim-2', mk('sim-2', 'Sim Other')]]);
  window.__midiRequests = 0; window.__midiSysex = null;
  navigator.requestMIDIAccess = async (opts) => { window.__midiRequests += 1; window.__midiSysex = Boolean(opts && opts.sysex); return { inputs, outputs: new Map(), onstatechange: null }; };
  window.__midi = { send(port, bytes) { const i = [...inputs.values()].find((x) => x.name === port); if (i && i.onmidimessage) i.onmidimessage({ data: Uint8Array.from(bytes), timeStamp: performance.now() }); return Boolean(i && i.onmidimessage); }, listening: (port) => Boolean([...inputs.values()].find((x) => x.name === port)?.onmidimessage),
    clock(bpm, ms) { const gap = 60000 / bpm / 24; this.stopClock(); window.__midi.send('Sim Controller', [0xfa]); this.t = setInterval(() => window.__midi.send('Sim Controller', [0xf8]), gap); if (ms) setTimeout(() => this.stopClock(), ms); }, stopClock() { clearInterval(this.t); } };
})();`;

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 600_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-midi', projectorWindow: true, initScripts: [MOCK] });
  const { page } = show;
  const proj = () => show.projector;
  const send = (port, bytes) => page.evaluate(([p, b]) => window.__midi.send(p, b), [port, bytes]);
  const opacityOf = (p) => p.evaluate(() => { const el = document.querySelector('.sc-ov'); return el ? Number(getComputedStyle(el).opacity) : null; });
  await show.addGenerator('rings'); await sleep(1200);
  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  await page.getByLabel('Flash safety limiter').uncheck();
  await page.getByTestId('engine-tab-midi').click();

  check('MIDI starts not connected, with the listen-only promise shown', /Not connected/.test(await page.getByTestId('midi-state').innerText()) && /only listens/.test(await page.getByTestId('midi-promise').innerText()) && (await page.evaluate(() => window.__midiRequests)) === 0);
  await page.getByTestId('midi-connect').click();
  check('Connect asks the browser for MIDI access once, without system-exclusive access', await until(async () => /Connected · 2 inputs/.test(await page.getByTestId('midi-state').innerText()), 8000, 150) && (await page.evaluate(() => window.__midiRequests)) === 1 && (await page.evaluate(() => window.__midiSysex)) === false);
  check('both devices are listed and none is being read yet', (await page.locator('[data-testid^="midi-port-"]').count()) === 2 && !(await page.evaluate(() => window.__midi.listening('Sim Controller') || window.__midi.listening('Sim Other'))));
  check('Learn needs a port to listen to first', await page.getByTestId('midi-learn').isDisabled());
  await page.getByLabel('Listen to Sim Controller').check();
  check('switching a port on starts reading only that port', await until(async () => page.evaluate(() => window.__midi.listening('Sim Controller') && !window.__midi.listening('Sim Other')), 4000, 100));

  // ------------------------------------------------------------ a fader
  await page.getByTestId('midi-target').selectOption('overlay:opacity');
  await page.getByTestId('midi-learn').click();
  check('Learn waits for a control', /Move or press the control/.test(await page.getByTestId('midi-learning').innerText()));
  await send('Sim Other', [0xb0, 7, 90]);
  check('a message from a port that is not switched on is ignored', (await page.locator('[data-testid^="midi-binding-"]').count()) === 0 && (await page.getByTestId('midi-learning').count()) === 1);
  await send('Sim Controller', [0xb0, 21, 64]);
  check('the next message from a listened port is bound', await until(async () => (await page.locator('[data-testid^="midi-binding-"]').count()) === 1, 4000, 100));
  await send('Sim Controller', [0xb0, 21, 127]); await sleep(1500);
  const hi = [await opacityOf(page), await opacityOf(proj())];
  await send('Sim Controller', [0xb0, 21, 0]); await sleep(1500);
  const lo = [await opacityOf(page), await opacityOf(proj())];
  await send('Sim Controller', [0xb0, 21, 64]); await sleep(1500);
  const mid = [await opacityOf(page), await opacityOf(proj())];
  // The overlay master intensity is 0.75, so a full fader shows 0.75 and half a fader shows half of that.
  check('the fader sets the overlay opacity in both windows (full, zero, half)', hi.every((v) => v > 0.7) && lo.every((v) => v < 0.05) && mid.every((v, i) => Math.abs(v - hi[i] / 2) < 0.06), `${hi.map((v) => v.toFixed(2))} / ${lo.map((v) => v.toFixed(2))} / ${mid.map((v) => v.toFixed(2))}`);
  await send('Sim Other', [0xb0, 21, 127]); await sleep(900);
  check('a fader on a port that is not chosen changes nothing', Math.abs((await opacityOf(page)) - mid[0]) < 0.03);

  // ------------------------------------------------------------ an encoder (relative)
  await page.getByTestId('midi-target').selectOption('fx:reactive');
  await page.getByTestId('midi-mode').selectOption('relative-offset');
  await page.getByTestId('midi-learn').click();
  await send('Sim Controller', [0xb0, 30, 64]);
  await until(async () => (await page.locator('[data-testid^="midi-binding-"]').count()) === 2, 4000, 100);
  const reactive = async () => { await page.getByTestId('engine-tab-audio').click(); const v = Number(await page.locator('input[aria-label="Reactive intensity"]').inputValue()); await page.getByTestId('engine-tab-midi').click(); return v; };
  const r0 = await reactive();
  for (let i = 0; i < 10; i += 1) await send('Sim Controller', [0xb0, 30, 65]);
  await sleep(500);
  const r1 = await reactive();
  for (let i = 0; i < 20; i += 1) await send('Sim Controller', [0xb0, 30, 63]);
  await sleep(500);
  const r2 = await reactive();
  check('a relative encoder nudges the value up and down (reactive intensity)', r1 > r0 + 0.02 && r2 < r1 - 0.02, `${r0.toFixed(2)} → ${r1.toFixed(2)} → ${r2.toFixed(2)}`);

  // ------------------------------------------------------------ buttons: momentary, and a guarded emergency toggle
  await page.getByTestId('midi-target').selectOption('action:bypass');
  await page.getByTestId('midi-mode').selectOption('momentary');
  await page.getByTestId('midi-learn').click();
  await send('Sim Controller', [0x90, 38, 127]);
  await until(async () => (await page.locator('[data-testid^="midi-binding-"]').count()) === 3, 4000, 100);
  await send('Sim Controller', [0x80, 38, 0]); await sleep(300);
  const bypassOn = () => page.getByTestId('fx-quick-bypass').getAttribute('aria-pressed');
  check('before a press, effects are not bypassed', (await bypassOn()) === 'false');
  await send('Sim Controller', [0x90, 38, 127]); await sleep(400);
  check('a momentary button bypasses effects while it is held…', (await bypassOn()) === 'true');
  await send('Sim Controller', [0x80, 38, 0]); await sleep(400);
  check('…and releases them when it is let go', (await bypassOn()) === 'false');

  await page.getByTestId('midi-target').selectOption('action:blackout');
  await page.getByTestId('midi-mode').selectOption('toggle');
  await page.getByTestId('midi-learn').click();
  await send('Sim Controller', [0x90, 40, 127]); await send('Sim Controller', [0x80, 40, 0]);
  await until(async () => (await page.locator('[data-testid^="midi-binding-"]').count()) === 4, 4000, 100);
  const blackedOut = () => page.getByTestId('blackout').getAttribute('aria-pressed');
  await send('Sim Controller', [0x90, 40, 127]); await send('Sim Controller', [0x80, 40, 0]); await sleep(300);
  check('one brush of the blackout button does not black out the show; it asks for a second press', (await blackedOut()) !== 'true' && /press again|hold the button/.test(await page.getByTestId('midi-guard').innerText().catch(() => '')), await page.getByTestId('midi-guard').innerText().catch(() => 'no guard text'));
  await send('Sim Controller', [0x90, 40, 127]); await send('Sim Controller', [0x80, 40, 0]); await sleep(500);
  check('a second press within a few seconds blacks out', (await blackedOut()) === 'true');
  await page.getByTestId('blackout').click(); await sleep(300);

  // ------------------------------------------------------------ export, clear, import, persistence
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('midi-export').click()]);
  const text = readFileSync(await download.path(), 'utf8');
  check('the mappings export to a file that names no device other than the one chosen', JSON.parse(text).kind === 'signal-control-midi-profile' && !/Sim Other/.test(text), text.slice(0, 80));
  await page.getByTestId('midi-clear').click();
  check('all mappings can be removed', await until(async () => (await page.locator('[data-testid^="midi-binding-"]').count()) === 0, 4000, 100));
  const file = join(work, 'midi-map.json'); writeFileSync(file, text);
  await page.getByTestId('midi-import').setInputFiles(file);
  check('the exported file imports again, bound to the port being listened to', await until(async () => (await page.locator('[data-testid^="midi-binding-"]').count()) === 4, 6000, 150), await page.getByTestId('midi-note').innerText().catch(() => ''));
  await page.getByTestId('midi-import').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"x":1}') });
  check('a file that is not a mapping is refused with a reason', await until(async () => /not a|cannot|invalid|mapping/i.test(await page.getByTestId('midi-note').innerText().catch(() => '')), 6000, 150), await page.getByTestId('midi-note').innerText().catch(() => ''));

  // ------------------------------------------------------------ MIDI clock as the tempo source
  await page.getByTestId('bpm-input').fill('100'); await page.getByTestId('bpm-input').press('Enter');
  await page.getByLabel('Tempo source').selectOption('midi');
  await page.evaluate(() => window.__midi.clock(130));
  check('MIDI clock sets the BPM (about 130)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 130) <= 2, 15_000, 300), await page.getByTestId('bpm-input').inputValue());
  await page.getByTestId('media-tempo-sync-summary').click();
  check('the tempo status names the source and where it comes from', /MIDI clock/.test(await page.getByTestId('tempo-source-name').innerText()) && /receiving from Sim Controller/.test(await page.getByTestId('tempo-connection').innerText()), await page.getByTestId('tempo-connection').innerText());
  check('and shows the position in the bar and a confidence', /beat \d of 4/.test(await page.getByTestId('tempo-position').innerText()) && /high/.test(await page.getByTestId('tempo-confidence').innerText()), `${await page.getByTestId('tempo-position').innerText()} | ${await page.getByTestId('tempo-confidence').innerText()}`);
  await page.evaluate(() => window.__midi.stopClock());
  check('when the clock stops the tempo holds and the source returns to manual (recovery)', await until(async () => (await page.getByLabel('Tempo source').inputValue()) === 'manual', 8000, 250) && Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 130) <= 3, `${await page.getByLabel('Tempo source').inputValue()} ${await page.getByTestId('bpm-input').inputValue()}`);
  await page.getByTestId('tempo-half').click();
  check('half time halves the BPM', Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 65) <= 2);
  await page.getByTestId('tempo-double').click();
  check('double time doubles it again', Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 130) <= 3);

  // ------------------------------------------------------------ restart
  await page.reload(); await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-midi').click();
  check('after a restart the mappings are still there, and MIDI is not connected until asked', (await page.locator('[data-testid^="midi-binding-"]').count()) === 4 && /Not connected/.test(await page.getByTestId('midi-state').innerText()));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-midi.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nMIDI (simulated device): ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
