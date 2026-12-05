// Loads a video file in real Chrome and logs what the media element does, for diagnosing files Chrome will not play.
//   node tests/signal-control/gif-play.mjs <work dir> <video file>
import { resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, file] = process.argv.slice(2);
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page } = harness;
await page.setInputFiles('#gif-file', file);
const log = await page.evaluate(() => new Promise((done) => {
  const input = document.getElementById('gif-file');
  const video = document.createElement('video');
  video.muted = true; video.preload = 'auto';
  const events = []; const t0 = performance.now();
  for (const name of ['loadstart', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'error', 'stalled', 'suspend', 'seeked', 'waiting']) video.addEventListener(name, () => events.push(`${Math.round(performance.now() - t0)} ms ${name} readyState=${video.readyState}${video.error ? ` error=${video.error.code} ${video.error.message}` : ''}`));
  video.src = URL.createObjectURL(input.files[0]);
  // Play from the start, then seek to several places in turn; each is given 2 s to arrive.
  video.addEventListener('loadeddata', async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try { await video.play(); await wait(600); events.push(`played: time=${video.currentTime.toFixed(2)} (${video.error ? 'ERROR' : 'ok'})`); video.pause(); } catch (e) { events.push(`play failed: ${e.message}`); }
    for (const at of [0.1, 0.5, 1.0, 1.9, 0.0]) {
      if (video.error) { events.push(`stopped: ${video.error.message}`); break; }
      const arrived = await Promise.race([new Promise((r) => { video.onseeked = () => r(true); video.currentTime = at; }), wait(2000).then(() => false)]);
      events.push(`seek to ${at}: ${arrived ? 'arrived' : 'DID NOT ARRIVE'} (readyState=${video.readyState}${video.error ? `, error ${video.error.message}` : ''})`);
    }
    done(events);
  }, { once: true });
  setTimeout(() => done(events), 20000);
}));
console.log(log.join('\n'));
console.log('page errors:', JSON.stringify(harness.errors.slice(0, 3)));
await harness.close();
process.exit(0);
