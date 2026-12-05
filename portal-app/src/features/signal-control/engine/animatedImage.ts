// Animated GIF, PNG and WebP pictures, decoded with the browser's own image decoder so that their speed can be set and
// the preview and the projector show the same frame. (An <img> element would run on a clock of its own in each window.)

export const MAX_ANIMATION_FRAMES = 600;
export const MAX_ANIMATION_SIDE = 2048;
/** A very short or missing frame delay is shown for this long, as browsers do. */
const MIN_FRAME_SEC = 0.02;
const DEFAULT_FRAME_SEC = 0.1;

type DecodedFrame = { image: VideoFrame };
type Decoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number; animated: boolean } | null };
  completed: Promise<void>;
  decode(options: { frameIndex: number }): Promise<DecodedFrame>;
  close(): void;
};
type DecoderClass = { new (init: { data: ArrayBuffer | ReadableStream<Uint8Array>; type: string }): Decoder; isTypeSupported(type: string): Promise<boolean> };
const decoderClass = (): DecoderClass | null => (globalThis as unknown as { ImageDecoder?: DecoderClass }).ImageDecoder ?? null;

export const animationSupported = (): boolean => decoderClass() !== null;

async function open(blob: Blob, mime: string): Promise<Decoder | null> {
  const Class = decoderClass();
  if (!Class || !(await Class.isTypeSupported(mime))) return null;
  // A large file is given to the decoder as a stream, so it is not also copied into a page-side buffer first.
  const decoder = new Class({ data: blob.size > 48 * 1024 * 1024 && typeof blob.stream === 'function' ? blob.stream() : await blob.arrayBuffer(), type: mime });
  await decoder.tracks.ready;
  await decoder.completed;
  return decoder;
}

export type AnimationInfo = { frames: number; width: number; height: number; durationSec: number; ends: number[] };

/**
 * Reads every frame once, one at a time, to learn the timing. With `live` it throws when the animation is too large to play
 * live; without it (importing) any size is measured, and the caller decides whether a video should be made for playing.
 */
async function measure(decoder: Decoder, live = true): Promise<AnimationInfo> {
  const frames = decoder.tracks.selectedTrack?.frameCount ?? 1;
  if (live && frames > MAX_ANIMATION_FRAMES) throw new Error(`The animation has ${frames} frames; the limit is ${MAX_ANIMATION_FRAMES}. Use a transparent WebM video for longer animations.`);
  const ends: number[] = [];
  let total = 0;
  let width = 0;
  let height = 0;
  for (let i = 0; i < frames; i += 1) {
    const { image } = await decoder.decode({ frameIndex: i });
    width = Math.max(width, image.displayWidth);
    height = Math.max(height, image.displayHeight);
    const seconds = (image.duration ?? 0) / 1e6;
    total += seconds >= MIN_FRAME_SEC ? seconds : DEFAULT_FRAME_SEC;
    ends.push(total);
    image.close();
    if (live && (width > MAX_ANIMATION_SIDE || height > MAX_ANIMATION_SIDE)) throw new Error(`The animation is ${width}×${height}; animations are limited to ${MAX_ANIMATION_SIDE} pixels a side.`);
  }
  return { frames, width, height, durationSec: total, ends };
}

/** Timing and size of an animated picture, or null when it is a still one. */
export async function inspectAnimation(blob: Blob, mime: string): Promise<AnimationInfo | null> {
  const decoder = await open(blob, mime);
  if (!decoder) return null;
  try {
    const track = decoder.tracks.selectedTrack;
    // Importing measures any size: a heavy animation is accepted, and a playable video is made from it for the layers.
    return track && track.animated && track.frameCount > 1 ? await measure(decoder, false) : null;
  } finally {
    decoder.close();
  }
}

export const frameIndexAt = (info: Pick<AnimationInfo, 'ends' | 'durationSec'>, timeSec: number): number => {
  const t = info.durationSec > 0 ? ((timeSec % info.durationSec) + info.durationSec) % info.durationSec : 0;
  const at = info.ends.findIndex((end) => t < end);
  return at < 0 ? info.ends.length - 1 : at;
};

/** One playing animation. `frameAt` never waits: it returns the newest decoded frame while the next one is prepared. */
export class AnimatedPicture {
  private decoder: Decoder | null = null;
  private info: AnimationInfo | null = null;
  private frame: VideoFrame | null = null;
  private shownIndex = -1;
  private busy = false;
  private closed = false;
  failed: string | null = null;
  /** One pass of the animation, once it has been measured (0 until then). */
  get durationSec(): number { return this.info?.durationSec ?? 0; }

  constructor(blob: Blob, mime: string) {
    void open(blob, mime).then(async (decoder) => {
      if (!decoder) throw new Error('This browser cannot play that animation.');
      if (this.closed) { decoder.close(); return; }
      this.decoder = decoder;
      this.info = await measure(decoder);
    }).catch((error: unknown) => { this.failed = error instanceof Error ? error.message : 'The animation could not be decoded.'; });
  }

  frameAt(timeSec: number): VideoFrame | null {
    if (!this.decoder || !this.info || this.closed) return this.frame;
    const wanted = frameIndexAt(this.info, timeSec);
    if (wanted !== this.shownIndex && !this.busy) {
      this.busy = true;
      void this.decoder.decode({ frameIndex: wanted }).then(({ image }) => {
        if (this.closed) { image.close(); return; }
        this.frame?.close();
        this.frame = image;
        this.shownIndex = wanted;
      }).catch(() => { this.failed = 'The animation could not be decoded.'; }).finally(() => { this.busy = false; });
    }
    return this.frame;
  }

  close(): void {
    this.closed = true;
    this.frame?.close();
    this.frame = null;
    this.decoder?.close();
    this.decoder = null;
  }
}
