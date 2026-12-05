// Animated images as cinematic media: reading what a file is, and writing the WebM that carries it.
//   node tests/security/signalControlAnimation.test.mjs
import assert from 'node:assert/strict';
import { sniffImage, scanGif, pngHasAlpha, webpInfo, browserFrameMs } from '../../src/features/signal-control/lib/imageSniff.ts';
import { writeWebm, planClusters, sizeBytes, MAX_CLUSTER_FRAMES } from '../../src/features/signal-control/lib/webmWriter.ts';
import { makeGif, movingSquare } from '../signal-control/gif-make.mjs';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };

// ---------------------------------------------------------------- reading files
test('a file is recognised by its bytes, whatever its name says', () => {
  assert.equal(sniffImage(makeGif({ width: 4, height: 4, frames: [{}] })), 'gif');
  assert.equal(sniffImage(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0)), 'jpeg');
  assert.equal(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8X')), 'webp');
  assert.equal(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(sniffImage(new Uint8Array(0)), null);
});

const chunk = (type, data) => { const out = new Uint8Array(12 + data.length); new DataView(out.buffer).setUint32(0, data.length); out.set(new TextEncoder().encode(type), 4); out.set(data, 8); return out; };
const png = (colourType, extra = []) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, colourType, 0, 0, 0)), ...extra.flatMap((c) => [...c]), ...chunk('IDAT', Uint8Array.of(0)), ...chunk('IEND', new Uint8Array(0))]);
test('a PNG is told from an animated PNG, and its transparency is read', () => {
  assert.equal(sniffImage(png(2)), 'png');
  assert.equal(sniffImage(png(2, [chunk('acTL', new Uint8Array(8))])), 'apng');
  assert.equal(pngHasAlpha(png(6)), true);
  assert.equal(pngHasAlpha(png(2)), false);
  assert.equal(pngHasAlpha(png(2, [chunk('tRNS', Uint8Array.of(0, 0, 0, 0, 0, 0))])), true);
});

test('a WebP says whether it is animated and has alpha', () => {
  const webp = (flags) => { const b = new Uint8Array(30); b.set(new TextEncoder().encode('RIFF'), 0); b.set(new TextEncoder().encode('WEBPVP8X'), 8); b[20] = flags; return b; };
  assert.deepEqual(webpInfo(webp(0x12)), { animated: true, alpha: true });
  assert.deepEqual(webpInfo(webp(0x02)), { animated: true, alpha: false });
  assert.deepEqual(webpInfo(webp(0x10)), { animated: false, alpha: true });
});

test('a GIF’s size, frames, delays, transparency and disposal are read without decoding it', () => {
  const info = scanGif(makeGif({ width: 30, height: 20, frames: [{ delayCs: 5 }, { delayCs: 12, transparent: true, disposal: 2 }, { delayCs: 0 }, { delayCs: 3, disposal: 3 }] }));
  assert.equal(info.width, 30); assert.equal(info.height, 20); assert.equal(info.frames, 4);
  assert.deepEqual(info.delaysMs, [50, 120, 0, 30]);
  assert.equal(info.transparent, true);
  assert.deepEqual(info.disposals, [1, 2, 3]);
  assert.equal(info.problem, null);
});

test('an opaque GIF is reported as opaque, and a frame covering part of the picture is still one frame', () => {
  const opaque = scanGif(movingSquare(40, 30, 6, { delaysCs: [4, 8] }));
  assert.equal(opaque.transparent, false);
  assert.equal(opaque.frames, 6);
  assert.deepEqual(opaque.delaysMs, [40, 80, 40, 80, 40, 80]);
  const partial = scanGif(makeGif({ width: 50, height: 50, frames: [{}, { x: 10, y: 10, w: 8, h: 8 }] }));
  assert.equal(partial.frames, 2);
});

test('a cut-off or broken GIF reports a problem and what could be read, and never throws', () => {
  const whole = movingSquare(40, 30, 8);
  const cut = scanGif(whole.subarray(0, Math.floor(whole.length * 0.6)));
  assert.ok(cut.problem && cut.frames > 0 && cut.frames < 8, JSON.stringify(cut));
  assert.ok(scanGif(Uint8Array.from([...whole.subarray(0, 40), 0x99, 0x99])).problem);
  assert.equal(scanGif(new Uint8Array(3)).problem, 'not a GIF');
  assert.doesNotThrow(() => scanGif(Uint8Array.from({ length: 200 }, (_, i) => (i * 37) % 251)));
});

test('a very short delay is shown as a browser shows it', () => {
  assert.equal(browserFrameMs(0), 100); assert.equal(browserFrameMs(10), 100); assert.equal(browserFrameMs(20), 20); assert.equal(browserFrameMs(1200), 1200);
});

