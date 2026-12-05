// Makes small, valid, synthetic GIF files for tests: any size, frame count, per-frame delay, transparency and disposal
// method. Nothing here reads or copies anyone's artwork.
//   import { makeGif } from './gif-make.mjs';  const bytes = makeGif({ width: 64, height: 48, frames: [{ delayCs: 5 }, …] });

/** Packs 3-bit codes into the GIF's least-significant-bit-first stream. */
function packCodes(codes, bitWidth) {
  const out = [];
  let acc = 0; let bits = 0;
  for (const code of codes) {
    acc |= code << bits; bits += bitWidth;
    while (bits >= 8) { out.push(acc & 0xff); acc >>>= 8; bits -= 8; }
  }
  if (bits) out.push(acc & 0xff);
  return out;
}

/** Pixel values are palette indexes 0..3. A clear code before every second pixel keeps the code width at 3 bits. */
function lzw(pixels) {
  const CLEAR = 4; const END = 5;
  const codes = [];
  for (let i = 0; i < pixels.length; i += 2) { codes.push(CLEAR, pixels[i]); if (i + 1 < pixels.length) codes.push(pixels[i + 1]); }
  codes.push(END);
  return packCodes(codes, 3);
}

const word = (v) => [v & 0xff, (v >> 8) & 0xff];

/**
 * @param {{ width: number, height: number, loops?: number, palette?: number[][],
 *   frames: { delayCs?: number, transparent?: boolean, disposal?: number, x?: number, y?: number, w?: number, h?: number,
 *             pixel?: (x: number, y: number, frame: number) => number }[] }} spec
 * Palette index 3 is the transparent colour on frames with `transparent: true`.
 */
export function makeGif({ width, height, loops = 0, palette = [[0, 0, 0], [230, 40, 40], [40, 200, 80], [250, 250, 250]], frames }) {
  const bytes = [...Buffer.from('GIF89a'), ...word(width), ...word(height), 0x81, 0, 0];
  for (const colour of palette) bytes.push(...colour);
  bytes.push(0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0'), 0x03, 0x01, ...word(loops), 0x00);
  frames.forEach((frame, index) => {
    const { delayCs = 10, transparent = false, disposal = 1 } = frame;
    const x = frame.x ?? 0; const y = frame.y ?? 0; const w = frame.w ?? width; const h = frame.h ?? height;
    bytes.push(0x21, 0xf9, 0x04, (disposal << 2) | (transparent ? 1 : 0), ...word(delayCs), transparent ? 3 : 0, 0x00);
    bytes.push(0x2c, ...word(x), ...word(y), ...word(w), ...word(h), 0x00, 0x02);
    const pixel = frame.pixel ?? ((px, py, n) => (((px >> 3) + (py >> 3) + n) % 3));
    const pixels = [];
    for (let py = 0; py < h; py += 1) for (let px = 0; px < w; px += 1) pixels.push(pixel(px, py, index));
    const data = lzw(pixels);
    for (let at = 0; at < data.length; at += 255) { const chunk = data.slice(at, at + 255); bytes.push(chunk.length, ...chunk); }
    bytes.push(0x00);
  });
  bytes.push(0x3b);
  return Uint8Array.from(bytes);
}

/** A moving square on a plain ground: easy to see in a thumbnail, and the movement shows timing and disposal at work. */
export const movingSquare = (width, height, frames, { delaysCs = [10], transparent = false } = {}) => makeGif({
  width, height,
  frames: Array.from({ length: frames }, (_, n) => ({
    delayCs: delaysCs[n % delaysCs.length], transparent, disposal: transparent ? 2 : 1,
    pixel: (x, y) => {
      const size = Math.max(4, Math.round(Math.min(width, height) / 4));
      const left = Math.round(((width - size) * n) / Math.max(1, frames - 1));
      const top = Math.round((height - size) / 2);
      const inside = x >= left && x < left + size && y >= top && y < top + size;
      return inside ? 1 : transparent ? 3 : 2;
    },
  })),
});
