import { useEffect, useRef } from 'react';
import { isBlack } from '../lib/syncProtocol';
import { formatClock } from '../lib/sequence';
import type { StandbyMode } from '../lib/standby';
import { Dialog, Slider, pad2, useShow } from './shared';
import { OUTPUT_URL } from './Chrome';
import { canStartHelper, linkHelperShort } from './linkHelperText';
import { DeviceSetup } from './DeviceSetup';

export type DialogName = 'settings' | 'multiview' | 'djay' | null;

/** A second view of the live program picture drawn from the preview's own video element, so no extra decoder is used. */
function ProgramMirror() {
  const { stageBoxRef, s } = useShow();
  const ref = useRef<HTMLCanvasElement>(null);
  const blackoutRef = useRef(isBlack(s.program));
  blackoutRef.current = isBlack(s.program);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const ctx = ref.current?.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 640, 360);
      if (blackoutRef.current) return;
      const video = [...(stageBoxRef.current?.querySelectorAll('video') ?? [])].find((v) => v.style.zIndex === '2');
      if (video && video.readyState >= 2) ctx.drawImage(video, 0, 0, 640, 360);
      for (const layer of stageBoxRef.current?.querySelectorAll('canvas') ?? []) if (layer.width && layer.dataset.active !== 'off') ctx.drawImage(layer, 0, 0, 640, 360);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [stageBoxRef]);
  return <canvas ref={ref} width={640} height={360} className="sc-multiview__canvas" aria-label="Program mirror" />;
}

