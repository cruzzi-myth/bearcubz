// Writes a large, valid, synthetic animated GIF to disk, straight from memory one frame at a time (nothing is held but one
// frame), so that import and conversion can be measured at 20, 50, 100, 150 and 250 MB. The pictures are moving colour
// bands with noise, so they do not compress away: a file of the requested size really holds that much picture data.
// The LZW stream clears the dictionary before every second pixel, which keeps the code width at 9 bits and makes the size
// exactly predictable (27 bits for two pixels).
//   import { writeBigGif } from './big-gif.mjs';  const info = writeBigGif(path, { targetBytes: 50e6, width: 640, height: 360 });
import { closeSync, openSync, writeSync } from 'node:fs';

const word = (v) => [v & 0xff, (v >> 8) & 0xff];

function lzwFrame(pixels) {
  // 9-bit codes: CLEAR(256) pixel pixel CLEAR pixel pixel … END(257)
  const pairs = Math.ceil(pixels.length / 2);
  const bitCount = pairs * 27 + 9;
  const out = new Uint8Array(Math.ceil(bitCount / 8) + 1);
  let acc = 0; let bits = 0; let at = 0;
  const push = (code) => { acc |= code << bits; bits += 9; while (bits >= 8) { out[at++] = acc & 0xff; acc >>>= 8; bits -= 8; } };
  for (let i = 0; i < pixels.length; i += 2) { push(256); push(pixels[i]); if (i + 1 < pixels.length) push(pixels[i + 1]); }
  push(257);
  if (bits) out[at++] = acc & 0xff;
  return out.subarray(0, at);
}

/** Returns { frames, bytes, width, height }. `transparent` makes a clear disc in every frame (palette index 255). */
export function writeBigGif(path, { targetBytes, width = 640, height = 360, delayCs = 4, transparent = false, seed = 1 }) {
  const fd = openSync(path, 'w');
  let written = 0;
  const write = (buf) => { writeSync(fd, buf); written += buf.length; };
  const head = [...Buffer.from('GIF89a'), ...word(width), ...word(height), 0xf7, 0, 0];
  write(Buffer.from(head));
  const palette = new Uint8Array(768);
  for (let i = 0; i < 256; i += 1) { palette[i * 3] = (i * 5 + seed * 40) & 255; palette[i * 3 + 1] = (i * 3 + 90) & 255; palette[i * 3 + 2] = 255 - i; }
  write(Buffer.from(palette));
  write(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0'), 0x03, 0x01, 0x00, 0x00, 0x00]));
  const perFrame = Math.ceil(width * height / 2) * 27 / 8 + 40;
  const frameCount = Math.max(2, Math.round(targetBytes / perFrame));
  const pixels = new Uint8Array(width * height);
  let rng = (seed * 2654435761) >>> 0;
  const noise = () => { rng ^= rng << 13; rng >>>= 0; rng ^= rng >>> 17; rng ^= rng << 5; rng >>>= 0; return rng; };
  for (let n = 0; n < frameCount; n += 1) {
    const cx = ((n * 7) % width); const cy = height / 2; const r2 = (height / 4) ** 2;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let v = ((x >> 1) + (y >> 2) + n * 3 + (noise() & 15)) & 255;
        if (transparent) { const dx = x - cx; const dy = y - cy; if (dx * dx + dy * dy < r2) v = 255; else if (v === 255) v = 254; }
        pixels[y * width + x] = v;
      }
    }
    const control = [0x21, 0xf9, 0x04, ((transparent ? 2 : 1) << 2) | (transparent ? 1 : 0), ...word(delayCs), 255, 0x00];
    write(Buffer.from(control));
    write(Buffer.from([0x2c, ...word(0), ...word(0), ...word(width), ...word(height), 0x00, 0x08]));
    const data = lzwFrame(pixels);
    for (let at = 0; at < data.length; at += 255) { const chunk = data.subarray(at, Math.min(data.length, at + 255)); write(Buffer.from([chunk.length])); write(Buffer.from(chunk)); }
    write(Buffer.from([0x00]));
  }
  write(Buffer.from([0x3b]));
  closeSync(fd);
  return { frames: frameCount, bytes: written, width, height };
}
