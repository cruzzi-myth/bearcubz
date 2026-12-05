// Does a picture file carry transparency? Read from the file's own headers, never guessed from its name. Pure.
// Video is reported as "unknown" (false): whether a WebM carries alpha is only known after it is decoded.

const at = (b: Uint8Array, i: number) => b[i] ?? 0;
const ascii = (b: Uint8Array, start: number, length: number) => String.fromCharCode(...b.slice(start, start + length));

/** PNG: an alpha colour type (4, 6), or a palette/greyscale/RGB image with a tRNS chunk. */
function png(b: Uint8Array): boolean {
  if (b.length < 33) return false;
  const colour = at(b, 25);
  if (colour === 4 || colour === 6) return true;
  // Walk the chunks looking for tRNS before the image data.
  let i = 8;
  while (i + 8 <= b.length) {
    const length = ((at(b, i) << 24) | (at(b, i + 1) << 16) | (at(b, i + 2) << 8) | at(b, i + 3)) >>> 0;
    const type = ascii(b, i + 4, 4);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    i += 12 + length;
  }
  return false;
}

/** GIF: any Graphic Control Extension with the transparent-colour flag set. */
function gif(b: Uint8Array): boolean {
  for (let i = 13; i + 7 < b.length; i += 1) {
    if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04 && (b[i + 3] & 1) === 1) return true;
  }
  return false;
}

/** WebP: VP8X with the alpha flag, an ALPH chunk, or a lossless stream that declares alpha. */
function webp(b: Uint8Array): boolean {
  if (b.length < 21 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return false;
  const format = ascii(b, 12, 4);
  if (format === 'VP8X') return (at(b, 20) & 0x10) !== 0;
  if (format === 'VP8L') return (at(b, 24) & 0x10) !== 0;
  return false;
}

/** `head` is the first part of the file (a few KB is enough for PNG and WebP; GIF scans what it is given). */
export function hasTransparency(head: Uint8Array, mime: string): boolean {
  if (mime === 'image/png') return png(head);
  if (mime === 'image/gif') return gif(head);
  if (mime === 'image/webp') return webp(head);
  return false;
}
