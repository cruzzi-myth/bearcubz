import { useEffect, useRef, useState } from 'react';
import { MOD_SOURCES, MOD_TARGETS, type ModSource, type ModTarget } from '../lib/analysis';
import { Scope, Slider, useShow } from './shared';
import { AudioInputStudio } from './AudioInputStudio';
import { NetworkAudioPanel } from './NetworkAudioPanel';
import { ModulationMatrix } from './ModulationMatrix';
import { MidiPanel } from './MidiPanel';
import { DirectorPanel } from './DirectorPanel';
import { ShowBuilderPanel } from './ShowBuilderPanel';
import { OutputPanel } from './OutputPanel';
import { FxRackPanel } from './FxRack';
import { AtmosphereStudio } from './AtmosphereStudio';
import { LooksPanel } from './LooksPanel';
import { OverlayPanel } from './OverlayPanel';

const SOURCE_LABEL: Record<ModSource, string> = { off: 'Off', sub: 'Sub-bass (20–60 Hz)', bass: 'Bass (60–250 Hz)', mid: 'Mid (0.25–4 kHz)', high: 'High (4–16 kHz)', level: 'Overall level', beat: 'Detected beat' };
const TABS = [['audio', 'Audio'], ['fx', 'FX Rack'], ['atmosphere', 'Atmosphere'], ['overlays', 'Overlays'], ['looks', 'Looks & Banks'], ['midi', 'MIDI'], ['director', 'Director'], ['shows', 'Shows'], ['output', 'Output'], ['diagnostics', 'Diagnostics']] as const;
type Tab = (typeof TABS)[number][0];
const METERS = [['sub', 'Sub'], ['bass', 'Bass'], ['mid', 'Mid'], ['high', 'High'], ['level', 'Level'], ['beat', 'Beat']] as const;

function Meters() {
  const { c } = useShow();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const levels = c.levels.current;
      ref.current?.querySelectorAll<HTMLElement>('[data-meter]').forEach((bar) => {
        const value = levels ? levels[bar.dataset.meter as 'bass'] : 0;
        bar.style.setProperty('--level', value.toFixed(3));
        bar.dataset.value = value.toFixed(3);
      });
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [c]);
  return <div ref={ref} className="sc-meters">{METERS.map(([key, label]) => <div key={key} className="sc-meter"><span className="sc-meter__bar" data-meter={key} /><span>{label}</span></div>)}</div>;
}

