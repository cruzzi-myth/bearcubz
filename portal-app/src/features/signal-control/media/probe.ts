// Asks the browser itself whether it can decode a file, by loading metadata and one real frame.
import { fingerprintBlob, type ProbedVideo } from '../lib/mediaCheck';

type Probe = { durationSec: number; width: number; height: number };

export function probeVideo(file: Blob, timeoutMs = 20_000): Promise<Probe> {
  const url = URL.createObjectURL(file);
  return probeUrl(url, timeoutMs).finally(() => URL.revokeObjectURL(url));
}

/** The same check for a URL, such as a short-lived signed cloud address. */
export function probeUrl(url: string, timeoutMs = 20_000): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    if (/^https?:/i.test(url)) video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    const done = (result: { durationSec: number; width: number; height: number } | null, reason?: string) => {
      window.clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (result) resolve(result);
      else reject(new Error(reason));
    };
    const timer = window.setTimeout(() => done(null, 'The browser could not read this video in time.'), timeoutMs);
    video.onloadeddata = () => done({ durationSec: video.duration, width: video.videoWidth, height: video.videoHeight });
    video.onerror = () => done(null, 'This browser cannot decode that file. Use H.264 (yuv420p) MP4 or MOV, or VP9 WebM. (ProRes and similar editing formats do not play in a browser.)');
    video.src = url;
  });
}

export async function inspectVideo(file: Blob): Promise<ProbedVideo> {
  const [meta, fingerprint] = await Promise.all([probeVideo(file), fingerprintBlob(file)]);
  return { ...meta, bytes: file.size, fingerprint };
}