// ---------------------------------------------------------------- writing a WebM
/** A reader for just the parts of Matroska the writer produces, so the file can be checked from the outside. */
function parse(bytes) {
  const CONTAINERS = new Set([0x1a45dfa3, 0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0x1f43b675, 0xa0, 0x75a1, 0xa6, 0x1c53bb6b, 0xbb, 0xb7]);
  const readId = (at) => { let len = 1; while (!(bytes[at] & (0x80 >> (len - 1)))) len += 1; let id = 0; for (let i = 0; i < len; i += 1) id = id * 256 + bytes[at + i]; return [id, len]; };
  const readSize = (at) => { let len = 1; while (!(bytes[at] & (0x80 >> (len - 1)))) len += 1; let v = bytes[at] & (0xff >> len); for (let i = 1; i < len; i += 1) v = v * 256 + bytes[at + i]; return [v, len]; };
  const walk = (from, to) => {
    const out = [];
    for (let at = from; at < to;) {
      const [id, il] = readId(at); const [size, sl] = readSize(at + il); const start = at + il + sl;
      out.push({ id, at, start, size, children: CONTAINERS.has(id) ? walk(start, start + size) : null, bytes: bytes.subarray(start, start + size) });
      at = start + size;
    }
    return out;
  };
  return walk(0, bytes.length);
}
const join = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const find = (nodes, id) => nodes.find((n) => n.id === id);
const all = (nodes, id) => nodes.filter((n) => n.id === id);
const num = (b) => b.reduce((v, x) => v * 256 + x, 0);

const frame = (timeMs, durationMs, key, size = 6, alpha = false) => ({ timeMs, durationMs, key, data: new Uint8Array(size).fill(timeMs % 251), ...(alpha ? { alpha: new Uint8Array(3).fill(7) } : {}) });
const sample = [frame(0, 100, true), frame(100, 40, false), frame(140, 1200, false), frame(1340, 100, true)];

test('the file is a valid WebM: header, one segment with info, track and cues before the clusters', () => {
  const top = parse(join(writeWebm({ codec: 'V_VP9', width: 641, height: 360, alpha: false }, sample)));
  assert.equal(new TextDecoder().decode(find(find(top, 0x1a45dfa3).children, 0x4282).bytes), 'webm');
  const segment = find(top, 0x18538067);
  assert.deepEqual(segment.children.map((c) => c.id).filter((id, i, a) => a.indexOf(id) === i), [0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1f43b675]);
  const track = find(find(segment.children, 0x1654ae6b).children, 0xae);
  assert.equal(new TextDecoder().decode(find(track.children, 0x86).bytes), 'V_VP9');
  const video = find(track.children, 0xe0);
  assert.equal(num(find(video.children, 0xb0).bytes), 641);
  assert.equal(num(find(video.children, 0xba).bytes), 360);
  assert.equal(find(video.children, 0x53c0), undefined, 'no alpha mode without alpha');
});

test('the duration is the end of the last frame, and each block keeps its own time and length', () => {
  const top = parse(join(writeWebm({ codec: 'V_VP9', width: 8, height: 8, alpha: false }, sample)));
  const segment = find(top, 0x18538067);
  const duration = new DataView(find(find(segment.children, 0x1549a966).children, 0x4489).bytes.slice().buffer).getFloat64(0);
  assert.equal(duration, 1440);
  const blocks = all(segment.children, 0x1f43b675).flatMap((c) => all(c.children, 0xa0).map((g) => ({ cluster: num(find(c.children, 0xe7).bytes), g })));
  assert.equal(blocks.length, 4);
  const times = blocks.map(({ cluster, g }) => { const b = find(g.children, 0xa1).bytes; return cluster + ((b[1] << 8 | b[2]) << 16 >> 16); });
  assert.deepEqual(times, [0, 100, 140, 1340]);
  assert.deepEqual(blocks.map(({ g }) => num(find(g.children, 0x9b).bytes)), [100, 40, 1200, 100]);
  assert.deepEqual(blocks.map(({ g }) => Boolean(find(g.children, 0xfb))), [false, true, true, false], 'only non-key frames refer back');
});

test('cue positions point at the start of real clusters, so the file can seek', () => {
  const frames = Array.from({ length: 700 }, (_, i) => frame(i * 40, 40, i % 50 === 0));
  const bytes = join(writeWebm({ codec: 'V_VP9', width: 8, height: 8, alpha: false }, frames));
  const top = parse(bytes);
  const segment = find(top, 0x18538067);
  const cues = all(find(segment.children, 0x1c53bb6b).children, 0xbb);
  const clusters = all(segment.children, 0x1f43b675);
  assert.ok(clusters.length >= 3 && cues.length === clusters.length, `${clusters.length} clusters, ${cues.length} cues`);
  cues.forEach((cue, i) => {
    const position = num(find(find(cue.children, 0xb7).children, 0xf1).bytes);
    assert.equal(segment.start + position, clusters[i].at, `cue ${i}`);
    assert.equal(num(find(cue.children, 0xb3).bytes), num(find(clusters[i].children, 0xe7).bytes));
  });
  for (const c of clusters) assert.ok(all(c.children, 0xa0).length <= MAX_CLUSTER_FRAMES);
});

