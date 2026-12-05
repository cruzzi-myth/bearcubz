// Turns an animated or still picture into a WebM video, on this machine, one frame at a time. It runs inside a Web
// Worker (animationConvert.worker.ts) so that the workstation and the projector never wait for it.
//
//   - The original file is only ever READ. Nothing is uploaded.
//   - One decoded frame exists at a time: decode → paint → encode → release. The animation is never held decoded.
//   - Each frame keeps the length the file gave it, so variable frame delays survive exactly. The browser's own decoder
//     applies the file's frame disposal and blending, so what is encoded is what a browser would have shown.
//   - Size and shape are kept. An odd width or height gets one extra edge row or column (video needs even sizes).
//   - Transparency is kept as a second, alpha, video stream inside the file (the form Chrome plays). If the browser
//     cannot encode that, the conversion stops with a clear reason instead of silently flattening the picture.
//   - A short animation is repeated whole until the video is a couple of seconds long (the player needs at least one),
//     so it loops exactly as before.
import { MIME_OF, browserFrameMs, pngHasAlpha, scanGif, sniffImage, webpInfo, type ImageKind } from '../lib/imageSniff';
import { webmBlob, type WebmFrame } from '../lib/webmWriter';
import { ALPHA_FULL_RANGE, BT709_LIMITED, i420Size, rgbaToI420 } from '../lib/yuv';
import { SIZE_LIMITS, targetSize, type QualityProfile } from '../lib/mediaLimits';

/** Larger pictures are scaled down (aspect kept) to this, never refused. The Original profile still converts at the picture's own size up to MAX_SIDE_HARD. */
export const MAX_SIDE = 2048;
/** The encoder's limit for VP9 level 5.x here; beyond this the picture cannot be converted and the operator is told to reduce it. */
export const MAX_SIDE_HARD = 4096;
/** One frame at a time is decoded, so this is a time limit, not a memory one (about a minute of conversion per thousand frames at 1080p). */
export const MAX_FRAMES = 6000;
export const MAX_FILE_BYTES = SIZE_LIMITS['animated-gif'];
export const MIN_OUTPUT_SEC = 2;
export const STILL_SECONDS = 10;
const STILL_STEP_MS = 3000;
/** Frames in flight in an encoder before the loop waits. */
const MAX_QUEUE = 6;

export type ConvertErrorCode = 'unsupported' | 'unreadable' | 'too-large' | 'too-long' | 'no-alpha' | 'cancelled' | 'failed';
export class ConvertError extends Error {
  readonly code: ConvertErrorCode;
  constructor(code: ConvertErrorCode, message: string) { super(message); this.name = 'ConvertError'; this.code = code; }
}

/** Encoder choices. The defaults are what was found to play reliably in Chrome (see tests/signal-control/gif-convert.mjs). */
export type Tuning = {
  family?: 'vp9' | 'vp8';
  latencyMode?: 'quality' | 'realtime';
  bitrateMode?: 'constant' | 'variable' | 'quantizer';
  /** VP9 only, with bitrateMode 'quantizer': 0 (best) to 63. */
  quantizer?: number;
  /** The same for the transparency picture. */
  alphaQuantizer?: number;
  /** Bits per pixel per frame at 30 frames a second, when a bitrate is used. */
  bitsPerPixel?: number;
  /** A key frame every this many frames (1 = every frame). Seeking decodes forward from the nearest one. */
  keyInterval?: number;
};

export type ConvertOptions = {
  tuning?: Tuning;
  /**
   * Size, frame-rate and quality ceilings (see mediaLimits.ts). Without one the picture is converted at its own size (scaled
   * down only above MAX_SIDE), at every frame, at the default quantizer: the behaviour before profiles existed.
   */
  profile?: Pick<QualityProfile, 'maxSide' | 'maxFps' | 'quantizer' | 'keepAlpha'>;
  /** Seconds a still picture is held. */
  stillSeconds?: number;
  minSeconds?: number;
  /** Checked between frames. */
  cancelled?: () => boolean;
  onProgress?: (fraction: number) => void;
};

export type Converted = {
  blob: Blob;
  kind: ImageKind;
  /** The picture's size in the video (the source's, or scaled down by the profile). */
  width: number; height: number;
  /** The source's own size, and how many of its frames were dropped to meet a frame-rate ceiling (their time is kept). */
  sourceWidth: number; sourceHeight: number; droppedFrames: number;
  /** The size actually stored (even numbers). */
  codedWidth: number; codedHeight: number;
  frames: number;
  /** One pass of the animation, and how many passes fill the video. */
  loopSec: number; repeats: number; durationSec: number;
  sourceHadAlpha: boolean; hasAlpha: boolean;
  variableTiming: boolean;
  codec: string;
  /** Milliseconds spent, by part, and the most frames waiting at once, for the performance record. */
  timing: { totalMs: number; decodeMs: number; paintMs: number; encodeWaitMs: number; muxMs: number; peakQueue: number };
};

