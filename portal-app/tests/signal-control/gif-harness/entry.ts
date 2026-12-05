// Runs the real converter in a page and checks its output against the source by playing it back. Test code only.
import { conversionCapability, convertAnimation, type Converted } from '../../../src/features/signal-control/media/animationConvert';
import { browserFrameMs, scanGif } from '../../../src/features/signal-control/lib/imageSniff';

type DecoderLike = { tracks: { ready: Promise<void> }; completed: Promise<void>; decode(o: { frameIndex: number; completeFramesOnly?: boolean }): Promise<{ image: VideoFrame }>; close(): void };
const Decoder = (globalThis as unknown as { ImageDecoder: new (i: { data: ArrayBuffer; type: string }) => DecoderLike }).ImageDecoder;

const BACKGROUND = '#c01aa0';
const files = new Map<string, Blob>();

const frameDelays = async (bytes: ArrayBuffer, type: string): Promise<{ starts: number[]; ends: number[]; width: number; height: number }> => {
  const d = new Decoder({ data: bytes, type });
  await d.tracks.ready; await d.completed;
  const starts: number[] = []; const ends: number[] = []; let t = 0; let width = 0; let height = 0;
  for (let i = 0; ; i += 1) {
    let image: VideoFrame;
    try { image = (await d.decode({ frameIndex: i, completeFramesOnly: true })).image; } catch { break; }
    width = image.displayWidth; height = image.displayHeight;
    // The same rule the converter and a browser use: a frame of 10 ms or less is shown for 100 ms.
    const ms = browserFrameMs(Math.round((image.duration ?? 0) / 1000));
    starts.push(t); t += ms; ends.push(t);
    image.close();
  }
  d.close();
  return { starts, ends, width, height };
};

async function sourceFrame(bytes: ArrayBuffer, type: string, index: number, width: number, height: number): Promise<Uint8ClampedArray> {
  const d = new Decoder({ data: bytes, type });
  await d.tracks.ready; await d.completed;
  const { image } = await d.decode({ frameIndex: index, completeFramesOnly: true });
  const canvas = new OffscreenCanvas(width, height); const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = BACKGROUND; ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0); image.close(); d.close();
  return ctx.getImageData(0, 0, width, height).data;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A seek that gives up after `ms`, so that a file Chrome cannot decode fails the test instead of stopping it. */
const seekTo = (video: HTMLVideoElement, t: number, ms = 3000): Promise<boolean> => Promise.race([
  new Promise<boolean>((resolve) => { video.onseeked = () => resolve(!video.error); video.currentTime = t; }),
  wait(ms).then(() => false),
]);
const openVideo = (url: string): Promise<HTMLVideoElement> => new Promise((resolve, reject) => {
  const video = document.createElement('video');
  video.muted = true; video.preload = 'auto'; video.src = url;
  video.onloadeddata = () => resolve(video);
  video.onerror = () => reject(new Error(`the video does not play (${video.error?.code}: ${video.error?.message})`));
  setTimeout(() => reject(new Error('the video did not load within 8 s')), 8000);
});