test('a transparent video marks its track and carries each frame’s alpha picture as a block addition', () => {
  const top = parse(join(writeWebm({ codec: 'V_VP9', width: 8, height: 8, alpha: true }, [frame(0, 100, true, 6, true), frame(100, 100, false, 6, true)])));
  const segment = find(top, 0x18538067);
  const video = find(find(find(segment.children, 0x1654ae6b).children, 0xae).children, 0xe0);
  assert.equal(num(find(video.children, 0x53c0).bytes), 1);
  const groups = all(find(segment.children, 0x1f43b675).children, 0xa0);
  for (const g of groups) {
    const more = find(find(g.children, 0x75a1).children, 0xa6);
    assert.equal(num(find(more.children, 0xee).bytes), 1);
    assert.deepEqual([...find(more.children, 0xa5).bytes], [7, 7, 7]);
  }
});

test('sizes use the fewest bytes, or exactly the width asked for', () => {
  assert.deepEqual([...sizeBytes(0)], [0x80]);
  assert.deepEqual([...sizeBytes(126)], [0xfe]);
  assert.deepEqual([...sizeBytes(127)], [0x40, 0x7f]);
  assert.deepEqual([...sizeBytes(5, 8)], [0x01, 0, 0, 0, 0, 0, 0, 5]);
});

test('clusters start on a key frame when one comes along, and are never overfull', () => {
  const frames = Array.from({ length: 1000 }, (_, i) => frame(i * 20, 20, i % 100 === 0));
  const plan = planClusters(frames);
  assert.ok(plan.every((c) => c.frames.length <= MAX_CLUSTER_FRAMES));
  assert.equal(plan.reduce((n, c) => n + c.frames.length, 0), 1000);
  assert.deepEqual(plan[0].frames[0].index, 0);
  // Every cluster after the first begins where a key frame is, or because the one before was full.
  plan.slice(1).forEach((c, i) => assert.ok(c.frames[0].frame.key || plan[i].frames.length === MAX_CLUSTER_FRAMES || c.startMs - plan[i].startMs >= 20_000, `cluster ${i + 1}`));
});

test('nothing to write is refused', () => assert.throws(() => writeWebm({ codec: 'V_VP9', width: 8, height: 8, alpha: false }, [])));

// ---------------------------------------------------------------- colour conversion
import { rgbaToI420, i420Size } from '../../src/features/signal-control/lib/yuv.ts';
const solid = (r, g, b, w = 4, h = 4) => { const px = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < px.length; i += 4) { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; } return px; };
const planes = (r, g, b) => { const out = new Uint8Array(i420Size(4, 4)); rgbaToI420(solid(r, g, b), 4, 4, out); return { y: out[0], u: out[16], v: out[20], all: out }; };

test('white, black and grey convert to the limited-range levels video uses (Y 16..235, chroma 128)', () => {
  assert.deepEqual([planes(255, 255, 255).y, planes(255, 255, 255).u, planes(255, 255, 255).v], [235, 128, 128]);
  assert.deepEqual([planes(0, 0, 0).y, planes(0, 0, 0).u, planes(0, 0, 0).v], [16, 128, 128]);
  const grey = planes(128, 128, 128);
  assert.ok(Math.abs(grey.y - 126) <= 1 && grey.u === 128 && grey.v === 128);
});

test('the primaries land where BT.709 puts them', () => {
  const red = planes(255, 0, 0); assert.deepEqual([red.y, red.u, red.v], [63, 102, 240]);
  const green = planes(0, 255, 0); assert.deepEqual([green.y, green.u, green.v], [173, 42, 26]);
  const blue = planes(0, 0, 255); assert.deepEqual([blue.y, blue.u, blue.v], [32, 240, 118]);
});

test('every plane value stays inside the legal limited range for any colour', () => {
  for (const [r, g, b] of [[255, 0, 255], [0, 255, 255], [255, 255, 0], [10, 200, 90], [250, 5, 5]]) {
    const { all } = planes(r, g, b);
    assert.ok(all.every((v, i) => (i < 16 ? v >= 16 && v <= 235 : v >= 16 && v <= 240)), `${r},${g},${b}`);
  }
});

test('chroma is the average of its 2×2 block, and odd sizes are refused', () => {
  const px = new Uint8ClampedArray(2 * 2 * 4);
  [[255, 0, 0], [255, 0, 0], [0, 0, 255], [0, 0, 255]].forEach(([r, g, b], i) => { px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255; });
  const out = new Uint8Array(i420Size(2, 2));
  rgbaToI420(px, 2, 2, out);
  assert.equal(out[0], out[1], 'two reds share a luma'); assert.notEqual(out[0], out[2]);
  const avg = planes(128, 0, 128);
  assert.ok(Math.abs(out[4] - avg.u) <= 1 && Math.abs(out[5] - avg.v) <= 1, 'one chroma sample for the whole block');
  assert.throws(() => rgbaToI420(solid(1, 1, 1, 3, 4), 3, 4, new Uint8Array(100)));
});

console.log(`\n${passed} passed`);