function Multiview({ onClose }: { onClose: () => void }) {
  const { c, s } = useShow();
  const liveIndex = s.set.cues.findIndex((cue) => cue.id === s.sequence?.cueId);
  const next = liveIndex >= 0 ? s.set.cues[(liveIndex + 1) % s.set.cues.length] : s.set.cues[0];
  const status = s.output.status;
  return (
    <Dialog title="Multiview" onClose={onClose} wide>
      <div className="sc-multiview">
        <figure><ProgramMirror /><figcaption>Program — live ({isBlack(s.program) ? 'blackout' : c.preset(s.program.presetId)?.name ?? 'no video'}) · video, effects and L3/L4; text branding and graphic overlays are not in this mirror</figcaption></figure>
        <figure>
          <div className="sc-multiview__still">{next && c.artworkUrl(next.presetId) && <img src={c.artworkUrl(next.presetId)!} alt="" />}</div>
          <figcaption>Next cue — still artwork {next ? `· ${pad2(next.presetId)} ${next.label || c.preset(next.presetId)?.name}` : '· no cues'}</figcaption>
        </figure>
        <figure className="sc-multiview__wide">
          <dl className="sc-multiview__stats">
            <dt>Projector</dt><dd>{s.output.state}</dd>
            <dt>Showing</dt><dd>{status && s.output.state === 'connected' ? `${c.preset(status.presetId)?.name ?? 'nothing'} at ${formatClock(status.timeSec)} (${status.status})` : '—'}</dd>
            <dt>Drift</dt><dd>{status && s.output.state === 'connected' && status.driftMs !== null ? `${status.driftMs} ms` : '—'}</dd>
            <dt>Surface</dt><dd>{status && s.output.state === 'connected' ? `${status.width}×${status.height}${status.fullscreen ? ', fullscreen' : ', windowed'} · dropped ${status.droppedFrames}/${status.totalFrames}` : '—'}</dd>
          </dl>
          <figcaption>Projector tile shows what the output window reports; it is not a video feed.</figcaption>
        </figure>
        <ol className="sc-multiview__cues">
          {s.set.cues.slice(0, 12).map((cue, i) => (
            <li key={cue.id} className={cue.id === s.sequence?.cueId ? 'is-live' : ''}>
              <button type="button" onClick={() => c.triggerCue(cue.id)}>{c.artworkUrl(cue.presetId) && <img src={c.artworkUrl(cue.presetId)!} alt="" />}<span>{i + 1}. {cue.label || c.preset(cue.presetId)?.shortName}</span></button>
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  );
}

function Djay({ onClose }: { onClose: () => void }) {
  const { c, s } = useShow(); const k = s.link;
  const src = s.tempoSource;
  const active = k.state === 'connected' && k.peers > 0 && k.tempo !== null;
  const headline = active ? 'Active Link session' : k.state === 'connected' ? 'Helper connected, no Link peers (waiting for djay Pro with Link on)' : k.state === 'lost' ? 'Link connection lost (reconnecting automatically)' : k.state === 'connecting' ? 'Connecting…' : k.state === 'refused' ? 'Connection refused' : 'Not connected';
  const helper = linkHelperShort(k.launcher);
  const tempoNow = src === 'link' ? (active ? 'Ableton Link (following djay Pro)' : 'Ableton Link selected, but no live Link tempo') : src === 'audio' ? 'Audio-reactive tempo estimate' : src === 'tap' ? 'Tap tempo' : src === 'midi' ? 'MIDI clock' : 'Manual BPM (fallback)';
  const pos = k.phase !== null ? `bar position: beat ${Math.floor(k.phase) + 1} of 4 (phase ${k.phase.toFixed(2)})` : '–';
  return (
    <Dialog title="djay Link" onClose={onClose}>
      <p className="sc-djay__status" data-testid="djay-status">Status: <strong>{headline}</strong></p>
      <dl className="sc-syncfeed" aria-label="djay Link status">
        <div><dt>Link helper</dt><dd data-testid="djay-helper">{helper}{k.restarts > 0 ? ` · restarted ${k.restarts}×` : ''}</dd></div>
        <div><dt>Browser connection</dt><dd data-testid="djay-conn">{k.state === 'connected' ? 'connected' : k.state === 'lost' ? 'lost, retrying' : k.state}{k.auto ? ' (automatic)' : ' (manual)'}</dd></div>
        <div><dt>Other Link participants</dt><dd>{k.peers}</dd></div>
        <div><dt>Live tempo</dt><dd data-testid="djay-bpm">{k.tempo !== null ? `${k.tempo.toFixed(2)} BPM` : '–'}</dd></div>
        <div><dt>Bar position</dt><dd>{pos}</dd></div>
        <div><dt>Tempo source in use</dt><dd data-testid="djay-source">{tempoNow}</dd></div>
        <div><dt>Last error</dt><dd data-testid="djay-error">{k.error ?? 'none'}</dd></div>
      </dl>
      <div className="sc-row">
        {canStartHelper(k) ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="djay-start-helper" onClick={() => c.startLinkHelper()}>Start Link Helper</button> : null}
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="djay-use-link" disabled={k.state !== 'connected'} onClick={() => c.setTempoSource('link')}>{src === 'link' ? 'Ableton Link is the tempo source' : 'Use Ableton Link as the tempo source'}</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="djay-retry" onClick={() => c.retryLink()}>Retry</button>
        {k.state !== 'off' ? <button type="button" className="sc-btn sc-btn--small" data-testid="djay-disconnect" onClick={() => c.disconnectLink()}>Disconnect</button> : null}
      </div>
      <p className="sc-hint">Read-only: Signal Control follows djay Pro’s tempo and bar position over Ableton Link. It never changes the DJ’s tempo or playback. If Link goes quiet the BPM holds and the source returns to manual. Manual port-and-token connection is under Performance → Sync Engine → Advanced.</p>
      <p className="sc-hint">Audio (bass, mids, highs, kicks) is separate: route djay Pro’s audio to an input on the Engine tab. Link gives timing, audio gives sound.</p>
      <DeviceSetup />
    </Dialog>
  );
}

function Settings({ onClose }: { onClose: () => void }) {
  const { c, s } = useShow();
  const brand = s.program.layers.find((l) => l.id === 'L5')!;
  const storage = s.metrics.storage;
  return (
    <Dialog title="Settings" onClose={onClose}>
      <h3>Safety</h3>
      <label className="sc-field"><span>Flash safety limiter</span><input type="checkbox" className="sc-switch" checked={s.program.reactive.flashSafety} onChange={(e) => c.setReactive({ flashSafety: e.target.checked })} /></label>
      <p className="sc-hint">Beat pulses never exceed 3 per second, even with the limiter off. With it on, brightness changes are also slowed and capped.</p>
      <h3>Playback</h3>
      <label className="sc-field"><span>Fill the frame (crops a few pixels)</span><input type="checkbox" className="sc-switch" aria-label="Fill the frame" checked={s.program.layers.find((l) => l.id === 'L2')!.config.fit === 'cover'} onChange={(e) => c.setLayerConfig('L2', { fit: e.target.checked ? 'cover' : 'contain' })} /></label>
      <p className="sc-hint">Off by default: the whole frame is shown, uncropped and unstretched (a 1934×1080 master leaves very thin black lines top and bottom).</p>
      <Slider label="Loop overlap" min={0} max={6} step={0.1} value={s.program.loopOverlapSec} onChange={(v) => c.setLoopOverlap(v)} format={(v) => (v ? `${v.toFixed(1)} s` : 'native loop')} />
      <label className="sc-field"><span>Next-cue preloading</span>
        <select className="sc-select" aria-label="Next-cue preloading" value={s.program.standby} onChange={(e) => c.setStandby(e.target.value as StandbyMode)}>
          <option value="three">Up to 3 video players per window</option>
          <option value="two">Up to 2 players per window</option>
          <option value="off">Off (load when taken)</option>
        </select>
      </label>
      <p className="sc-hint">A window uses one player for the picture on air, one to prepare its loop (and during a dissolve), and one for the next cue. With 2, the next cue waits while the loop needs the second player. If the picture on air drops frames while a next cue is held, the limit steps down for a while: to 2, then to no preloading. The projector and this preview each have their own players.</p>
      <h3>Branding (L5)</h3>
      <label className="sc-field"><span>Title text</span><input className="sc-input" maxLength={80} value={brand.config.text ?? ''} onChange={(e) => c.setLayerConfig('L5', { text: e.target.value })} /></label>
      <label className="sc-field"><span>Position</span>
        <select className="sc-select" value={brand.config.position} onChange={(e) => c.setLayerConfig('L5', { position: e.target.value as 'bottom-left' })}>
          <option value="bottom-left">Bottom left</option><option value="bottom-center">Bottom centre</option><option value="bottom-right">Bottom right</option><option value="top-right">Top right</option>
        </select>
      </label>
      <label className="sc-field"><span>Logo image</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) void c.setLogo(f); e.target.value = ''; }} /></label>
      {s.logoUrl && <button type="button" className="sc-btn sc-btn--small" onClick={() => void c.setLogo(null)}>Remove logo</button>}
      <h3>This machine</h3>
      <p className="sc-hint">{storage ? `Browser storage: ${(storage.usedBytes / 1e9).toFixed(2)} GB used of ${(storage.quotaBytes / 1e9).toFixed(1)} GB quota · ${storage.persisted ? 'protected from automatic eviction' : 'the browser may evict it if the disk runs low'}.` : 'Browser storage information is not available.'}</p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.resetLayers()}>Reset layers</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.closeOutput()} disabled={s.output.state === 'closed'}>Close projector window</button>
      </div>
      <h3>Keyboard</h3>
      <p className="sc-hint">Space play/pause · B blackout · X bypass effects · O bypass overlays · 1–8 quick overlays · ← / → previous/next · N take the next cue · Shift-click a preset to cue it next · T tap tempo · F fullscreen program. In the projector window: F fullscreen, B blackout.</p>
      <p className="sc-hint">Projector address: <code>{OUTPUT_URL}</code></p>
    </Dialog>
  );
}

export function Dialogs({ open, onClose }: { open: DialogName; onClose: () => void }) {
  if (open === 'multiview') return <Multiview onClose={onClose} />;
  if (open === 'djay') return <Djay onClose={onClose} />;
  if (open === 'settings') return <Settings onClose={onClose} />;
  return null;
}
