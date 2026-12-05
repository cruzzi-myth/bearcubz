// Checks a file offered as overlay artwork (by its contents, never its name), learns what it is, and makes its
// thumbnail. Every step that can take time is asynchronous: the projector window shares this thread and must keep going.
import { MAX_IMAGE_SIDE, sniffAsset } from '../lib/graphics';
import { fingerprintBlob } from '../lib/mediaCheck';
import type { AssetKind } from '../lib/overlayAssets';
import { inspectAnimation, AnimatedPicture } from '../engine/animatedImage';
import { inspectVideo } from './probe';
import { checkSvg } from './svgCheck';

export type InspectedOverlay = { blob: Blob; mime: string; kind: AssetKind; bytes: number; width: number; height: number; durationSec: number; frames: number; fingerprint: string };
export type OverlayInspection = { ok: true; info: InspectedOverlay } | { ok: false; error: string };

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('unreadable'));
    image.src = url;
  });
}

async function withObjectUrl<T>(blob: Blob, work: (url: string) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(blob);
  try { return await work(url); } finally { URL.revokeObjectURL(url); }
}

/** The type of the file's contents, with the SVG policy applied. Used for every source, every time it is read. */
export async function verifyArtwork(file: Blob): Promise<{ ok: true; mime: string; video: boolean; blob: Blob } | { ok: false; error: string }> {
  const check = sniffAsset(new Uint8Array(await file.slice(0, 4096).arrayBuffer()), file.size);
  if (!check.ok) return check;
  if (check.mime === 'image/svg+xml') {
    const why = checkSvg(await file.text());
    if (why) return { ok: false, error: `This SVG was refused because ${why}.` };
  }
  return { ok: true, mime: check.mime, video: check.kind === 'video', blob: file.slice(0, file.size, check.mime) };
}

export async function inspectOverlayFile(file: Blob): Promise<OverlayInspection> {
  const checked = await verifyArtwork(file);
  if (!checked.ok) return checked;
  const { blob, mime } = checked;
  const base = { blob, mime, bytes: file.size, frames: 1, durationSec: 0 };
  try {
    if (checked.video) {
      const video = await inspectVideo(blob);
      return { ok: true, info: { ...base, kind: 'video', width: video.width, height: video.height, durationSec: video.durationSec, frames: 0, fingerprint: video.fingerprint } };
    }
    const fingerprint = await fingerprintBlob(blob);
    if (mime === 'image/svg+xml') {
      const image = await withObjectUrl(blob, loadImage);
      return { ok: true, info: { ...base, kind: 'image', width: image.naturalWidth || 300, height: image.naturalHeight || 300, fingerprint } };
    }
    const bitmap = await createImageBitmap(blob);
    const [width, height] = [bitmap.width, bitmap.height];
    bitmap.close();
    if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) return { ok: false, error: `The image is ${width}×${height}; the limit is ${MAX_IMAGE_SIDE} pixels a side.` };
    const animation = mime === 'image/jpeg' ? null : await inspectAnimation(blob, mime);
    return { ok: true, info: { ...base, kind: animation ? 'animation' : 'image', width, height, durationSec: animation?.durationSec ?? 0, frames: animation?.frames ?? 1, fingerprint } };
  } catch (error) {
    const reason = error instanceof Error && /limit|cannot decode/i.test(error.message) ? error.message : checked.video ? 'Chrome cannot play this video.' : 'Chrome cannot read this image.';
    return { ok: false, error: reason };
  }
}

const THUMB_W = 320;
const THUMB_H = 180;

/** Draws a picture into the thumbnail box, keeping its transparency. */
function fit(source: CanvasImageSource, width: number, height: number): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = THUMB_W;
  canvas.height = THUMB_H;
  const ctx = canvas.getContext('2d');
  if (!ctx || !(width > 0) || !(height > 0)) return Promise.resolve(null);
  const scale = Math.min(THUMB_W / width, THUMB_H / height);
  ctx.drawImage(source, (THUMB_W - width * scale) / 2, (THUMB_H - height * scale) / 2, width * scale, height * scale);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function videoThumbnail(url: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    const finish = (result: Blob | null) => { window.clearTimeout(timer); video.onseeked = null; video.onloadeddata = null; video.onerror = null; video.removeAttribute('src'); video.load(); resolve(result); };
    const timer = window.setTimeout(() => finish(null), 10_000);
    video.onerror = () => finish(null);
    video.onloadeddata = () => { video.onseeked = () => void fit(video, video.videoWidth, video.videoHeight).then(finish); video.currentTime = Math.min((video.duration || 1) * 0.25, Math.max(0, (video.duration || 1) - 0.1)); };
    video.src = url;
  });
}

export async function overlayThumbnail(info: Pick<InspectedOverlay, 'blob' | 'mime' | 'kind' | 'width' | 'height' | 'durationSec'>): Promise<Blob | null> {
  try {
    if (info.kind === 'video') return await withObjectUrl(info.blob, videoThumbnail);
    if (info.kind === 'animation') {
      // The first frame of an animation is often empty: take one from a third of the way in.
      const picture = new AnimatedPicture(info.blob, info.mime);
      try {
        for (let i = 0; i < 200 && !picture.failed; i += 1) {
          const frame = picture.frameAt(info.durationSec / 3);
          if (frame) return await fit(frame, frame.displayWidth, frame.displayHeight);
          await new Promise((r) => window.setTimeout(r, 25));
        }
        return null;
      } finally { picture.close(); }
    }
    return await withObjectUrl(info.blob, async (url) => { const image = await loadImage(url); await image.decode().catch(() => undefined); return fit(image, image.naturalWidth || info.width, image.naturalHeight || info.height); });
  } catch {
    return null;
  }
}
