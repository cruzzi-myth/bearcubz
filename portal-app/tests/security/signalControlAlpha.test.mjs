// Transparency read from file headers: PNG, GIF and WebP, each with and without; never from the file name.
//   node tests/security/signalControlAlpha.test.mjs
import assert from 'node:assert/strict';
import { hasTransparency } from '../../src/features/signal-control/lib/alphaProbe.ts';
import { makeGif, movingSquare } from '../signal-control/gif-make.mjs';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const u8 = (...n) => Uint8Array.from(n);
const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const chunk = (type, data) => [...be32(data.length), ...Buffer.from(type), ...data, 0, 0, 0, 0];
const png = (colour, extra = []) => u8(137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', [...be32(4), ...be32(4), 8, colour, 0, 0, 0]), ...extra, ...chunk('IDAT', [1, 2, 3]), ...chunk('IEND', []));

test('PNG: alpha colour types, tRNS on a palette image, and plain RGB without', () => {
  assert.equal(hasTransparency(png(6), 'image/png'), true);
  assert.equal(hasTransparency(png(4), 'image/png'), true);
  assert.equal(hasTransparency(png(2), 'image/png'), false);
  assert.equal(hasTransparency(png(3, chunk('tRNS', [0, 255])), 'image/png'), true);
  assert.equal(hasTransparency(png(3), 'image/png'), false);
  assert.equal(hasTransparency(u8(1, 2, 3), 'image/png'), false, 'a short or wrong file is not claimed to be transparent');
});

test('GIF: a frame with the transparent flag, and an opaque one', () => {
  assert.equal(hasTransparency(movingSquare(40, 30, 4, { delaysCs: [5], transparent: true }), 'image/gif'), true);
  assert.equal(hasTransparency(movingSquare(40, 30, 4, { delaysCs: [5] }), 'image/gif'), false);
  assert.equal(hasTransparency(makeGif({ width: 8, height: 8, frames: [{ delayCs: 5, transparent: true }] }), 'image/gif'), true);
});

const riff = (fourcc, body) => u8(...Buffer.from('RIFF'), ...[body.length + 4, 0, 0, 0], ...Buffer.from('WEBP'), ...Buffer.from(fourcc), ...[body.length, 0, 0, 0], ...body);
test('WebP: VP8X alpha flag, lossless alpha bit, plain lossy', () => {
  assert.equal(hasTransparency(riff('VP8X', [0x10, 0, 0, 0, 3, 0, 0, 3, 0, 0]), 'image/webp'), true);
  assert.equal(hasTransparency(riff('VP8X', [0x00, 0, 0, 0, 3, 0, 0, 3, 0, 0]), 'image/webp'), false);
  assert.equal(hasTransparency(riff('VP8L', [0x2f, 0, 0, 0, 0x10, 0, 0, 0]), 'image/webp'), true);
  assert.equal(hasTransparency(riff('VP8 ', [0, 0, 0, 0, 0, 0, 0, 0]), 'image/webp'), false);
});

test('anything else (video, JPEG, SVG) is reported as not known to be transparent', () => {
  for (const mime of ['video/webm', 'video/mp4', 'image/jpeg', 'image/svg+xml']) assert.equal(hasTransparency(png(6), mime), false, mime);
});

console.log(`signal control alpha probe: ${passed} passed`);