export function EngineView() {
  const { c, s } = useShow();
  const { audio, program, metrics, deck } = s;
  const live = c.preset(program.presetId);
  const own = Boolean(c.profileFor(program.presetId)?.reactive);
  const [tab, setTab] = useState<Tab>(() => { const kept = window.sessionStorage.getItem('sc5.engine-tab'); return TABS.some(([id]) => id === kept) ? (kept as Tab) : 'audio'; });
  const choose = (next: Tab) => { setTab(next); try { window.sessionStorage.setItem('sc5.engine-tab', next); } catch { /* a convenience only */ } };
  return (
    <section className="sc-panel sc-view" aria-labelledby="sc-engine-h">
      <h2 id="sc-engine-h" className="sc-panel__title">Audio-Reactive Engine</h2>
      <div className="sc-tabs" role="tablist" aria-label="Engine sections">
        {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className="sc-tabs__tab" data-testid={`engine-tab-${id}`} onClick={() => choose(id)}>{label}</button>)}
      </div>
      {tab === 'fx' && <FxRackPanel />}
      {tab === 'atmosphere' && <AtmosphereStudio />}
      {tab === 'looks' && <LooksPanel />}
      {tab === 'midi' && <MidiPanel />}
      {tab === 'director' && <DirectorPanel />}
      {tab === 'shows' && <ShowBuilderPanel />}
      {tab === 'output' && <OutputPanel />}
      {tab === 'overlays' && <OverlayPanel />}
      {tab === 'audio' && (<>
      <div className="sc-row">
        {audio.state === 'on' || audio.state === 'reconnecting'
          ? <button type="button" className="sc-btn sc-btn--small" onClick={() => c.stopAudio()} data-testid="audio-stop">Stop audio input</button>
          : <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.startAudio(audio.deviceId)} disabled={audio.state === 'requesting'} data-testid="audio-start">{audio.state === 'requesting' ? 'Waiting for permission…' : 'Allow & start audio input'}</button>}
        <label className="sc-field"><span>Input</span>
          <select className="sc-select" aria-label="Audio input" value={audio.deviceId} disabled={!audio.devices.length} onChange={(e) => void c.startAudio(e.target.value)}>
            {!audio.devices.length && <option value="">Start audio to list inputs</option>}
            {audio.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
        <span className={`sc-status sc-status--${audio.state === 'on' ? 'green' : audio.state === 'error' ? 'red' : audio.state === 'reconnecting' ? 'amber' : 'grey'}`} data-testid="audio-state">{audio.state === 'on' ? `LISTENING · ${audio.label}` : audio.state === 'reconnecting' ? 'RECONNECTING INPUT' : audio.state === 'error' ? 'INPUT ERROR' : 'NO AUDIO INPUT'}</span>
      </div>
      {audio.error && <p className="sc-hint sc-hint--warn" role="alert">{audio.error}</p>}
      <p className="sc-hint">Analysis only: the input is never played back, recorded or uploaded, and your DJ app’s output is not touched.</p>

      <AudioInputStudio />
      <NetworkAudioPanel />
      <Meters />
      <div className="sc-engine__scopes">
        <figure><Scope levelsRef={c.levels} kind="spectrum" label="Frequency spectrum" className="sc-engine__scope" /><figcaption>Frequency spectrum</figcaption></figure>
        <figure><Scope levelsRef={c.levels} kind="waveform" label="Waveform" className="sc-engine__scope" /><figcaption>Waveform</figcaption></figure>
      </div>
      <p className="sc-hint" data-testid="detected-bpm">Beat detection (estimate): {s.detectedBpm ? `≈ ${s.detectedBpm} BPM` : 'no steady beat detected'}</p>

      <div className="sc-engine__scope-for" data-testid="settings-scope">
        <p><strong>{own ? `Settings for ${live?.name} only` : 'Global settings'}</strong>{own ? ' — changes here are saved with this preset.' : ' — used by every preset without its own.'}</p>
        <label className="sc-field"><span>{live ? `Own settings for ${live.shortName}` : 'Own settings (no preset live)'}</span>
          <input type="checkbox" className="sc-switch" aria-label="Live preset uses its own reactive settings" checked={own} disabled={!live} onChange={(e) => { if (live) c.setPresetOwnReactive(live.id, e.target.checked); }} />
        </label>
      </div>
      <div className="sc-engine__sliders">
        <Slider label="Sensitivity" min={0.25} max={4} step={0.05} value={program.reactive.sensitivity} onChange={(v) => c.setReactive({ sensitivity: v })} format={(v) => `${v.toFixed(2)}×`} />
        <Slider label="Smoothing" min={0} max={0.95} step={0.01} value={program.reactive.smoothing} onChange={(v) => c.setReactive({ smoothing: v })} format={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="Reactive intensity" min={0} max={1} step={0.01} value={program.reactive.intensity} onChange={(v) => c.setReactive({ intensity: v })} format={(v) => `${Math.round(v * 100)}%`} />
      </div>
      <label className="sc-field"><span>Flash safety limiter (applies to every preset)</span><input type="checkbox" className="sc-switch" aria-label="Flash safety limiter" checked={program.reactive.flashSafety} onChange={(e) => c.setReactive({ flashSafety: e.target.checked })} /></label>

      <ModulationMatrix />
      <h3 className="sc-view__sub">Reactive routing</h3>
      <table className="sc-routing">
        <thead><tr><th>Drives</th><th>From</th><th>Amount</th></tr></thead>
        <tbody>
          {MOD_TARGETS.map((target) => {
            const route = program.routing[target.id as ModTarget];
            return (
              <tr key={target.id}>
                <th scope="row">{target.label}</th>
                <td>
                  <select className="sc-select" aria-label={`${target.label} source`} data-testid={`route-${target.id}`} value={route.source} onChange={(e) => c.setRouting(target.id, { source: e.target.value as ModSource })}>
                    {MOD_SOURCES.map((source) => <option key={source} value={source}>{SOURCE_LABEL[source]}</option>)}
                  </select>
                </td>
                <td><input type="range" min={0} max={1} step={0.05} value={route.amount} disabled={route.source === 'off'} aria-label={`${target.label} amount`} style={{ '--fill': `${route.amount * 100}%` } as React.CSSProperties} onChange={(e) => c.setRouting(target.id, { amount: Number(e.target.value) })} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="sc-hint">Everything else that moves with the music is assigned effect by effect on the FX Rack tab. “L3 particle movement” needs L3 set to “Particles”.</p>
      </>)}

      {tab === 'diagnostics' && (<>
      <h3 className="sc-view__sub">Performance log</h3>
      <div className="sc-row">
        {s.log.recording
          ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.stopLog()} data-testid="log-stop">Stop recording</button>
          : <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.startLog()} data-testid="log-start">Start recording</button>}
        <button type="button" className="sc-btn sc-btn--small" disabled={!s.log.samples.length} data-testid="log-export" onClick={() => { const url = URL.createObjectURL(new Blob([c.exportLog()], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = `signal-control-performance-${(s.log.startedAt ?? '').replace(/[:.]/g, '-')}.json`; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }}>Export log</button>
        <span className="sc-hint" data-testid="log-count">{s.log.recording ? 'Recording · ' : ''}{s.log.samples.length} samples · {s.log.events.length} events</span>
      </div>
      <p className="sc-hint">For rehearsals on the real rig: frame gaps and dropped frames in both windows, projector drift and visibility, audio state and interruptions, every 5 seconds. It stays on this machine unless you export it.</p>

      <h3 className="sc-view__sub">Measured performance (this window)</h3>
      <dl className="sc-perf" data-testid="performance">
        <dt>Interface frame rate</dt><dd>{metrics.uiFps ?? 'not measured'}{metrics.uiFps !== null && ' fps'}</dd>
        <dt>Video frames presented</dt><dd>{metrics.videoFps ?? 'not measured'}{metrics.videoFps !== null && ' fps'}</dd>
        <dt>Dropped / decoded frames</dt><dd>{metrics.droppedFrames} / {metrics.totalFrames}</dd>
        <dt>Video elements alive</dt><dd>{deck.elements}</dd>
        <dt>Loop passes completed</dt><dd>{deck.loopCount}</dd>
        <dt>Automatic recoveries</dt><dd>{deck.recoveries}</dd>
      </dl>
      </>)}
    </section>
  );
}
