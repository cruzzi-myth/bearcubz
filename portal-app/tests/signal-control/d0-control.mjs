// The control for the memory finding: the SAME three videos, in two same-origin windows, switched every 45 s the way the
// show does it (a new video element, the old one emptied), with NO Signal Control code at all. If Chrome's own video
// handling is what fills its "buffer" partition, this grows the same way.
//   node tests/signal-control/d0-control.mjs <work dir> <minutes> <video1> <video2> <video3>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { devtools, footprint, memoryReport } from './memory-probe.mjs';

const [work, minutes, ...videos] = process.argv.slice(2);
const PAGE = `<!doctype html><meta charset=utf-8><body style="margin:0;background:#000"><div id=stage style="width:960px;height:540px;position:relative"></div><script>
  window.files = [];
  window.show = (index) => {
    const stage = document.getElementById('stage');
    const next = document.createElement('video');
    next.muted = true; next.loop = true; next.playsInline = true; next.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    const url = URL.createObjectURL(window.files[index]);
    next.src = url; next.dataset.url = url;
    stage.appendChild(next);
    next.play().catch(() => {});
    const old = [...stage.children].filter((v) => v !== next);
    setTimeout(() => { for (const v of old) { v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(v.dataset.url); v.remove(); } }, 4000);
    return url;
  };
</script>`;

const profile = join(work, 'control-profile');
const context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, args: ['--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0'] });
await context.route('**/*', (route) => { const u = new URL(route.request().url()); return u.hostname === 'localhost' ? route.fulfill({ status: 200, contentType: 'text/html', body: PAGE }) : route.abort(); });
const page = await context.newPage();
await page.goto('http://localhost:8124/main');
const popupPromise = context.waitForEvent('page');
await page.evaluate(() => window.open('/projector', 'projector', 'width=960,height=540'));
const popup = await popupPromise;
await popup.waitForLoadState();
// Chrome reads the files from disk itself, as it does for the show's linked folder.
for (const target of [page, popup]) {
  await target.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'f'; i.style.cssText = 'position:fixed;left:-999px'; document.documentElement.appendChild(i); });
  for (const path of videos) { await target.setInputFiles('#f', path); await target.evaluate(() => { window.files.push(document.getElementById('f').files[0]); }); }
}
const port = (await import('node:fs')).readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
const browser = await devtools(`ws://127.0.0.1:${port[0]}${port[1]}`);
const points = []; const started = Date.now();
const point = async (label) => {
  const report = await memoryReport(browser);
  const f = footprint(report);
  points.push({ minute: Math.round((Date.now() - started) / 6000) / 10, label, ...f });
  console.log(`m${points.at(-1).minute} ${label}: private total ${f.total} MB · renderer ${f.renderer} · gpu ${f.gpu} · page buffer partition ${f.bufferPartition} MB · media ${f.media} MB`);
};
let turn = 0;
const next = async () => { await page.evaluate((i) => window.show(i), turn % videos.length); await popup.evaluate((i) => window.show(i), turn % videos.length); turn += 1; };
await next();
await new Promise((r) => setTimeout(r, 8000));
await point('start');
const end = Date.now() + Number(minutes) * 60_000;
let nextSwitch = Date.now() + 45_000; let nextDump = Date.now() + 60_000;
while (Date.now() < end) {
  await new Promise((r) => setTimeout(r, 1000));
  if (Date.now() >= nextSwitch) { await next(); nextSwitch += 45_000; }
  if (Date.now() >= nextDump) { await point(`after ${turn} switches`); nextDump += 120_000; }
}
for (const target of [page, popup]) { const s = await context.newCDPSession(target); await s.send('HeapProfiler.collectGarbage'); await s.detach(); }
await new Promise((r) => setTimeout(r, 20_000)); await point('after garbage collection');
await browser.send('Memory.simulatePressureNotification', { level: 'critical' });
await new Promise((r) => setTimeout(r, 30_000)); await point('after critical memory pressure');
writeFileSync(join(work, 'd0-control.json'), JSON.stringify(points, null, 1));
browser.close();
await context.close();
process.exit(0);
