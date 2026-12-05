import { useEffect, useRef, useState } from 'react';
import { BPM_MAX, BPM_MIN, beatPosition } from '../lib/tempo';
import type { PerformanceMode } from '../lib/sequence';
import type { TempoSource } from '../engine/showController';
import { Slider, useShow } from './shared';
import { MediaSyncControls } from './MediaSyncControls';

const TICKS = 32;

/** One bar of the real tempo clock as 32 ticks (tall = downbeat and beats); the lit run sweeps with the playhead. */
function BeatMeter({ bpm, anchorMs, active }: { bpm: number; anchorMs: number; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const { beatInBar, phase } = beatPosition(Date.now(), anchorMs, bpm);
      const cells = ref.current?.children;
      if (!cells) return;
      const at = Math.min(TICKS - 1, Math.floor(((beatInBar + phase) / 4) * TICKS));
      for (let i = 0; i < cells.length; i += 1) cells[i].classList.toggle('is-on', active && i <= at && i > at - 3);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [bpm, anchorMs, active]);
  return <div ref={ref} className="sc-beats" aria-hidden="true">{Array.from({ length: TICKS }, (_, i) => <span key={i} />)}</div>;
}

const SOURCE_NAME: Record<TempoSource, string> = { manual: 'Manual BPM', tap: 'Tap tempo', audio: 'Audio-detected (estimate)', midi: 'MIDI clock', link: 'Ableton Link' };

/** Connection to the local Link helper: the port and token the launcher printed this time, and what the helper sees. */
function LinkConnection() {
  const { c, s } = useShow();
  const [port, setPort] = useState(() => { try { return window.sessionStorage.getItem('sc5.link-port') ?? ''; } catch { return ''; } });
  const [token, setToken] = useState('');
  const k = s.link;
  const statusText = k.state === 'off' ? 'not connected' : k.state === 'connecting' ? 'connecting…' : k.state === 'connected' ? (k.helper === 'stopped' ? 'bridge running, helper stopped' : k.policy === 'waiting' ? 'waiting for a Link session (nobody else is on Link yet)' : k.peers > 0 ? `in a Link session with ${k.peers} other participant${k.peers === 1 ? '' : 's'}` : 'joined, no one else yet') : k.state === 'lost' ? 'connection lost' : 'refused';
  return (
    <div data-testid="link-connection">
      <p className="sc-hint" data-testid="link-launcher">{k.launcher === 'running' ? 'The Link helper is started by the Signal Control launcher and connects by itself.' : k.launcher === 'starting' ? 'The launcher is starting the Link helper…' : k.launcher === 'not-installed' ? 'The Link helper is not installed in the launcher folder. Manual connection below still works if you run it yourself.' : k.launcher === 'absent' ? 'This copy is not served by the Signal Control launcher, so there is no automatic Link connection. Use the manual connection below.' : 'Looking for the Link helper…'}</p>
      <div className="sc-row">
        {k.state === 'lost' || k.state === 'refused' ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="link-retry" onClick={() => c.retryLink()}>Retry now</button> : null}
        {k.state === 'connected' || k.state === 'connecting' || k.state === 'lost'
          ? <button type="button" className="sc-btn sc-btn--small" data-testid="link-disconnect" onClick={() => c.disconnectLink()}>Disconnect</button>
          : <button type="button" className="sc-btn sc-btn--small" data-testid="link-auto-connect" onClick={() => c.retryLink()}>Connect automatically</button>}
      </div>
      <details data-testid="link-advanced"><summary>Advanced: connect by hand (port and token)</summary>
      <div className="sc-row">
        <label className="sc-field"><span>Link helper port</span><input className="sc-input" inputMode="numeric" aria-label="Link helper port" data-testid="link-port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} /></label>
        <label className="sc-field"><span>Token</span><input className="sc-input" type="password" autoComplete="off" aria-label="Link helper token" data-testid="link-token" value={token} onChange={(e) => setToken(e.target.value.trim())} /></label>
        <button type="button" className="sc-btn sc-btn--small" data-testid="link-connect" onClick={() => { try { window.sessionStorage.setItem('sc5.link-port', port); } catch { /* a convenience only */ } c.connectLink(Number(port), token); }}>Connect</button>
      </div>
      </details>
      <dl className="sc-syncfeed" aria-label="Ableton Link status">
        <div><dt>Link helper</dt><dd data-testid="link-state">{statusText}</dd></div>
        <div><dt>Link tempo and bar position</dt><dd data-testid="link-reading">{k.tempo !== null && k.phase !== null ? `${k.tempo.toFixed(2)} BPM · beat ${Math.floor(k.phase) + 1} of 4` : '–'}</dd></div>
        <div><dt>Network discovery</dt><dd data-testid="link-discovery">{k.discovery ?? '–'}</dd></div>
      </dl>
      {k.error && <p className="sc-hint sc-hint--warn" role="alert" data-testid="link-error">{k.error}</p>}
      <p className="sc-hint">The helper only reads Link: it cannot change the DJ’s tempo, start or stop playback. When the launcher runs it, it starts and stops with the launcher. Turn Link on in djay Pro.</p>
    </div>
  );
}

