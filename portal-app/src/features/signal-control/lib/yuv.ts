// RGB to the YUV 4:2:0 planes video uses: BT.709 matrix, "limited" (TV) range, which is what nearly all video is and what
// every player handles well. (A canvas hands the encoder FULL range, and Chrome's decoder was found to fail after a seek or
// a loop on VP9 tagged that way; see tests/signal-control/gif-looptest.mjs.) Pure; unit-tested.

/** Plane layout in one buffer: Y (w*h), then U (w/2 * h/2), then V (w/2 * h/2). */
export const i420Size = (width: number, height: number): number => width * height + 2 * (width >> 1) * (height >> 1);

// BT.709: Kr = 0.2126, Kb = 0.0722. Limited range: Y 16..235, chroma 16..240 around 128.
const KR = 0.2126; const KB = 0.0722; const KG = 1 - KR - KB;
const Y_SCALE = 219 / 255;
const C_SCALE = 224 / 255;
const CB_DIV = 2 * (1 - KB);
const CR_DIV = 2 * (1 - KR);

const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/**
 * Converts RGBA pixels (alpha ignored; colour must already be what is to be shown) to I420. Width and height must be
 * even. Each chroma sample is the average of its 2×2 block, so colour edges are as clean as 4:2:0 allows.
 */
export function rgbaToI420(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, out: Uint8Array): void {
  if ((width & 1) || (height & 1)) throw new Error('I420 needs an even width and height');
  const planeY = width * height;
  const half = width >> 1;
  const planeU = planeY; const planeV = planeY + half * (height >> 1);
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let r = 0; let g = 0; let b = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const at = ((y + dy) * width + (x + dx)) * 4;
          const pr = rgba[at]; const pg = rgba[at + 1]; const pb = rgba[at + 2];
          out[(y + dy) * width + (x + dx)] = clampByte(16 + Y_SCALE * (KR * pr + KG * pg + KB * pb));
          r += pr; g += pg; b += pb;
        }
      }
      r /= 4; g /= 4; b /= 4;
      const luma = KR * r + KG * g + KB * b;
      const at = (y >> 1) * half + (x >> 1);
      out[planeU + at] = clampByte(128 + C_SCALE * ((b - luma) / CB_DIV));
      out[planeV + at] = clampByte(128 + C_SCALE * ((r - luma) / CR_DIV));
    }
  }
}

/** The tag that goes with these planes. */
export const BT709_LIMITED = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } as const;
/** The tag for the transparency picture, whose values are the alpha itself and must reach the player unchanged. */
export const ALPHA_FULL_RANGE = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: true } as const;
