// The off-air preview: the same renderer as the program, on its own clock and its own flash limiter. Nothing shown
// here reaches the program or the projector. Its optional test signal is made up and labelled as such.
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { newFlashGovernor, type AudioLevels } from '../lib/analysis';
import type { OverlayHost, OverlayItem } from '../lib/graphics';
import { EMPTY_OVERLAY_FRAME, newOverlayResolveMemory, resolveOverlayFrame, type OverlayFrame } from '../lib/overlayResolve';
import { referencedAssets } from '../lib/overlayAssets';
import { GraphicOverlays, overlaysToMount } from '../engine/GraphicOverlays';
import { OverlayRuntime } from '../engine/overlayRuntime';
import { testSignal } from '../engine/generatorDraw';
import { useShow } from './shared';

const HOSTS: OverlayHost[] = ['L1', 'L3', 'L4', 'L5'];

export function OverlayPreview({ items, background, useTestSignal }: { items: OverlayItem[]; background: string; useTestSignal: boolean }) {
  const { c, s } = useShow();
  const runtime = useMemo(() => new OverlayRuntime(), []);
  const frameRef = useRef<OverlayFrame>(EMPTY_OVERLAY_FRAME);
  const levelsRef: MutableRefObject<AudioLevels | null> = useRef(null);
  const [, setMountKey] = useState('');
  // The editor's overlays are never bypassed or limited: this is where they are looked at.
  const control = useMemo(() => ({ ...s.program.overlayControl, bypass: false, intensity: 1, maxGenerators: 12, maxVideos: 3 }), [s.program.overlayControl]);
  const mounted = overlaysToMount(items, control, frameRef.current);
  const live = useRef({ items, control, mounted, key: '', program: s.program, useTestSignal });
  live.current = { items, control, mounted, key: mounted.map((o) => o.id).join(' '), program: s.program, useTestSignal };

  const refs = JSON.stringify(referencedAssets(items));
  useEffect(() => { c.showOffAir(JSON.parse(refs)); return () => c.showOffAir([]); }, [c, refs]);

  useEffect(() => {
    const memory = newOverlayResolveMemory();
    const ledger = newFlashGovernor();
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const now = Date.now();
      const state = live.current;
      const levels = state.useTestSignal ? testSignal(now / 1000) : c.levels.current;
      levelsRef.current = levels;
      frameRef.current = resolveOverlayFrame({
        items: state.items, control: state.control, flashSafety: state.program.reactive.flashSafety, audioDepth: state.program.reactive.intensity, levels,
        bpm: state.program.bpm, beatAnchorMs: state.program.beatAnchorMs, manual: c.getSnapshot().overlayManual, fadeSec: 0.2, strobing: false, nowMs: now,
      }, memory, ledger);
      const wanted = overlaysToMount(state.items, state.control, frameRef.current);
      const key = wanted.map((o) => o.id).join(' ');
      if (key !== state.key) setMountKey(key);
      runtime.tick({ items: new Map(state.mounted.map((o) => [o.id, o])), frame: frameRef.current, control: state.control, levels, blackout: false, level: 0, layerOpacity: () => 1, nowMs: now });
    };
    frame = window.requestAnimationFrame(draw);
    return () => { window.cancelAnimationFrame(frame); runtime.destroy(); };
  }, [c, runtime]);

  return (
    <div className="sc-ovpreview" data-testid="overlay-preview">
      <div className="sc-stage" style={{ background }}>
        {HOSTS.map((host) => <GraphicOverlays key={host} mounted={mounted} host={host} layerHidden={false} runtime={runtime} artwork={c.overlayArtwork} />)}
      </div>
      <p className="sc-ovpreview__tag">OFF AIR{useTestSignal ? ' · TEST SIGNAL (not your audio)' : s.audio.state === 'on' ? ' · live audio' : ' · no audio input'}</p>
    </div>
  );
}