/** Which tempo source is in charge, how sure it is, and where in the bar the beat is. Collapsed by default. */
const PRIORITY_NAME: Record<string, string> = { link: 'Ableton Link', midi: 'MIDI clock', audio: 'Audio estimate', tap: 'Tap', manual: 'Manual' };
/** How the tempo source is chosen, how it falls back and returns, how the incoming tempo is read, and the latency offset (lib/timingPolicy.ts). */
function TimingControls() {
  const { c, s } = useShow();
  const t = s.timing; const prefs = t.prefs;
  const move = (i: number, d: -1 | 1) => { const order = [...prefs.order]; const j = i + d; if (j < 0 || j >= order.length) return; [order[i], order[j]] = [order[j], order[i]]; c.setTimingPrefs({ order }); };
  return (
    <div data-testid="timing-controls">
      <div className="sc-row">
        <label className="sc-field"><span>Source choice</span>
          <select aria-label="Automatic fallback and priority" data-testid="timing-mode" value={prefs.mode} onChange={(e) => c.setTimingPrefs({ mode: e.target.value as 'pinned' | 'auto' })}>
            <option value="pinned">The one I pick (falls back to manual if it goes quiet)</option><option value="auto">Automatic: best live source in the order below</option>
          </select></label>
        <label className="sc-field"><span>Return by itself</span><input type="checkbox" aria-label="Return to the source by itself" data-testid="timing-rejoin" checked={prefs.rejoin} onChange={(e) => c.setTimingPrefs({ rejoin: e.target.checked })} /></label>
        <label className="sc-field"><span>Read the tempo as</span>
          <select aria-label="Read the tempo as" data-testid="timing-interpret" value={prefs.interpret} onChange={(e) => c.setTimingPrefs({ interpret: e.target.value as 'normal' | 'half' | 'double' })}>
            <option value="normal">as it is</option><option value="half">half time (÷ 2)</option><option value="double">double time (× 2)</option>
          </select></label>
        <label className="sc-field"><span>Latency (ms, + leads)</span><input type="number" aria-label="Timing latency in milliseconds" data-testid="timing-latency" min={-500} max={500} step={5} value={prefs.latencyMs} onChange={(e) => c.setTimingPrefs({ latencyMs: Number(e.target.value) || 0 })} /></label>
      </div>
      <ol className="sc-list" data-testid="timing-order" aria-label="Source priority, best first">
        {prefs.order.map((src, i) => (
          <li key={src} className="sc-row"><span>{i + 1}. {PRIORITY_NAME[src]}</span>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Move ${PRIORITY_NAME[src]} up`} disabled={i === 0} onClick={() => move(i, -1)}>Up</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Move ${PRIORITY_NAME[src]} down`} disabled={i === prefs.order.length - 1} onClick={() => move(i, 1)}>Down</button>
          </li>))}
      </ol>
      <p className="sc-hint" data-testid="timing-reason">{t.reason ? `Last automatic change: ${t.reason}.` : 'No automatic change yet.'}{t.phrase ? ` Link phrase ${t.phrase.phrase + 1}, bar ${t.phrase.barInPhrase + 1} of 4.` : ''} Latency moves the beat line for Link and MIDI clock (the projector and the network add delay). A phrase is counted from Link’s own beat count when Link is the source, otherwise from the beat anchor.</p>
    </div>
  );
}

