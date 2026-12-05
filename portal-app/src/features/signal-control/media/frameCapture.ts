// Thumbnails from real video frames. The picture is drawn as the video element shows it, including the Mac display
// correction the effect engine applies, so a captured thumbnail does not look duller than the video it came from.
import { displayGamma } from '../fx/pipeline';

const WIDTH = 640;
const SEEK_TIMEOUT_MS = 15_000;

/** The current frame of a video that has one, as a JPEG with the video's own proportions. */
export async function frameToThumbnail(video: HTMLVideoElement): Promise<{ blob: Blob; meanLuma: number }> {
  if (!(video.videoWidth > 0) || video.readyState < 2) throw new Error('There is no picture to capture yet.');
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = Math.max(1, Math.round((WIDTH * video.videoHeight) / video.videoWidth));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot capture frames.');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  let image: ImageData;
  try { image = context.getImageData(0, 0, canvas.width, canvas.height); } catch { throw new Error('This video does not allow frames to be captured.'); }
  const gamma = displayGamma(video);
  const lookup = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i += 1) {
    const linear = gamma > 0 ? (i / 255) ** gamma : 0;
    lookup[i] = gamma > 0 ? Math.round(255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055)) : i;
  }
  const data = image.data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lookup[data[i]]; data[i + 1] = lookup[data[i + 1]]; data[i + 2] = lookup[data[i + 2]];
    sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  context.putImageData(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  if (!blob) throw new Error('The frame could not be saved.');
  return { blob, meanLuma: sum / (data.length / 4) };
}

const once = (video: HTMLVideoElement, event: 'loadeddata' | 'seeked') => new Promise<void>((resolve, reject) => {
  const finish = (error?: string) => {
    window.clearTimeout(timer);
    video.removeEventListener(event, good);
    video.removeEventListener('error', bad);
    if (error) reject(new Error(error)); else resolve();
  };
  const good = () => finish();
  const bad = () => finish('The video could not be decoded.');
  const timer = window.setTimeout(() => finish('Timed out while reading the video.'), SEEK_TIMEOUT_MS);
  video.addEventListener(event, good, { once: true });
  video.addEventListener('error', bad, { once: true });
});

/**
 * Picks a frame by itself: a quarter of the way in (at most 15 s), and if that is almost black, tries two other places
 * and keeps the brightest. Uses its own off-screen element, so the program output is not touched.
 */
export async function captureFromUrl(url: string): Promise<Blob> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  if (/^https?:/i.test(url)) video.crossOrigin = 'anonymous';
  try {
    const loaded = once(video, 'loadeddata');
    video.src = url;
    await loaded;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    let best: { blob: Blob; meanLuma: number } | null = null;
    for (const time of [Math.min(15, duration * 0.25), duration * 0.5, duration * 0.1]) {
      if (time > 0.05) {
        const seeked = once(video, 'seeked');
        video.currentTime = Math.min(time, Math.max(0, duration - 0.1));
        await seeked;
      }
      const frame = await frameToThumbnail(video);
      if (!best || frame.meanLuma > best.meanLuma) best = frame;
      if (best.meanLuma > 12) break;
    }
    return best!.blob;
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
