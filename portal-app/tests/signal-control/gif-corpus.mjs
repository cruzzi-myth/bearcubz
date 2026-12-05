// Every GIF in a folder through the real converter in real Chrome, read only: converted, played and seeked (with the
// all-key-frame fallback the app uses), and compared with the GIF on four frames. Totals at the end.
//   node tests/signal-control/gif-corpus.mjs <work dir> <folder of GIFs> <inventory.json>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, folder, inventoryPath] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8')).filter((r) => r.kind === 'gif');
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
const rows = [];
const started = Date.now();
for (const [n, g] of inventory.entries()) {
  const label = `g${n}`;
  const row = { name: g.name, width: g.width, height: g.height, frames: g.frames, seconds: g.seconds, transparent: g.transparent, variableDelays: g.variableDelays, sourceBytes: g.size };
  try {
    await give(label, join(folder, g.name));
    let converted = await page.evaluate((l) => window.gifHarness.convert(l), label);
    if (converted.error) { rows.push({ ...row, error: converted.error }); console.log(`${n + 1}/${inventory.length} ${g.name}: NOT CONVERTED ${converted.error.code} ${converted.error.message}`); await page.evaluate((l) => window.gifHarness.release(l), label); continue; }
    let played = await page.evaluate((l) => window.gifHarness.playTest(l), label);
    let fallback = false;
    if (!played.ok) { fallback = true; converted = await page.evaluate((l) => window.gifHarness.convert(l, { tuning: { keyInterval: 1 } }), label); played = await page.evaluate((l) => window.gifHarness.playTest(l), label); }
    let fidelity = null;
    // As the show plays it: looping for two seconds, without a decoder error or a dropped frame.
    const loop = played.ok ? await page.evaluate((l) => window.gifHarness.loopTest(l, 2), label) : null;
    if (loop && !(loop.ok && loop.dropped === 0)) played = { ok: false, log: [`loop test: ${JSON.stringify(loop)}`] };
    if (played.ok) fidelity = await page.evaluate((l) => window.gifHarness.fidelity(l, 4), label).catch((e) => ({ error: String(e.message).slice(0, 120) }));
    Object.assign(row, { outputBytes: converted.outputBytes, convertMs: converted.wallMs, hasAlpha: converted.hasAlpha, codedWidth: converted.codedWidth, codedHeight: converted.codedHeight, durationSec: converted.durationSec, repeats: converted.repeats, loopSec: converted.loopSec, plays: played.ok, fallback, playLog: played.ok ? undefined : played.log, softWorst: fidelity?.rows ? Math.max(...fidelity.rows.map((r) => r.soft)) : null, rawWorst: fidelity?.rows ? Math.max(...fidelity.rows.map((r) => r.mean)) : null, fidelityError: fidelity?.error, peakQueue: converted.timing?.peakQueue });
    console.log(`${n + 1}/${inventory.length} ${g.name} ${g.width}×${g.height} ${g.frames}f: ${played.ok ? 'ok' : 'UNPLAYABLE'}${fallback ? ' (all-key fallback)' : ''} ${Math.round(converted.outputBytes / 1024)} KB from ${Math.round(g.size / 1024)} KB, ${converted.wallMs} ms${row.softWorst !== null ? `, soft ${row.softWorst}` : ''}`);
  } catch (error) {
    row.error = { code: 'harness', message: String(error.message).slice(0, 200) };
    console.log(`${n + 1}/${inventory.length} ${g.name}: HARNESS ERROR ${row.error.message}`);
  }
  rows.push(row);
  await page.evaluate((l) => window.gifHarness.release(l), label).catch(() => undefined);
}
const ok = rows.filter((r) => r.plays);
const pct = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))];
const sum = (list) => list.reduce((a, b) => a + b, 0);
const summary = {
  files: rows.length, converted: ok.length, notConverted: rows.filter((r) => r.error).length, unplayable: rows.filter((r) => r.plays === false).length, needFallback: ok.filter((r) => r.fallback).length,
  transparentKept: ok.filter((r) => r.transparent && r.hasAlpha).length, transparentTotal: rows.filter((r) => r.transparent).length,
  sourceMB: Math.round(sum(rows.map((r) => r.sourceBytes)) / 1048576), outputMB: Math.round(sum(ok.map((r) => r.outputBytes)) / 1048576),
  ratioMedian: Math.round(pct(ok.map((r) => r.outputBytes / r.sourceBytes), 0.5) * 100) / 100, ratioWorst: Math.round(Math.max(...ok.map((r) => r.outputBytes / r.sourceBytes)) * 100) / 100,
  convertMs: { median: pct(ok.map((r) => r.convertMs), 0.5), p95: pct(ok.map((r) => r.convertMs), 0.95), max: Math.max(...ok.map((r) => r.convertMs)) },
  softWorstOverall: Math.max(...ok.map((r) => r.softWorst ?? 0)), softAbove3: ok.filter((r) => (r.softWorst ?? 0) > 3).map((r) => [r.name, r.softWorst]),
  wholeRunSeconds: Math.round((Date.now() - started) / 1000), pageErrors: harness.errors.slice(0, 3),
};
console.log('\nSUMMARY', JSON.stringify(summary, null, 1));
writeFileSync(join(work, 'corpus.json'), JSON.stringify({ summary, rows }, null, 1));
await harness.close();
process.exit(summary.notConverted || summary.unplayable ? 1 : 0);
