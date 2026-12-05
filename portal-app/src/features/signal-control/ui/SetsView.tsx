import { CUE_LIMITS, CUE_REACTIVE, TRANSITION_TYPES, formatClock, totalDurationSec, type Cue, type CueReactive, type TransitionType } from '../lib/sequence';
import { Icon, pad2, useShow } from './shared';
import { confirmAction } from './confirm';

const TRANSITION_LABEL: Record<TransitionType, string> = { crossfade: 'Crossfade', cut: 'Cut', dip: 'Fade through background' };
const REACTIVE_LABEL: Record<CueReactive, string> = { keep: 'Keep current', spectrum: 'Spectrum', waveform: 'Waveform', ring: 'Ring', particles: 'Particles' };
const ONE_HOUR = 3600;

function CueEditor({ cue, index, count }: { cue: Cue; index: number; count: number }) {
  const { c, s } = useShow();
  const live = s.sequence?.cueId === cue.id;
  const number = (key: 'bpm' | 'durationSec' | 'transitionSec', value: string) => { if (value !== '' && Number.isFinite(Number(value))) c.updateCue(cue.id, { [key]: Number(value) }); };
  // Number fields commit on blur / Enter, so a half-typed value is never clamped under the operator's fingers.
  const field = (key: 'bpm' | 'durationSec' | 'transitionSec', label: string, min: number, max: number) => (
    <label>{label}
      <input key={`${cue.id}-${key}-${cue[key]}`} className="sc-input" type="number" min={min} max={max} step={key === 'durationSec' ? 1 : 0.5} defaultValue={cue[key]}
        onBlur={(e) => number(key, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </label>
  );
  return (
    <li className={`sc-set__cue${live ? ' is-live' : ''}`} data-testid={`set-cue-${index}`}>
      <div className="sc-set__order">
        <strong>{String(index + 1).padStart(2, '0')}</strong>
        <button type="button" className="sc-btn sc-btn--icon" onClick={() => c.moveCue(index, index - 1)} disabled={index === 0} aria-label={`Move cue ${index + 1} up`}><Icon name="up" size={13} /></button>
        <button type="button" className="sc-btn sc-btn--icon" onClick={() => c.moveCue(index, index + 1)} disabled={index === count - 1} aria-label={`Move cue ${index + 1} down`}><Icon name="down" size={13} /></button>
      </div>
      <div className="sc-set__fields">
        <label className="sc-set__wide">Track / scene name<input className="sc-input" value={cue.label} maxLength={60} onChange={(e) => c.updateCue(cue.id, { label: e.target.value })} /></label>
        <label className="sc-set__wide">Visual preset
          <select className="sc-select" aria-label="Visual preset" value={cue.presetId} onChange={(e) => c.updateCue(cue.id, { presetId: e.target.value })}>
            {s.presets.map((p) => <option key={p.id} value={p.id}>{pad2(p.id)} {p.name}{s.library.availability[p.id]?.kind === 'ready' ? '' : ' (no video yet)'}</option>)}
          </select>
        </label>
        {field('bpm', 'BPM', 40, 240)}
        {field('durationSec', 'Duration (s)', CUE_LIMITS.minDuration, CUE_LIMITS.maxDuration)}
        <label>Transition
          <select className="sc-select" aria-label="Transition type" value={cue.transitionType} onChange={(e) => c.updateCue(cue.id, { transitionType: e.target.value as TransitionType })}>
            {TRANSITION_TYPES.map((t) => <option key={t} value={t}>{TRANSITION_LABEL[t]}</option>)}
          </select>
        </label>
        {field('transitionSec', 'Transition (s)', 0, CUE_LIMITS.maxTransition)}
        <label>Intensity
          <select className="sc-select" aria-label="Cue intensity" value={cue.intensity === null ? '' : String(cue.intensity)} onChange={(e) => c.updateCue(cue.id, { intensity: e.target.value === '' ? null : Number(e.target.value) })}>
            <option value="">Keep current</option>
            {[...new Set([0, 0.25, 0.4, 0.5, 0.65, 0.8, 1, ...(cue.intensity === null ? [] : [cue.intensity])])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{Math.round(v * 100)}%</option>)}
          </select>
        </label>
        <label>Reactive effect
          <select className="sc-select" aria-label="Reactive effect" value={cue.reactive} onChange={(e) => c.updateCue(cue.id, { reactive: e.target.value as CueReactive })}>
            {CUE_REACTIVE.map((r) => <option key={r} value={r}>{REACTIVE_LABEL[r]}</option>)}
          </select>
        </label>
      </div>
      <div className="sc-set__actions">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.triggerCue(cue.id)}>Go</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.duplicateCue(cue.id)}>Duplicate</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.removeCue(cue.id)}>Remove</button>
      </div>
    </li>
  );
}

