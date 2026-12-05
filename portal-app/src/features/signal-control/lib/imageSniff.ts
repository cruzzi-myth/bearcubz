// What an image file is, read from its own bytes (a file's name can lie), and what a GIF says about itself without
// decoding it. Pure; unit-tested in tests/security/signalControlAnimation.test.mjs.

export type ImageKind = 'gif' | 'png' | 'apng' | 'webp' | 'jpeg';
export const IMAGE_EXTENSIONS = /\.(gif|png|apng|webp|jpe?g)$/i;
export const ANIMATED_EXTENSIONS = /\.(gif|apng|webp)$/i;

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** Walks a PNG's chunks. `want` stops the walk at the first chunk it returns true for. */
function pngChunks(bytes: Uint8Array, visit: (type: string, at: number, length: number) => boolean | void): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at);
    const type = ascii(bytes, at + 4, at + 8);
    if (visit(type, at + 8, length)) return;
    at += 12 + length;
  }
}

export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'gif';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG') {
    let animated = false;
    pngChunks(bytes, (type) => { if (type === 'acTL') { animated = true; return true; } return type === 'IDAT'; });
    return animated ? 'apng' : 'png';
  }
  return null;
}

export const MIME_OF: Record<ImageKind, string> = { gif: 'image/gif', png: 'image/png', apng: 'image/apng', webp: 'image/webp', jpeg: 'image/jpeg' };

export function pngHasAlpha(bytes: Uint8Array): boolean {
  let alpha = false;
  pngChunks(bytes, (type, at) => {
    if (type === 'IHDR') alpha = bytes[at + 9] === 4 || bytes[at + 9] === 6;
    if (type === 'tRNS') alpha = true;
    return type === 'IDAT';
  });
  return alpha;
}

/** The VP8X header of a WebP says whether it is animated and whether it has an alpha channel. */
export function webpInfo(bytes: Uint8Array): { animated: boolean; alpha: boolean } {
  if (bytes.length < 21 || ascii(bytes, 12, 16) !== 'VP8X') return { animated: false, alpha: ascii(bytes, 12, 16) === 'VP8L' && (bytes[24] & 0x10) !== 0 };
  const flags = bytes[20];
  return { animated: (flags & 0x02) !== 0, alpha: (flags & 0x10) !== 0 };
}

export type GifInfo = {
  width: number; height: number; frames: number;
  /** True when any frame marks a colour as transparent. */
  transparent: boolean;
  /** Frame delays in milliseconds as the file states them (a browser may show a very short one longer). */
  delaysMs: number[];
  /** Disposal methods used by any frame: 0/1 leave, 2 restore to background, 3 restore to previous. */
  disposals: number[];
  /** The file is cut short or malformed: what could be read is reported, and `problem` says what went wrong. */
  problem: string | null;
};

/** Reads a GIF's structure without decoding any picture data. */
export function scanGif(bytes: Uint8Array): GifInfo {
  const out: GifInfo = { width: 0, height: 0, frames: 0, transparent: false, delaysMs: [], disposals: [], problem: null };
  if (sniffImage(bytes) !== 'gif' || bytes.length < 13) return { ...out, problem: 'not a GIF' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  out.width = view.getUint16(6, true);
  out.height = view.getUint16(8, true);
  const colourTable = (flags: number) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
  let at = 13 + colourTable(bytes[10]);
  let control: { disposal: number; transparent: boolean; delay: number } | null = null;
  const skipBlocks = () => { while (at < bytes.length && bytes[at] !== 0) at += bytes[at] + 1; at += 1; };
  const disposals = new Set<number>();
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = bytes[at + 1];
      at += 2;
      if (label === 0xf9 && at + 5 <= bytes.length) control = { disposal: (bytes[at + 1] >> 2) & 7, transparent: (bytes[at + 1] & 1) !== 0, delay: view.getUint16(at + 2, true) };
      skipBlocks();
    } else if (block === 0x2c) {
      if (at + 10 > bytes.length) { out.problem = 'cut short'; break; }
      at += 10 + colourTable(bytes[at + 9]) + 1;
      skipBlocks();
      out.frames += 1;
      out.delaysMs.push((control?.delay ?? 0) * 10);
      if (control) { disposals.add(control.disposal); if (control.transparent) out.transparent = true; }
      control = null;
    } else { out.problem = `unexpected data at byte ${at}`; break; }
  }
  if (at > bytes.length && !out.problem) out.problem = 'cut short';
  out.disposals = [...disposals].sort();
  return out;
}

/** A browser shows a GIF frame of 10 ms or less for 100 ms. Used only where the decoder's own timing is not available. */
export const browserFrameMs = (delayMs: number): number => (delayMs <= 10 ? 100 : delayMs);
