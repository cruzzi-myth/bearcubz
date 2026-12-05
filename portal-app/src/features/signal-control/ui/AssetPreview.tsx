// Look at a video before it goes anywhere near the program. It runs its own copy of the program's two-element player,
// so the loop is shown exactly as it will play, while the output carries on untouched.
import { useEffect, useRef, useState } from 'react';
import { VideoDeck, type DeckReport } from '../engine/videoDeck';
import { frameToThumbnail } from '../media/frameCapture';
import { DEFAULT_LOOP, variationThumbKey } from '../lib/assetLibrary';
import { effectiveOverlap } from '../lib/loopPlan';
import { formatClock } from '../lib/sequence';
import { Dialog, pad2, useShow } from './shared';
import { SOURCE_TEXT, megabytes } from './libraryShared';

export type PreviewTarget = { presetId: string; variationId: string | null };

export function AssetPreview({ target, onClose }: { target: PreviewTarget; onClose: () => void }) {
  const { c, s } = useShow();
  const { presetId, variationId } = target;
  const preset = c.preset(presetId);
  const entry = s.library.entries[presetId];
  const variation = variationId ? entry?.variations.find((v) => v.id === variationId) ?? null : null;
  const original = s.library.originals[presetId];
  const setting = variation?.loop ?? entry?.loop ?? DEFAULT_LOOP;
  const loop = c.resolveLoop(presetId, setting, Boolean(variation), true);
  const host = useRef<HTMLDivElement>(null);
  const deckRef = useRef<VideoDeck | null>(null);
  const [report, setReport] = useState<DeckReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(true);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    let address: { url: string; local: boolean } | null = null;
    let closed = false;
    let deck: VideoDeck | null = null;
    const timer = window.setInterval(() => { deck?.tick(); if (deck) setReport(deck.report()); }, 150);
    void c.assets.previewUrl(presetId, variationId).then(async (found) => {
      if (closed) { if (found?.local) URL.revokeObjectURL(found.url); return; }
      if (!found || !host.current) { setError('This video cannot be opened right now.'); return; }
      address = found;
      deck = new VideoDeck(host.current, async () => found.url, () => undefined);
      deckRef.current = deck;
      deck.configure({ loop: loop.loop, overlapSec: loop.overlapSec, nativeLoop: loop.nativeLoop });
      deck.setPlaying(true);
      if (!(await deck.show(presetId)) && !closed) setError(deck.report().error ?? 'This video cannot be played.');
    });
    return () => {
      closed = true;
      window.clearInterval(timer);
      deck?.destroy();
      deckRef.current = null;
      if (address?.local) URL.revokeObjectURL(address.url);
    };
    // The loop values are applied by the effect below; reopening the file for them would restart the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c, presetId, variationId]);

  useEffect(() => {
    deckRef.current?.configure({ loop: loop.loop, overlapSec: loop.overlapSec, nativeLoop: loop.nativeLoop });
  }, [loop.loop, loop.overlapSec, loop.nativeLoop]);

  const duration = report?.durationSec ?? 0;
  const overlap = loop.nativeLoop || !loop.loop ? 0 : effectiveOverlap(duration, loop.overlapSec);
  const capture = async (key: string, what: string) => {
    const element = deckRef.current?.element();
    if (!element) return;
    try {
      const frame = await frameToThumbnail(element);
      await c.assets.setThumbnail(key, frame.blob);
      setSaved(`Saved the frame at ${formatClock(element.currentTime)} as ${what}.`);
    } catch (failure) {
      setSaved(failure instanceof Error ? failure.message : 'The frame could not be captured.');
    }
  };
  const onAir = (entry?.activeId ?? null) === variationId;
  const title = `Preview · ${pad2(presetId)} ${preset?.name ?? ''} · ${variation ? variation.label : preset?.masterLabel ?? 'Original (automatic)'}`;
  const facts = variation
    ? [variation.fileName, `${formatClock(variation.durationSec)}`, `${variation.width}×${variation.height}`, megabytes(variation.bytes), SOURCE_TEXT[variation.source.kind]]
    : original?.kind === 'ready' ? [original.path ?? original.fileName ?? 'automatic original', formatClock(original.durationSec), `${original.width}×${original.height}`] : [];

  return (
    <Dialog title={title} onClose={onClose} wide>
      <div className="sc-preview sc-deck" ref={host} data-testid="asset-preview" data-status={report?.status ?? 'loading'} data-loops={report?.loopCount ?? 0} data-fading={report?.fading ? 'yes' : 'no'} />
      {error && <p className="sc-hint sc-hint--warn" role="alert">{error}</p>}
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" onClick={() => { deckRef.current?.setPlaying(!playing); setPlaying(!playing); }}>{playing ? 'Pause' : 'Play'}</button>
        <input type="range" className="sc-preview__scrub" aria-label="Preview position" min={0} max={duration || 1} step={0.1} value={Math.min(report?.timeSec ?? 0, duration || 1)} onChange={(e) => deckRef.current?.seek(Number(e.target.value))} />
        <span className="sc-hint">{formatClock(report?.timeSec ?? 0)} / {formatClock(duration)}</span>
        <button type="button" className="sc-btn sc-btn--small" disabled={!duration} onClick={() => { deckRef.current?.seek(Math.max(0, duration - overlap - 3)); deckRef.current?.setPlaying(true); setPlaying(true); }}>Jump to loop point</button>
      </div>
      <p className="sc-hint" data-testid="preview-loop">
        {!loop.loop ? 'Plays once and holds the last frame.' : loop.nativeLoop || overlap <= 0 ? 'Loops with a straight cut.' : `Loops with a ${overlap.toFixed(1)} s crossfade.`} The preview does not apply effects or layers, and the program output is not affected.
      </p>
      <p className="sc-hint">{facts.join(' · ')}</p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" disabled={!duration} onClick={() => void capture(presetId, 'the preset’s thumbnail')}>Use this frame as the preset thumbnail</button>
        {variationId && <button type="button" className="sc-btn sc-btn--small" disabled={!duration} onClick={() => void capture(variationThumbKey(variationId), 'this video’s thumbnail')}>…as this video’s thumbnail</button>}
        {!onAir && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={!duration} onClick={() => { void c.assets.activate(presetId, variationId).then((ok) => { if (ok) onClose(); }); }}>Use this video for the preset</button>}
      </div>
      {saved && <p className="sc-hint" role="status">{saved}</p>}
    </Dialog>
  );
}