function TempoStatus() {
  const { c, s } = useShow();
  const { program } = s;
  const pos = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const p = beatPosition(Date.now(), program.beatAnchorMs, program.bpm);
      if (pos.current) pos.current.textContent = `beat ${p.beatInBar + 1} of 4 · ${Math.round(p.phase * 100)}% through the beat`;
    }, 120);
    return () => window.clearInterval(timer);
  }, [program.beatAnchorMs, program.bpm]);
  const source = s.tempoSource;
  const feature = c.features.current;
  const confidence = source === 'manual' ? 'set by you (certain)' : source === 'tap' ? (s.tapCount >= 4 ? 'good (4 or more taps)' : 'low (tap a few more times)') : source === 'audio' ? (feature?.tempo.bpm ? `${Math.round(feature.tempo.confidence * 100)}% (an estimate)` : 'none yet (no steady beat heard)') : source === 'link' ? (s.link.peers > 0 && s.link.tempo !== null ? 'high (Link’s own clock, measured against the DJ’s program)' : 'waiting for Link') : s.midi.clock?.running ? 'high (a steady clock is arriving)' : 'waiting for a clock';
  const connection = source === 'manual' ? 'always available' : source === 'tap' ? 'always available' : source === 'audio' ? (s.audio.state === 'on' ? (s.audioInput.test ? 'listening to the SIMULATED test signal' : 'listening') : 'no audio input running') : source === 'link' ? (s.link.state === 'connected' ? (s.link.peers > 0 ? `receiving from ${s.link.peers} other Link participant${s.link.peers === 1 ? '' : 's'}` : 'helper connected, no Link session') : 'helper not connected') : s.midi.state !== 'on' ? 'MIDI not connected' : s.midi.clock?.running ? `receiving from ${s.midi.clock.port}` : 'connected, no clock yet';
  return (
    <div data-testid="tempo-status">
      <dl className="sc-syncfeed" aria-label="Tempo status">
        <div><dt>Active source</dt><dd data-testid="tempo-source-name">{SOURCE_NAME[source]}</dd></div>
        <div><dt>Connection</dt><dd data-testid="tempo-connection">{connection}</dd></div>
        <div><dt>BPM</dt><dd data-testid="tempo-bpm">{program.bpm.toFixed(1)}</dd></div>
        <div><dt>Bar position</dt><dd ref={pos} data-testid="tempo-position">–</dd></div>
        <div><dt>Timing confidence</dt><dd data-testid="tempo-confidence">{confidence}</dd></div>
        <div><dt>Downbeat</dt><dd data-testid="tempo-downbeat">{source === 'audio' && feature?.downbeat.anchorMs ? `estimated (${Math.round(feature.downbeat.confidence * 100)}%)` : 'set by you: press Downbeat on the beat'}</dd></div>
        <div><dt>If this source is lost</dt><dd>The tempo holds at its last BPM and becomes manual after a few seconds; the show keeps going, and the source is taken up again by itself when it is back and steady (see below).</dd></div>
      </dl>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="tempo-half" onClick={() => c.setBpm(Math.max(BPM_MIN, program.bpm / 2), 'manual')}>Half time</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="tempo-double" onClick={() => c.setBpm(Math.min(BPM_MAX, program.bpm * 2), 'manual')}>Double time</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="tempo-manual" disabled={source === 'manual'} onClick={() => c.setTempoSource('manual')}>Take over manually</button>
      </div>
      <TimingControls />
      <LinkConnection />
      <p className="sc-hint">Not available: djay Pro track names, deck state or waveforms. Ableton Link gives tempo and bar position only.</p>
    </div>
  );
}