export function SetsView() {
  const { c, s } = useShow();
  const total = totalDurationSec(s.set.cues);
  const download = () => {
    const url = URL.createObjectURL(new Blob([c.exportSet()], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${s.set.name.replace(/[^\w\- ]+/g, '').trim() || 'signal-control-set'}.signalset.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section className="sc-panel sc-view" aria-labelledby="sc-sets-h">
      <h2 id="sc-sets-h" className="sc-panel__title">Sets</h2>
      <div className="sc-row">
        <input className="sc-input sc-set__name" aria-label="Set name" value={s.set.name} maxLength={60} onChange={(e) => c.setSetMeta({ name: e.target.value })} />
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.saveSet()} data-testid="set-save">Save</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.duplicateSet()}>Duplicate set</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => { if (!s.set.cues.length) c.newSet(); else void confirmAction('Start a new empty set? Unsaved changes to this one are discarded.', 'Start new set').then((ok) => { if (ok) c.newSet(); }); }}>New</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={download} disabled={!s.set.cues.length}>Export file</button>
        <label className="sc-btn sc-btn--small sc-file">Import file<input type="file" accept=".json,application/json" data-testid="set-import" onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size < 1_000_000) void f.text().then((t) => c.importSet(t)); else if (f) c.notify('That file is too large to be a set.', 'error'); e.target.value = ''; }} /></label>
      </div>
      <div className="sc-row">
        <label className="sc-field"><span>Saved on this machine</span>
          <select className="sc-select" value="" onChange={(e) => { if (e.target.value) c.loadSet(e.target.value); }} data-testid="set-load">
            <option value="">{s.savedSetNames.length ? 'Load a saved set…' : 'None yet'}</option>
            {s.savedSetNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        {s.savedSetNames.includes(s.set.name) && <button type="button" className="sc-btn sc-btn--small" onClick={() => { const name = s.set.name; void confirmAction(`Delete the saved set “${name}”?`, 'Delete').then((ok) => { if (ok) c.deleteSavedSet(name); }); }}>Delete saved</button>}
        <label className="sc-field"><span>Loop set</span><input type="checkbox" className="sc-switch" checked={s.set.loop} onChange={(e) => c.setSetMeta({ loop: e.target.checked })} /></label>
      </div>
      <p className="sc-set__summary" data-testid="set-summary">
        {s.set.cues.length} cues · total {formatClock(total)} (min:sec){total >= ONE_HOUR ? ' · covers a one-hour performance' : total ? ` · ${formatClock(ONE_HOUR - total)} short of one hour` : ''}
      </p>
      <p className="sc-hint">Manual: press Go on any cue. Automatic: Start runs the list and locks manual preset selection. Hybrid: Start runs the list, and picking a preset takes over until you press Resume schedule. Play/Pause pauses the schedule too; Blackout always works.</p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.addCue()}><Icon name="plus" size={13} /> Add cue</button>
        {s.sequence ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.stopSequence()}>Stop sequence</button>
          : <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.startSequence()} disabled={!s.set.cues.length} aria-describedby="sc-sets-start-why">Start sequence</button>}
        <span id="sc-sets-start-why" className="sc-hint" role="status" data-testid="sets-start-why">{!s.set.cues.length ? 'Add a cue first.' : s.mode === 'manual' && !s.sequence ? 'Manual mode: cues run only when you press Go. Choose Automatic or Hybrid to run the set.' : ''}</span>
      </div>
      <ol className="sc-set">{s.set.cues.map((cue, i) => <CueEditor key={cue.id} cue={cue} index={i} count={s.set.cues.length} />)}</ol>
    </section>
  );
}