const harness = {
  capability: () => conversionCapability(),
  /** Which encoder settings this Chrome accepts. */
  async supported(configs: VideoEncoderConfig[]) { return Promise.all(configs.map(async (c) => { try { return { codec: c.codec, bitrateMode: c.bitrateMode, latencyMode: c.latencyMode, supported: (await VideoEncoder.isConfigSupported(c)).supported }; } catch (e) { return { codec: c.codec, error: String(e) }; } })); },
  /** Makes a kept file (any video) playable by the other checks without converting it. */
  adopt(name: string) { (window as unknown as Record<string, string>)[`__url_${name}`] = URL.createObjectURL(files.get(name)!); },
  /** Plays the video in a loop for a while, as the show does, and reports errors, frames shown and frames dropped. */
  async loopTest(name: string, seconds: number) {
    const url = (window as unknown as Record<string, string>)[`__url_${name}`];
    let video: HTMLVideoElement;
    try { video = await openVideo(url); } catch (e) { return { ok: false, error: String((e as Error).message), loops: 0, shown: 0, dropped: 0 }; }
    video.loop = true;
    let loops = 0; let lastTime = 0;
    const counter = setInterval(() => { if (video.currentTime < lastTime - 0.3) loops += 1; lastTime = video.currentTime; }, 40);
    try { await video.play(); } catch (e) { clearInterval(counter); return { ok: false, error: `play failed: ${(e as Error).message}`, loops, shown: 0, dropped: 0 }; }
    await wait(seconds * 1000);
    clearInterval(counter);
    const quality = video.getVideoPlaybackQuality();
    const error = video.error ? video.error.message : null;
    const result = { ok: !error && !video.paused, error, loops, shown: quality.totalVideoFrames, dropped: quality.droppedVideoFrames, time: Math.round(video.currentTime * 100) / 100 };
    video.pause(); video.removeAttribute('src'); video.load();
    return result;
  },
  /** A fresh player per position: which frame times can be reached by seeking, and which cannot. */
  async seekScan(name: string, times: number[], reuse = false, pauseMs = 0) {
    const url = (window as unknown as Record<string, string>)[`__url_${name}`];
    const out: { t: number; ok: boolean; why?: string }[] = [];
    let shared: HTMLVideoElement | null = null;
    for (const t of times) {
      let video: HTMLVideoElement;
      try { video = reuse && shared ? shared : await openVideo(url); } catch (e) { out.push({ t, ok: false, why: String((e as Error).message) }); continue; }
      if (reuse) shared = video;
      const ok = await seekTo(video, t, 2500);
      out.push({ t: Math.round(t * 1000), ok, ...(ok ? {} : { why: video.error?.message ?? 'no answer' }) });
      if (!reuse) { video.removeAttribute('src'); video.load(); if (pauseMs) await wait(pauseMs); }
      else if (video.error) break;
    }
    shared?.removeAttribute('src');
    return out;
  },
  /** Plays from the start for a moment, then seeks to several places. Reports where it first fails. */
  async playTest(name: string) {
    const url = (window as unknown as Record<string, string>)[`__url_${name}`];
    const log: string[] = [];
    let video: HTMLVideoElement;
    try { video = await openVideo(url); } catch (e) { return { ok: false, log: [String((e as Error).message)] }; }
    try { await video.play(); await wait(700); log.push(`played to ${video.currentTime.toFixed(2)} s${video.error ? ` ERROR ${video.error.message}` : ''}`); video.pause(); } catch (e) { log.push(`play failed: ${(e as Error).message}`); }
    const duration = video.duration;
    for (const at of [0.1, duration * 0.25, duration * 0.5, duration * 0.9, 0]) {
      if (video.error) break;
      const arrived = await seekTo(video, Math.min(duration - 0.02, at));
      log.push(`seek to ${at.toFixed(2)}: ${arrived ? 'ok' : `FAILED${video.error ? ` (${video.error.message})` : ''}`}`);
      if (!arrived) break;
    }
    video.removeAttribute('src'); video.load();
    return { ok: !log.some((l) => /FAILED|ERROR|failed/.test(l)), log };
  },
  /** The file arrives through the page's own file chooser (Chrome reads it from disk), so large files never cross the test connection. */
  keep(name: string) {
    const input = document.getElementById('gif-file') as HTMLInputElement;
    files.set(name, input.files![0]);
    return input.files![0].size;
  },
  async convert(name: string, options: Record<string, unknown> = {}) {
    const file = files.get(name)!;
    const started = performance.now();
    let result: Converted;
    const progress = window as unknown as { __progress?: number; __stage?: string };
    progress.__progress = 0;
    try { result = await convertAnimation(file, { ...options, onProgress: (f) => { progress.__progress = f; } }); } catch (error) { return { error: { code: (error as { code?: string }).code ?? 'failed', message: (error as Error).message } }; }
    const { blob, ...numbers } = result;
    const url = URL.createObjectURL(blob);
    (window as unknown as Record<string, unknown>)[`__url_${name}`] = url;
    return { ok: true as const, ...numbers, outputBytes: blob.size, wallMs: Math.round(performance.now() - started) };
  },
  /** Plays the result back and compares chosen frames with what the GIF decodes to, over a known background colour. */
  async fidelity(name: string, samples = 6) {
    const file = files.get(name)!;
    const bytes = await file.arrayBuffer();
    const type = file.type || 'image/gif';
    const url = (window as unknown as Record<string, string>)[`__url_${name}`];
    const timing = await frameDelays(bytes, type);
    const video = await openVideo(url);
    const { width, height } = timing;
    const count = timing.starts.length;
    const picks = [...new Set(Array.from({ length: Math.min(samples, count) }, (_, i) => Math.round((i * (count - 1)) / Math.max(1, Math.min(samples, count) - 1))))];
    // The video is compared at its own size (it may be one pixel wider and taller than the picture): never scaled.
    const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight); const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const rows: { frame: number; at: number; mean: number; soft: number; worst: number }[] = [];
    for (const frame of picks) {
      const middle = (timing.starts[frame] + timing.ends[frame]) / 2 / 1000;
      if (!(await seekTo(video, middle))) { video.removeAttribute('src'); video.load(); throw new Error(`could not seek to frame ${frame} at ${Math.round(middle * 1000)} ms${video.error ? `: ${video.error.message}` : ''}`); }
      await new Promise<void>((resolve) => { const v = video as unknown as { requestVideoFrameCallback?: (cb: () => void) => void }; if (v.requestVideoFrameCallback) { v.requestVideoFrameCallback(() => resolve()); setTimeout(resolve, 400); } else setTimeout(resolve, 150); });
      ctx.fillStyle = BACKGROUND; ctx.fillRect(0, 0, video.videoWidth, video.videoHeight);
      ctx.drawImage(video, 0, 0);
      const got = ctx.getImageData(0, 0, width, height).data;
      const want = await sourceFrame(bytes, type, frame, width, height);
      let total = 0; let worst = 0; const n = width * height;
      for (let i = 0; i < got.length; i += 4) { const d = (Math.abs(got[i] - want[i]) + Math.abs(got[i + 1] - want[i + 1]) + Math.abs(got[i + 2] - want[i + 2])) / 3; total += d; if (d > worst) worst = d; }
      // The same comparison after both pictures are softened to a quarter of their size: fine colour noise (a GIF's
      // dithering, which 4:2:0 video cannot hold exactly) averages away, and what is left is real error in colour,
      // placement or brightness.
      const soften = (data: Uint8ClampedArray) => {
        const full = new OffscreenCanvas(width, height); full.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
        const small = new OffscreenCanvas(Math.max(1, width >> 2), Math.max(1, height >> 2)); const sctx = small.getContext('2d', { willReadFrequently: true })!;
        sctx.imageSmoothingQuality = 'high'; sctx.drawImage(full, 0, 0, small.width, small.height);
        return sctx.getImageData(0, 0, small.width, small.height).data;
      };
      const a = soften(got); const b = soften(want);
      let softTotal = 0; for (let i = 0; i < a.length; i += 4) softTotal += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
      rows.push({ frame, at: Math.round(middle * 1000), mean: Math.round((total / n) * 100) / 100, soft: Math.round((softTotal / (a.length / 4)) * 100) / 100, worst: Math.round(worst) });
    }
    // The loop point: the last instant of the first pass must show the last frame, and the video must report its length.
    const duration = video.duration;
    video.removeAttribute('src'); video.load();
    return { frames: count, rows, durationSec: Math.round(duration * 1000) / 1000, expectedLoopSec: timing.ends[count - 1] / 1000 };
  },
  scan: async (name: string) => { const f = files.get(name)!; return scanGif(new Uint8Array(await f.arrayBuffer())); },
  release(name: string) { const key = `__url_${name}`; const url = (window as unknown as Record<string, string>)[key]; if (url) URL.revokeObjectURL(url); files.delete(name); },
};
(window as unknown as { gifHarness: typeof harness }).gifHarness = harness;
