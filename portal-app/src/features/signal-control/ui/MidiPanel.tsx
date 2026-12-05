import { useState } from 'react';
import { CONTROL_MODE_LABELS, conflicts, type Binding, type ControlMode } from '../lib/midiMap';
import { MIDI_TARGETS, midiTarget, portLabel } from '../lib/midiTargets';
import { useShow } from './shared';

const MODES_FOR: Record<'continuous' | 'button', readonly ControlMode[]> = {
  continuous: ['absolute', 'relative-twos', 'relative-offset', 'relative-sign'],
  button: ['trigger', 'toggle', 'momentary'],
};

function BindingRow({ b }: { b: Binding }) {
  const { c } = useShow();
  const target = midiTarget(b.target);
  const modes = MODES_FOR[target?.kind ?? 'continuous'];
  return (
    <li className="sc-fx" data-testid={`midi-binding-${b.id}`} data-enabled={b.enabled ? 'yes' : 'no'}>
      <div className="sc-row">
        <label className="sc-field"><span>On</span><input type="checkbox" className="sc-switch" aria-label={`${b.label} mapping enabled`} checked={b.enabled} onChange={(e) => c.updateBinding(b.id, { enabled: e.target.checked })} /></label>
        <strong>{b.label}</strong>
        <span className="sc-hint">{portLabel(b.port)} · {b.kind} {b.number}{b.kind !== 'pitch' ? ` · channel ${b.channel + 1}` : ''}</span>
        <select className="sc-select" aria-label={`${b.label} control type`} value={b.mode} onChange={(e) => c.updateBinding(b.id, { mode: e.target.value as ControlMode })}>
          {modes.map((m) => <option key={m} value={m}>{CONTROL_MODE_LABELS[m]}</option>)}
        </select>
        {target?.kind === 'continuous' && <>
          <label className="sc-field"><span>Invert</span><input type="checkbox" className="sc-switch" aria-label={`${b.label} invert`} checked={b.invert} onChange={(e) => c.updateBinding(b.id, { invert: e.target.checked })} /></label>
          <label className="sc-field" title="Ignore the control until it reaches the value on screen, so a fader cannot make a jump"><span>Pickup</span><input type="checkbox" className="sc-switch" aria-label={`${b.label} pickup`} checked={b.pickup} onChange={(e) => c.updateBinding(b.id, { pickup: e.target.checked })} /></label>
        </>}
        <button type="button" className="sc-btn sc-btn--small" aria-label={`${b.label} remove mapping`} onClick={() => c.removeBinding(b.id)}>×</button>
      </div>
    </li>
  );
}