export function SyncEnginePanel() {
  const { c, s } = useShow();
  const { program } = s;
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const value = Number(draft);
    if (draft !== null && Number.isFinite(value) && value >= BPM_MIN && value <= BPM_MAX) c.setBpm(value);
    setDraft(null);
  };
  return (
    <section className="sc-panel sc-sync" aria-labelledby="sc-sync-h">
      <h2 id="sc-sync-h" className="sc-panel__title">Sync Engine</h2>
      <div className="sc-sync__bpm">
        <input className="sc-sync__value" inputMode="decimal" aria-label="BPM (manual)" data-testid="bpm-input"
          value={draft ?? String(program.bpm)} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setDraft(null); }} />
        <span className="sc-sync__unit">BPM</span>
        <BeatMeter bpm={program.bpm} anchorMs={program.beatAnchorMs} active={program.playing} />
      </div>
      <div className="sc-sync__tap">
        <button type="button" className="sc-btn" onClick={() => c.tap()} title="Tap tempo (T)" data-testid="tap">Tap{s.tempoSource === 'tap' && s.tapCount > 0 ? ` · ${s.tapCount}` : ''}</button>
        <button type="button" className="sc-btn" onClick={() => c.resyncBeat()} title="Make now the downbeat">Downbeat</button>
      </div>
      <label className="sc-field">
        <span>Tempo Source</span>
        <select className="sc-select" aria-label="Tempo source" value={s.tempoSource} onChange={(e) => c.setTempoSource(e.target.value as TempoSource)}>
          <option value="manual">Manual</option>
          <option value="tap">Tap tempo</option>
          <option value="audio">Audio (estimate)</option>
          <option value="link" disabled={s.link.state !== 'connected'}>{s.link.state === 'connected' ? 'Ableton Link (djay Pro)' : 'Ableton Link (connect the helper in Tempo status)'}</option>
          <option value="midi" disabled={s.midi.state !== 'on'}>{s.midi.state === 'on' ? 'MIDI clock' : 'MIDI clock (connect MIDI in Engine → MIDI)'}</option>
        </select>
      </label>
      {s.tempoSource === 'audio' && <p className="sc-hint">{s.detectedBpm ? `Detected ≈ ${s.detectedBpm} BPM` : 'Listening for a steady beat…'}</p>}
      <label className="sc-field">
        <span>Beat Sync</span>
        <input type="checkbox" className="sc-switch" checked={program.beatSync} onChange={(e) => c.setBeatSync(e.target.checked)} />
      </label>
      {/* Collapsed by default, so the Sync Engine keeps the size it had (an extra row here clipped the panel at 1920×1080). */}
      <details className="sc-ovgroup" data-testid="media-tempo-sync">
        <summary data-testid="media-tempo-sync-summary">Tempo status and media sync · {program.bpm.toFixed(0)} BPM · {(program.mediaSync?.mode ?? 'free') === 'free' ? 'sync off' : 'sync on'}</summary>
        <TempoStatus />
        <p className="sc-hint" data-testid="sync-effect-note">Beat Sync (above) times <strong>effects</strong>, cues and look changes to the beat.</p>
        <p className="sc-hint">Changes how fast <strong>pictures and video play</strong> with the tempo above. Off by default: every animation plays at its own speed until you switch this on.</p>
        <label className="sc-field">
          <span>Synchronise all compatible animations</span>
          <input type="checkbox" className="sc-switch" aria-label="Synchronise all compatible animations" data-testid="media-sync-all" checked={(program.mediaSync?.mode ?? 'free') !== 'free'} onChange={(e) => c.setMediaSync(e.target.checked ? { ...(program.mediaSync ?? {}), mode: program.mediaSync?.mode && program.mediaSync.mode !== 'free' ? program.mediaSync.mode : 'bar' } : { ...(program.mediaSync ?? {}), mode: 'free' })} />
        </label>
        <p className="sc-hint" data-testid="media-sync-source">Tempo from: {s.tempoSource === 'manual' ? 'the BPM you set' : s.tempoSource === 'tap' ? 'your taps' : s.tempoSource === 'audio' ? `the audio (an estimate${s.detectedBpm ? `, about ${s.detectedBpm} BPM` : ', still listening'})` : s.tempoSource}. Confidence: {s.tempoSource === 'audio' ? (s.detectedBpm ? 'medium' : 'low') : 'set by you'}.</p>
        <MediaSyncControls scope="global" level={program.mediaSync} onChange={(next) => c.setMediaSync(next)} kind="video" testId="media-sync-global" view={s.mediaSyncView} />
      </details>
      <Slider label="Crossfade" min={0} max={12} step={0.5} value={s.crossfadeSec} onChange={(v) => c.setTransitionDefaults({ crossfadeSec: v })} format={(v) => `${v.toFixed(1)} s`} />
      <Slider label="Scene Duration" min={5} max={600} step={5} value={s.sceneDurationSec} onChange={(v) => c.setTransitionDefaults({ sceneDurationSec: v })} format={(v) => `${v} s`} />
      <Slider label="Intensity" min={0} max={1} step={0.01} value={program.intensity} onChange={(v) => c.setIntensity(v)} format={(v) => `${Math.round(v * 100)} %`} />
      <label className="sc-field">
        <span>Performance Mode</span>
        <select className="sc-select" aria-label="Performance mode" value={s.mode} onChange={(e) => c.setMode(e.target.value as PerformanceMode)} data-testid="mode">
          <option value="manual">Manual</option>
          <option value="sequence">Automatic</option>
          <option value="hybrid">Hybrid</option>
        </select>
      </label>
    </section>
  );
}
