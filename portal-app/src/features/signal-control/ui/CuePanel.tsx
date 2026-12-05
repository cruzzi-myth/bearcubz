import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatClock, totalDurationSec } from '../lib/sequence';
import { Icon, PresetArt, pad2, useShow } from './shared';
import { CUE_TEXT } from './NextCue';

/** The compact cue list under the program. The full editor lives on the Sets tab. */
export function CuePanel() {
  const { c, s } = useShow();
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const running = s.sequence !== null;
  return (
    <section className="sc-panel sc-cues" aria-labelledby="sc-cues-h">
      <header className="sc-cues__head">
        <h2 id="sc-cues-h" className="sc-panel__title">Set Cue Manager</h2>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.addCue()} title="Add a cue for the highlighted preset"><Icon name="plus" size={13} /> Add</button>
        <label className="sc-btn sc-btn--small sc-cues__load">
          <Icon name="load" size={13} /> Load
          <select aria-label="Load saved set" value="" onChange={(e) => { if (e.target.value) c.loadSet(e.target.value); }} disabled={!s.savedSetNames.length}>
            <option value="">{s.savedSetNames.length ? 'Choose a saved set' : 'No saved sets'}</option>
            {s.savedSetNames.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.saveSet()}><Icon name="save" size={13} /> Save</button>
        {running
          ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.stopSequence()} data-testid="sequence-stop">Stop</button>
          : <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.startSequence()} disabled={!s.set.cues.length} aria-describedby="sc-start-why" title={s.mode === 'manual' ? 'Manual mode: cues run only when you press Go. Choose Automatic or Hybrid to run the set.' : 'Start the set'} data-testid="sequence-start">Start</button>}
        {/* Start used to be greyed out in Manual with only a tooltip. It now says why, in plain sight, and clicking it explains too. */}
        <span id="sc-start-why" className="sc-hint" role="status" data-testid="sequence-start-why">{!s.set.cues.length ? 'Add a cue first.' : s.mode === 'manual' && !running ? 'Manual mode: cues run only when you press Go. Choose Automatic or Hybrid to run the set.' : ''}</span>
        {s.override && <button type="button" className="sc-btn sc-btn--small sc-btn--warn" onClick={() => c.releaseOverride()}>Resume schedule</button>}
      </header>
      <div className="sc-cues__scroll">
        <table className="sc-cues__table">
          <thead><tr><th>#</th><th>Track / Scene</th><th>BPM</th><th>Duration</th><th>Transition</th><th><span className="sp-sr-only">Reorder</span></th></tr></thead>
          <tbody>
            {s.set.cues.map((cue, index) => {
              const live = s.sequence?.cueId === cue.id;
              const ready = s.library.availability[cue.presetId]?.kind === 'ready';
              return (
                <tr key={cue.id} className={live ? 'is-live' : ''} draggable onDragStart={() => setDragFrom(index)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragFrom !== null) c.moveCue(dragFrom, index); setDragFrom(null); }} data-testid={`cue-row-${index}`}>
                  <td>{String(index + 1).padStart(2, '0')}</td>
                  <td>
                    <button type="button" className="sc-cues__go" onClick={() => c.triggerCue(cue.id)} title="Trigger this cue now">
                      <span className="sc-cues__thumb"><PresetArt presetId={cue.presetId} /></span>
                      <span className="sc-cues__label">{cue.label || c.preset(cue.presetId)?.shortName || pad2(cue.presetId)}</span>
                      {!ready && <span className="sc-tag">no video</span>}
                      {s.upNext?.target.source === 'set' && s.upNext.target.cueId === cue.id && <span className={`sc-tag sc-tag--next sc-tag--next-${s.upNext.state}`} data-testid="cue-next-tag">next · {CUE_TEXT[s.upNext.state].toLowerCase()}</span>}
                    </button>
                  </td>
                  <td>{cue.bpm}</td>
                  <td>{live && s.sequence ? `−${formatClock(cue.durationSec - s.sequence.elapsedSec)}` : formatClock(cue.durationSec)}</td>
                  <td>{cue.transitionType === 'cut' ? 'Cut' : `${cue.transitionSec.toFixed(1)} s${cue.transitionType === 'dip' ? ' dip' : ''}`}</td>
                  <td className="sc-cues__actions">
                    <span className="sc-cues__drag" title="Drag to reorder"><Icon name="drag" size={13} /></span>
                    <button type="button" onClick={() => c.removeCue(cue.id)} aria-label={`Remove cue ${index + 1}`}><Icon name="close" size={12} /></button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!s.set.cues.length && <p className="sc-hint sc-cues__empty">No cues yet. Highlight a preset and press Add, or build the set on the <Link to="/signal-control/sets">Sets</Link> tab.</p>}
      </div>
      {s.set.cues.length > 0 && <p className="sc-cues__total">{s.set.name} · {s.set.cues.length} cues · {formatClock(totalDurationSec(s.set.cues))}</p>}
    </section>
  );
}
