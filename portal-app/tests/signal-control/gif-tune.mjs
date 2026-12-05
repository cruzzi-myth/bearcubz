// Which encoder settings does THIS Chrome play and seek reliably? Each setting is applied to each file, then played and
// seeked. Files are only read.
//   node tests/signal-control/gif-tune.mjs <work dir> <file> [<file> …]
import { resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, ...files] = process.argv.slice(2);
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
const TUNINGS = process.env.SC_TUNE_Q ? [8, 12, 16, 20, 26, 32].map((q) => [`vp9 constant quality q ${q}`, { family: 'vp9', latencyMode: 'quality', bitrateMode: 'quantizer', quantizer: q }]) : process.env.SC_TUNE_KEYS ? [
  ['vp9, key frame every frame', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'variable', keyInterval: 1 }],
  ['vp9, key frame every 5', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'variable', keyInterval: 5 }],
  ['vp9, key frame every 15', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'variable', keyInterval: 15 }],
  ['vp9, key frame every 30', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'variable', keyInterval: 30 }],
  ['vp9, high bitrate (8 bits/pixel), key every 60', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'variable', bitsPerPixel: 8 }],
] : [
  ['vp9 quality, variable bitrate (first try)', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'variable' }],
  ['vp9 realtime, variable bitrate', { family: 'vp9', latencyMode: 'realtime', bitrateMode: 'variable' }],
  ['vp9 realtime, constant bitrate', { family: 'vp9', latencyMode: 'realtime', bitrateMode: 'constant' }],
  ['vp9 quality, constant quality (q 12)', { family: 'vp9', latencyMode: 'quality', bitrateMode: 'quantizer', quantizer: 12 }],
  ['vp9 realtime, constant quality (q 12)', { family: 'vp9', latencyMode: 'realtime', bitrateMode: 'quantizer', quantizer: 12 }],
  ['vp8 quality, variable bitrate', { family: 'vp8', latencyMode: 'quality', bitrateMode: 'variable', bitsPerPixel: 2 }],
  ['vp8 realtime, variable bitrate', { family: 'vp8', latencyMode: 'realtime', bitrateMode: 'variable', bitsPerPixel: 2 }],
];
const support = await page.evaluate(() => window.gifHarness.supported([
  { codec: 'vp09.00.41.08', width: 640, height: 360, bitrateMode: 'quantizer' }, { codec: 'vp09.00.41.08', width: 640, height: 360, bitrateMode: 'variable', latencyMode: 'realtime' },
  { codec: 'vp09.01.41.08', width: 640, height: 360 }, { codec: 'vp09.02.41.10', width: 640, height: 360 }, { codec: 'vp8', width: 640, height: 360 }, { codec: 'av01.0.08M.08', width: 640, height: 360 },
  { codec: 'avc1.64001f', width: 640, height: 360 },
]));
console.log('encoder support:', JSON.stringify(support));
let n = 0;
for (const file of files) {
  const label = `f${n += 1}`;
  const bytes = await give(label, file);
  console.log(`\n== ${file.split('/').pop()} (${Math.round(bytes / 1024)} KB)`);
  for (const [name, tuning] of TUNINGS) {
    const out = await page.evaluate(([l, t]) => window.gifHarness.convert(l, { tuning: t }), [label, tuning]);
    if (out.error) { console.log(`  ${name.padEnd(42)} CONVERSION FAILED: ${out.error.message.slice(0, 100)}`); continue; }
    const play = await page.evaluate((l) => window.gifHarness.playTest(l), label);
    let fidelity = '';
    if (play.ok) { try { const f = await page.evaluate((l) => window.gifHarness.fidelity(l), label); fidelity = ` · mean difference ${Math.max(...f.rows.map((r) => r.mean))}/255, worst pixel ${Math.max(...f.rows.map((r) => r.worst))}`; } catch (e) { fidelity = ` · comparison failed: ${String(e.message).slice(0, 80)}`; } }
    console.log(`  ${name.padEnd(42)} ${play.ok ? 'PLAYS+SEEKS' : 'FAILS     '} · ${Math.round(out.outputBytes / 1024)} KB · ${out.wallMs} ms${fidelity}${play.ok ? '' : ` · ${play.log.join(' | ')}`}`);
  }
  await page.evaluate((l) => window.gifHarness.release(l), label);
}
console.log('\npage errors:', JSON.stringify(harness.errors.slice(0, 3)));
await harness.close();
process.exit(0);
