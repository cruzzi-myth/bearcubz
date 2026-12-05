// Heavy animated pictures (many frames, large, or a big file) are not played live frame by frame. For the picture layers
// (overlays, atmospheres, backgrounds, foregrounds, branding, reactive visuals, transitions, cue assets) a transparent WebM
// is made from the picture once, on this computer, and that plays instead: smoother, lighter, and the same look, timing,
// loop and transparency. The original file is only read, never changed.
//
// The converter itself is registered by the show controller (it owns the conversion queue and the quality profile), so this
// module has no browser-wide state beyond that one function.
import { needsPlaybackCopy, type QualityProfile } from '../lib/mediaLimits';
import { inspectOverlayFile, type InspectedOverlay } from './overlayImport';

export type PlaybackConverter = (file: Blob, label: string, onProgress?: (fraction: number) => void) => Promise<{ blob: Blob; profile: QualityProfile | null; hasAlpha: boolean; sourceHadAlpha: boolean }>;
let converter: PlaybackConverter | null = null;
export function setPlaybackConverter(fn: PlaybackConverter | null): void { converter = fn; }
export const canMakePlaybackCopy = (): boolean => converter !== null;

export type Playable =
  | { ok: true; info: InspectedOverlay; converted: false }
  | { ok: true; info: InspectedOverlay; converted: true; profile: string; sourceHadAlpha: boolean; hasAlpha: boolean }
  | { ok: false; error: string };

/** The facts needsPlaybackCopy judges, from an inspected file. */
export const isHeavyAnimation = (info: Pick<InspectedOverlay, 'kind' | 'frames' | 'width' | 'height' | 'bytes'>): boolean =>
  needsPlaybackCopy({ animated: info.kind === 'animation', frames: info.frames, width: info.width, height: info.height, bytes: info.bytes });

/**
 * The file to store and play for an inspected overlay-type picture: the file itself when it plays well as it is, or a video
 * made from it when it is a heavy animation. Never returns a picture it knows will fail to play without saying so.
 */
export async function playable(info: InspectedOverlay, label: string, onProgress?: (fraction: number) => void): Promise<Playable> {
  if (!isHeavyAnimation(info)) return { ok: true, info, converted: false };
  if (!converter) return { ok: false, error: 'This animation is too heavy to play live, and this browser cannot convert it to video. Export it as a transparent WebM and import that.' };
  let made: Awaited<ReturnType<PlaybackConverter>>;
  try { made = await converter(info.blob, label, onProgress); } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'The conversion failed.' }; }
  const inspected = await inspectOverlayFile(made.blob);
  if (!inspected.ok) return { ok: false, error: `The converted video could not be read: ${inspected.error}` };
  return { ok: true, info: inspected.info, converted: true, profile: made.profile?.id ?? 'default', sourceHadAlpha: made.sourceHadAlpha, hasAlpha: made.hasAlpha };
}
