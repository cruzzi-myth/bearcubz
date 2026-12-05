// Does this video actually load and seek in the browser's own player? A converted file is only accepted once it does.
// Found in testing: Chrome can fail to decode very flat animation encoded with long runs of predicted frames, even though
// other decoders accept it. Rather than guess which pictures are safe, every conversion is checked by playing it.

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Loads the video and seeks to several places. True only if the player gets to every one without an error. */
export async function verifyPlayable(blob: Blob, durationSec: number, limitMs = 4000): Promise<boolean> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  try {
    const loaded = await Promise.race([
      new Promise<boolean>((resolve) => { video.onloadeddata = () => resolve(true); video.onerror = () => resolve(false); video.src = url; }),
      wait(limitMs * 2).then(() => false),
    ]);
    if (!loaded || video.error || !(video.videoWidth > 0)) return false;
    const last = Math.max(0.05, (Number.isFinite(video.duration) ? video.duration : durationSec) - 0.05);
    for (const share of [0.05, 0.3, 0.6, 0.95]) {
      const arrived = await Promise.race([
        new Promise<boolean>((resolve) => { video.onseeked = () => resolve(!video.error); video.currentTime = Math.min(last, last * share); }),
        wait(limitMs).then(() => false),
      ]);
      if (!arrived || video.error) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    video.onloadeddata = null; video.onerror = null; video.onseeked = null;
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