// ---------------------------------------------------------------- the browser's parts, typed only as far as needed
type DecodedImage = VideoFrame;
type Decoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number; animated: boolean } | null };
  completed: Promise<void>;
  decode(options: { frameIndex: number; completeFramesOnly?: boolean }): Promise<{ image: DecodedImage }>;
  close(): void;
};
type DecoderClass = { new (init: { data: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>; type: string; preferAnimation?: boolean }): Decoder; isTypeSupported(type: string): Promise<boolean> };
const decoderClass = (): DecoderClass | null => (globalThis as unknown as { ImageDecoder?: DecoderClass }).ImageDecoder ?? null;

/** The codec string for the picture's size: VP9 profile 0, the lowest level that holds it. */
export function vp9Codec(width: number, height: number): string {
  const samples = width * height;
  const level = samples <= 36_864 ? '10' : samples <= 73_728 ? '11' : samples <= 122_880 ? '20' : samples <= 245_760 ? '21' : samples <= 552_960 ? '30' : samples <= 983_040 ? '31' : samples <= 2_228_224 ? '40' : samples <= 2_359_296 ? '41' : '50';
  return `vp09.00.${level}.08`;
}

export type Capability = { ok: true; alpha: boolean; codec: 'vp9' } | { ok: false; reason: string };
/** What this browser can do, asked of the browser itself. */
export async function conversionCapability(): Promise<Capability> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!decoderClass() || typeof g.VideoEncoder !== 'function' || typeof g.VideoFrame !== 'function' || typeof g.OffscreenCanvas !== 'function') {
    return { ok: false, reason: 'This browser cannot convert animated pictures. Use Google Chrome, or add a ready-made MP4 or WebM instead.' };
  }
  if (!(await decoderClass()!.isTypeSupported('image/gif'))) return { ok: false, reason: 'This browser cannot read GIF files.' };
  const supported = await VideoEncoder.isConfigSupported({ codec: 'vp09.00.40.08', width: 1280, height: 720 }).catch(() => null);
  if (!supported?.supported) return { ok: false, reason: 'This browser has no VP9 video encoder, which the conversion needs. Use Google Chrome, or add a ready-made MP4 or WebM instead.' };
  return { ok: true, alpha: true, codec: 'vp9' };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Piece = { data: Uint8Array; key: boolean };
function makeEncoder(codec: string, width: number, height: number, bitrate: number, quantizer: number, tuning: Tuning, sink: Piece[], failure: { error: Error | null }, queue: { peak: number }) {
  const encoder = new VideoEncoder({
    output: (chunk) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); sink.push({ data, key: chunk.type === 'key' }); },
    error: (e) => { failure.error = e; },
  });
  // Constant quality by default: the picture's quality does not depend on how busy a frame happens to be.
  const bitrateMode = tuning.bitrateMode ?? 'quantizer';
  encoder.configure({ codec, width, height, bitrate, framerate: 30, latencyMode: tuning.latencyMode ?? 'quality', bitrateMode });
  return {
    encoder,
    async push(frame: VideoFrame, key: boolean) {
      while (encoder.encodeQueueSize > MAX_QUEUE && !failure.error) await sleep(0);
      queue.peak = Math.max(queue.peak, encoder.encodeQueueSize);
      encoder.encode(frame, { keyFrame: key, ...(bitrateMode === 'quantizer' && tuning.family !== 'vp8' ? { vp9: { quantizer } } : {}) } as VideoEncoderEncodeOptions);
      frame.close();
    },
  };
}

/** Measured on real GIFs: the error against the GIF is dominated by 4:2:0 colour and the GIF's own dithering, so quality
 *  barely moves with this, while size falls about 20% from 8 to 20. The transparency picture is finer so edges stay crisp. */
export const DEFAULT_QUANTIZER = 20;
export const DEFAULT_ALPHA_QUANTIZER = 8;