/** MIDI controllers, listen-only (Engine → MIDI). */
export function MidiPanel() {
  const { c, s } = useShow();
  const { midi } = s;
  const [target, setTarget] = useState(MIDI_TARGETS[0].id);
  const [mode, setMode] = useState<ControlMode>('absolute');
  const [note, setNote] = useState('');
  const info = midiTarget(target);
  const clashes = conflicts(midi.bindings);
  const groups = [...new Set(MIDI_TARGETS.map((t) => t.group))];
  const portNames = midi.ports.filter((p) => p.connected).map((p) => p.name);
  return (
    <div data-testid="midi-panel">
      <p className="sc-hint" data-testid="midi-promise">Signal Control only listens. It never sends anything to a controller, never asks for exclusive access, and never changes what djay Pro does with the same controller: the browser gives each program its own copy of the messages. Only the ports you switch on below are read.</p>
      <div className="sc-row">
        {midi.state === 'on'
          ? <button type="button" className="sc-btn sc-btn--small" data-testid="midi-disconnect" onClick={() => c.disconnectMidi()}>Disconnect MIDI</button>
          : <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="midi-connect" disabled={midi.state === 'requesting' || midi.state === 'unsupported'} onClick={() => void c.connectMidi()}>{midi.state === 'requesting' ? 'Waiting for permission…' : 'Connect MIDI'}</button>}
        <span className={`sc-status sc-status--${midi.state === 'on' ? 'green' : midi.state === 'error' || midi.state === 'denied' ? 'red' : 'grey'}`} data-testid="midi-state">{midi.state === 'on' ? `Connected · ${portNames.length} input${portNames.length === 1 ? '' : 's'}` : midi.state === 'unsupported' ? 'Not supported here' : midi.state === 'denied' ? 'Not allowed' : midi.state === 'requesting' ? 'Asking…' : midi.state === 'error' ? 'Error' : 'Not connected'}</span>
      </div>
      {midi.error && <p className="sc-hint sc-hint--warn" role="alert" data-testid="midi-error">{midi.error}</p>}
      {midi.state === 'on' && (
        <ul className="sc-fx__list" data-testid="midi-ports">
          {!midi.ports.length && <li className="sc-hint">No MIDI inputs found. Connect a controller and it appears here.</li>}
          {midi.ports.map((p) => (
            <li key={p.id} className="sc-fx" data-testid={`midi-port-${p.id}`}>
              <div className="sc-row">
                <label className="sc-field"><span>Listen</span><input type="checkbox" className="sc-switch" aria-label={`Listen to ${portLabel(p.name)}`} checked={p.enabled} disabled={!p.connected} onChange={(e) => c.setMidiPort(p.name, e.target.checked)} /></label>
                <strong>{portLabel(p.name)}</strong>
                <span className="sc-hint">{p.manufacturer ? `${p.manufacturer} · ` : ''}{p.connected ? 'connected' : 'unplugged'}{p.enabled ? ' · being read' : ' · ignored'}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="sc-hint" data-testid="midi-last">Last message: {midi.last ?? 'none yet'}</p>
      {midi.guard && <p className="sc-hint sc-hint--warn" role="status" data-testid="midi-guard">{midi.guard}</p>}

      <h3 className="sc-view__sub">MIDI Learn</h3>
      <div className="sc-row">
        <label className="sc-field"><span>Control</span>
          <select className="sc-select" aria-label="MIDI target" data-testid="midi-target" value={target} onChange={(e) => { const t = midiTarget(e.target.value); setTarget(e.target.value); if (t) setMode(MODES_FOR[t.kind][0]); }}>
            {groups.map((g) => <optgroup key={g} label={g}>{MIDI_TARGETS.filter((t) => t.group === g).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</optgroup>)}
          </select>
        </label>
        <label className="sc-field"><span>Type</span>
          <select className="sc-select" aria-label="MIDI control type" data-testid="midi-mode" value={mode} onChange={(e) => setMode(e.target.value as ControlMode)}>
            {MODES_FOR[info?.kind ?? 'continuous'].map((m) => <option key={m} value={m}>{CONTROL_MODE_LABELS[m]}</option>)}
          </select>
        </label>
        {midi.learn
          ? <button type="button" className="sc-btn sc-btn--small" data-testid="midi-learn-cancel" onClick={() => c.cancelLearn()}>Cancel</button>
          : <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="midi-learn" disabled={midi.state !== 'on' || !midi.enabledPorts.length} onClick={() => c.learnMidi(target, mode)}>Learn</button>}
      </div>
      {midi.learn && <p className="sc-hint" role="status" data-testid="midi-learning">Move or press the control you want for “{midi.learn.label}”. Only the ports you listen to are heard.</p>}
      {midi.state === 'on' && !midi.enabledPorts.length && <p className="sc-hint">Switch on at least one port above to use Learn.</p>}
      {info && /blackout|bypass/.test(info.id) && <p className="sc-hint">A critical control needs a deliberate gesture: hold it for a moment or press it twice, so a brushed button cannot black out the show.</p>}

      <h3 className="sc-view__sub">Mappings · {midi.bindings.length}</h3>
      {!midi.bindings.length && <p className="sc-hint" data-testid="midi-empty">No mappings yet. Choose a control above and press Learn.</p>}
      <ul className="sc-fx__list" data-testid="midi-bindings">{midi.bindings.map((b) => <BindingRow key={b.id} b={b} />)}</ul>
      {clashes.length > 0 && <p className="sc-hint sc-hint--warn" role="alert" data-testid="midi-conflicts">{clashes.length} pair{clashes.length === 1 ? '' : 's'} of mappings share the same control: both will act.</p>}
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="midi-export" disabled={!midi.bindings.length} onClick={() => { const url = URL.createObjectURL(new Blob([c.exportMidiProfile('Signal Control mapping')], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'signal-control-midi-mapping.json'; a.click(); URL.revokeObjectURL(url); }}>Export mappings</button>
        <label className="sc-btn sc-btn--small">Import mappings<input type="file" accept="application/json,.json" hidden data-testid="midi-import" onChange={async (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) setNote(c.importMidiProfile(await file.text(), midi.enabledPorts[0] ?? '').message); }} /></label>
        <button type="button" className="sc-btn sc-btn--small" data-testid="midi-clear" disabled={!midi.bindings.length} onClick={() => c.clearBindings()}>Remove all mappings</button>
      </div>
      <p className="sc-hint">An imported mapping is bound to the first port you listen to; change it by removing and learning again.</p>
      {note && <p className="sc-hint" role="status" data-testid="midi-note">{note}</p>}

      <h3 className="sc-view__sub">MIDI clock</h3>
      <p className="sc-hint" data-testid="midi-clock">{midi.clock ? `Clock from ${midi.clock.port}: ${midi.clock.bpm ?? '…'} BPM, ${midi.clock.running ? 'running' : 'stopped'}.` : 'No clock heard. Choose “MIDI clock” as the tempo source in the Sync Engine, and switch on the port that sends it.'} Many DJ controllers do not send a clock; djay Pro is not known to send one.</p>
    </div>
  );
}