export async function convertAnimation(file: Blob, options: ConvertOptions = {}): Promise<Converted> {
  const started = performance.now();
  const timing = { totalMs: 0, decodeMs: 0, paintMs: 0, encodeWaitMs: 0, muxMs: 0, peakQueue: 0 };
  const cancelled = () => options.cancelled?.() ?? false;
  if (file.size > MAX_FILE_BYTES) throw new ConvertError('too-large', `The file is ${Math.round(file.size / 1048576)} MB; the limit is ${MAX_FILE_BYTES / 1048576} MB.`);
  // The whole file is read once to learn its header facts (GIF transparency and frame list live all through the file). For a
  // large file the decoder is then fed from the file itself as a stream, so this copy is released before decoding starts and
  // the file is never held twice.
  let bytes: Uint8Array | null = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) throw new ConvertError('unreadable', 'This is not a GIF, WebP, PNG or JPEG picture.');
  const capability = await conversionCapability();
  if (!capability.ok) throw new ConvertError('unsupported', capability.reason);

  // What the file says about itself, before anything is decoded.
  let sourceHadAlpha = false;
  let headerFrames = 1;
  if (kind === 'gif') {
    const info = scanGif(bytes);
    if (info.problem && !info.frames) throw new ConvertError('unreadable', `This GIF cannot be read (${info.problem}).`);
    sourceHadAlpha = info.transparent;
    headerFrames = info.frames;
    if (Math.max(info.width, info.height) > MAX_SIDE_HARD) throw new ConvertError('too-large', `The picture is ${info.width}×${info.height}; the most that can be converted is ${MAX_SIDE_HARD} pixels a side. Reduce it first, or export a WebM video.`);
  } else if (kind === 'png' || kind === 'apng') sourceHadAlpha = pngHasAlpha(bytes);
  else if (kind === 'webp') sourceHadAlpha = webpInfo(bytes).alpha;
  if (headerFrames > MAX_FRAMES) throw new ConvertError('too-long', `The animation has ${headerFrames} frames; the limit is ${MAX_FRAMES}. Nothing was cut. Export it as a video, or trim it.`);

  const decoderType = MIME_OF[kind] === 'image/apng' ? 'image/png' : MIME_OF[kind];
  const LARGE = 48 * 1024 * 1024;
  const decoder = new (decoderClass()!)(file.size > LARGE && typeof file.stream === 'function'
    ? { data: file.stream(), type: decoderType, preferAnimation: true }
    : { data: bytes, type: decoderType, preferAnimation: true });
  if (file.size > LARGE) bytes = null;
  const encoders: { encoder: VideoEncoder }[] = [];
  const failure = { error: null as Error | null };
  const queue = { peak: 0 };
  try {
    const damaged = (what: string) => new ConvertError('unreadable', `This picture is damaged or cut short and cannot be converted (${what}). Nothing was added.`);
    try { await decoder.tracks.ready; await decoder.completed; } catch (error) { throw damaged(error instanceof Error ? error.message : 'it would not open'); }
    const track = decoder.tracks.selectedTrack;
    const count = Math.max(1, track?.frameCount ?? 1);
    if (count > MAX_FRAMES) throw new ConvertError('too-long', `The animation has ${count} frames; the limit is ${MAX_FRAMES}. Nothing was cut. Export it as a video, or trim it.`);

    // The first frame fixes the size. Everything after it is painted into the same canvas.
    const first = await decoder.decode({ frameIndex: 0, completeFramesOnly: true }).then((r) => r.image, (error: unknown) => { throw damaged(error instanceof Error ? error.message : 'the first frame would not decode'); });
    const sourceWidth = first.displayWidth; const sourceHeight = first.displayHeight;
    if (Math.max(sourceWidth, sourceHeight) > MAX_SIDE_HARD) { first.close(); throw new ConvertError('too-large', `The picture is ${sourceWidth}×${sourceHeight}; the most that can be converted is ${MAX_SIDE_HARD} pixels a side. Reduce it first, or export a WebM video.`); }
    const profile = options.profile ?? { maxSide: MAX_SIDE, maxFps: 0, quantizer: DEFAULT_QUANTIZER, keepAlpha: true };
    // Aspect ratio is kept; a picture is never enlarged; sizes are made even (video needs it).
    const target = targetSize(sourceWidth, sourceHeight, profile);
    const scaled = target.scaled;
    const codedWidth = target.width; const codedHeight = target.height;
    const width = scaled ? codedWidth : sourceWidth; const height = scaled ? codedHeight : sourceHeight;
    const minGapMs = profile.maxFps ? 1000 / profile.maxFps : 0;
    if (!profile.keepAlpha) sourceHadAlpha = false;
    const tuning: Tuning = { ...(options.tuning ?? {}) };
    if (profile.quantizer && tuning.quantizer === undefined) tuning.quantizer = profile.quantizer;
    const codec = tuning.family === 'vp8' ? 'vp8' : vp9Codec(codedWidth, codedHeight);
    // Generous on purpose: flat-colour animation is cheap to encode, and a lossy edge on a cut-out picture shows.
    const bitrate = Math.round(codedWidth * codedHeight * 30 * (tuning.bitsPerPixel ?? 1.05));
    const canvas = new OffscreenCanvas(codedWidth, codedHeight);
    const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: true })!;

    const colourPieces: Piece[] = []; const alphaPieces: Piece[] = [];
    const colour = makeEncoder(codec, codedWidth, codedHeight, bitrate, tuning.quantizer ?? DEFAULT_QUANTIZER, tuning, colourPieces, failure, queue);
    encoders.push(colour);
    const alpha = sourceHadAlpha ? makeEncoder(codec, codedWidth, codedHeight, Math.round(bitrate * 0.6), tuning.alphaQuantizer ?? DEFAULT_ALPHA_QUANTIZER, tuning, alphaPieces, failure, queue) : null;
    if (alpha) encoders.push(alpha);

    // Reused for every frame: the colour picture with transparent areas turned to black, its YUV planes, and the alpha plane.
    const rgba = ctx.createImageData(codedWidth, codedHeight);
    const colourBuffer = new Uint8Array(i420Size(codedWidth, codedHeight));
    const planeY = new Uint8Array(codedWidth * codedHeight);
    const planeUV = new Uint8Array((codedWidth >> 1) * (codedHeight >> 1) * 2).fill(128);
    const alphaBuffer = new Uint8Array(planeY.length + planeUV.length);
    // The colour planes are made here, as BT.709 limited range, because a canvas would hand the encoder full range, which
    // Chrome's decoder was found to fail on after a seek or loop. The tag travels with each frame.
    const colourFrame = (pixels: Uint8ClampedArray | Uint8Array, timestamp: number, duration: number): VideoFrame => {
      rgbaToI420(pixels, codedWidth, codedHeight, colourBuffer);
      return new VideoFrame(colourBuffer, { format: 'I420', codedWidth, codedHeight, timestamp, duration, colorSpace: BT709_LIMITED });
    };

    const timeline: { startMs: number; durationMs: number }[] = [];
    let clockMs = 0;
    let dropped = 0;
    for (let index = 0; index < count; index += 1) {
      if (cancelled()) throw new ConvertError('cancelled', 'Cancelled.');
      if (failure.error) throw new ConvertError('failed', `The encoder stopped: ${failure.error.message}`);
      const t0 = performance.now();
      const image = index === 0 ? first : await decoder.decode({ frameIndex: index, completeFramesOnly: true }).then((r) => r.image, (error: unknown) => { throw damaged(`frame ${index + 1} of ${count}: ${error instanceof Error ? error.message : 'would not decode'}`); });
      timing.decodeMs += performance.now() - t0;
      // A browser shows a frame of 10 ms or less (or with no delay at all) for 100 ms; so does this.
      const durationMs = browserFrameMs(Math.round((image.duration ?? 0) / 1000));
      // A frame-rate ceiling drops frames that come too soon after the last kept one; the last kept frame is shown for the
      // dropped frame's time as well, so the animation's total length and loop point do not move.
      const lastKept = timeline[timeline.length - 1];
      if (minGapMs && lastKept && clockMs - lastKept.startMs < minGapMs - 1e-6) {
        image.close();
        lastKept.durationMs += durationMs; clockMs += durationMs; dropped += 1;
        options.onProgress?.((index + 1) / count);
        continue;
      }
      const t1 = performance.now();
      ctx.clearRect(0, 0, codedWidth, codedHeight);
      if (scaled) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(image, 0, 0, codedWidth, codedHeight); } else ctx.drawImage(image, 0, 0);
      image.close();
      // Odd sizes: repeat the last column and row, so that the extra edge is the picture's own edge.
      if (!scaled && codedWidth !== width) ctx.drawImage(canvas, width - 1, 0, 1, height, width, 0, 1, height);
      if (!scaled && codedHeight !== height) ctx.drawImage(canvas, 0, height - 1, codedWidth, 1, 0, height, codedWidth, 1);
      const timestamp = Math.round(clockMs * 1000);
      const duration = Math.round(durationMs * 1000);
      if (alpha) {
        const pixels = ctx.getImageData(0, 0, codedWidth, codedHeight).data;
        const out = rgba.data;
        for (let i = 0, p = 0; i < pixels.length; i += 4, p += 1) {
          const a = pixels[i + 3];
          // GIF transparency is on or off; anything partly see-through (WebP, PNG) keeps its own level.
          planeY[p] = a;
          out[i] = a ? pixels[i] : 0; out[i + 1] = a ? pixels[i + 1] : 0; out[i + 2] = a ? pixels[i + 2] : 0; out[i + 3] = 255;
        }
        alphaBuffer.set(planeY, 0); alphaBuffer.set(planeUV, planeY.length);
        timing.paintMs += performance.now() - t1;
        const t2 = performance.now();
        const key = timeline.length % (tuning.keyInterval ?? 60) === 0;
        await colour.push(colourFrame(rgba.data, timestamp, duration), key);
        // Full-range, planes as they are: the alpha value must reach the player unchanged.
        await alpha.push(new VideoFrame(alphaBuffer, { format: 'I420', codedWidth, codedHeight, timestamp, duration, colorSpace: ALPHA_FULL_RANGE }), key);
        timing.encodeWaitMs += performance.now() - t2;
      } else {
        const pixels = ctx.getImageData(0, 0, codedWidth, codedHeight).data;
        timing.paintMs += performance.now() - t1;
        const t2 = performance.now();
        await colour.push(colourFrame(pixels, timestamp, duration), timeline.length % (tuning.keyInterval ?? 60) === 0);
        timing.encodeWaitMs += performance.now() - t2;
      }
      timeline.push({ startMs: clockMs, durationMs });
      clockMs += durationMs;
      options.onProgress?.((index + 1) / count);
    }
    await colour.encoder.flush();
    if (alpha) await alpha.encoder.flush();
    if (failure.error) throw new ConvertError('failed', `The encoder stopped: ${failure.error.message}`);
    const kept = count - dropped;
    if (colourPieces.length !== kept || (alpha && alphaPieces.length !== kept)) throw new ConvertError('failed', `The encoder produced ${colourPieces.length} pictures for ${kept} frames.`);
    timing.peakQueue = queue.peak;

    // A still is held for a while: the one encoded picture is repeated once a second, so that the player has something to
    // play all the way through (a one-frame video "ends" at once). A short animation is repeated whole until the video
    // is long enough.
    const stillOnly = count === 1;
    const stillMs = Math.max(1000, Math.round((options.stillSeconds ?? STILL_SECONDS) * 1000));
    const loopMs = stillOnly ? Math.ceil(stillMs / 1000) * 1000 : clockMs;
    const wantMs = (options.minSeconds ?? MIN_OUTPUT_SEC) * 1000;
    const repeats = stillOnly ? 1 : Math.max(1, Math.min(200, Math.ceil(wantMs / loopMs)));
    const frames: WebmFrame[] = [];
    if (stillOnly) {
      // Every three seconds is enough for the player to run to the end; each copy is the same stored picture.
      for (let at = 0; at < loopMs; at += STILL_STEP_MS) frames.push({ timeMs: at, durationMs: Math.min(STILL_STEP_MS, loopMs - at), key: true, data: colourPieces[0].data, ...(alpha ? { alpha: alphaPieces[0].data } : {}) });
    } else {
      for (let r = 0; r < repeats; r += 1) {
        timeline.forEach((slot, i) => frames.push({ timeMs: r * loopMs + slot.startMs, durationMs: slot.durationMs, key: colourPieces[i].key, data: colourPieces[i].data, ...(alpha ? { alpha: alphaPieces[i].data } : {}) }));
      }
    }
    const t3 = performance.now();
    const blob = webmBlob({ codec: tuning.family === 'vp8' ? 'V_VP8' : 'V_VP9', width: codedWidth, height: codedHeight, alpha: Boolean(alpha) }, frames);
    timing.muxMs = performance.now() - t3;
    timing.totalMs = performance.now() - started;
    return {
      blob, kind, width, height, sourceWidth, sourceHeight, droppedFrames: dropped, codedWidth, codedHeight, frames: kept, loopSec: loopMs / 1000, repeats, durationSec: (loopMs * repeats) / 1000,
      sourceHadAlpha, hasAlpha: Boolean(alpha), variableTiming: new Set(timeline.map((t) => t.durationMs)).size > 1, codec, timing,
    };
  } catch (error) {
    if (error instanceof ConvertError) throw error;
    throw new ConvertError('failed', error instanceof Error ? error.message : 'The conversion failed.');
  } finally {
    for (const { encoder } of encoders) { try { if (encoder.state !== 'closed') encoder.close(); } catch { /* already closed */ } }
    decoder.close();
  }
}
