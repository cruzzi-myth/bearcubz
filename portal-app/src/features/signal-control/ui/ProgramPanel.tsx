import { Link } from 'react-router-dom';
import { ProgramStage } from '../engine/ProgramStage';
import { formatClock } from '../lib/sequence';
import { Icon, Scope, pad2, toggleFullscreenOf, useShow } from './shared';
import { FxQuick } from './FxQuick';
import { NextCueChip } from './NextCue';

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];

export function ProgramPanel() {
  const { c, s, stageBoxRef } = useShow();
  const { program, deck } = s;
  const preset = c.preset(program.presetId);
  const status = program.blackout ? { text: 'BLACKOUT', tone: 'red' }
    : program.showBlackout ? { text: 'SHOW BLACKOUT', tone: 'red' }
    : !program.presetId ? { text: 'NO VIDEO', tone: 'grey' }
    : deck.status === 'error' ? { text: 'ERROR', tone: 'red' }
    : deck.status === 'stalled' ? { text: 'RECOVERING', tone: 'amber' }
    : deck.status === 'loading' || deck.loadingPresetId ? { text: 'LOADING', tone: 'amber' }
    : deck.status === 'ended' ? { text: 'ENDED', tone: 'amber' }
    : !program.playing ? { text: 'PAUSED', tone: 'amber' }
    : { text: 'LIVE', tone: 'green' };
  const duration = deck.durationSec;

  return (
    <section className="sc-panel sc-program" aria-labelledby="sc-program-h">
      <header className="sc-program__head">
        <h2 id="sc-program-h" className="sc-panel__title">Program Output / Live</h2>
        <NextCueChip />
        <span className="sc-program__scene" data-testid="scene-name">{preset ? `${pad2(preset.id)} · ${preset.name}` : ''}</span>
        <span className={`sc-status sc-status--${status.tone}`} data-testid="program-status" data-last-switch={deck.lastSwitch ? `${deck.lastSwitch.preloaded ? 'preloaded' : 'loaded'} ${deck.lastSwitch.ms} ${deck.lastSwitch.key}` : undefined} role="status">{status.text}</span>
      </header>

      <div className="sc-program__viewport">
        <div className="sc-program__frame" ref={stageBoxRef} onDoubleClick={() => toggleFullscreenOf(stageBoxRef.current)}>
          <ProgramStage program={program} levelsRef={c.levels} fxRef={c.fxFrame} fxReportRef={c.fxReport} overlayRef={c.overlayFrame} overlayArtwork={c.overlayArtwork} overlayReportRef={c.overlayReport} maxHeight={program.budget.previewHeight} videoHostRef={c.attachVideoHost} artwork={c.artworkUrl} logoUrl={s.logoUrl}>
            {!program.presetId && s.library.loaded && (
              <div className="sc-program__empty" data-testid="no-media">
                {s.library.folder.kind === 'needs-permission' ? (
                  <>
                    <p>Your linked media folder needs to be confirmed again.</p>
                    <button type="button" className="sc-btn sc-btn--accent" onClick={() => void c.reconnectFolder()}>Reconnect local media</button>
                  </>
                ) : (
                  <>
                    <p>No video on this machine yet.</p>
                    <Link to="/signal-control/library" className="sc-btn sc-btn--accent">Set up local media</Link>
                  </>
                )}
              </div>
            )}
          </ProgramStage>
        </div>
      </div>

      <div className="sc-program__progress">
        <span>{formatClock(deck.timeSec)}</span>
        <input
          type="range" min={0} max={duration || 1} step={0.1} value={Math.min(deck.timeSec, duration || 1)} disabled={!duration}
          aria-label="Playback position" aria-valuetext={`${formatClock(deck.timeSec)} of ${formatClock(duration)}`}
          style={{ '--fill': `${duration ? (deck.timeSec / duration) * 100 : 0}%` } as React.CSSProperties}
          onChange={(e) => c.seek(Number(e.target.value))}
        />
        <span>{formatClock(duration)}</span>
      </div>

      <div className="sc-transport" role="toolbar" aria-label="Playback controls">
        <button type="button" className="sc-btn sc-btn--icon" onClick={() => c.step(-1)} aria-label="Previous preset" title="Previous preset (←)"><Icon name="prev" size={18} /></button>
        <button type="button" className="sc-btn sc-transport__play" onClick={() => c.togglePlay()} aria-label={program.playing && deck.status !== 'ended' ? 'Pause' : 'Play'} title="Play / pause (Space)">
          <Icon name={program.playing && deck.status !== 'ended' ? 'pause' : 'play'} size={18} />
        </button>
        <button type="button" className="sc-btn sc-btn--icon" onClick={() => c.step(1)} aria-label="Next preset" title="Next preset (→)"><Icon name="next" size={18} /></button>
        <button type="button" className="sc-btn sc-btn--icon" onClick={() => c.restart()} aria-label="Restart" title="Restart this visual"><Icon name="restart" size={17} /></button>
        <button type="button" className="sc-btn sc-btn--icon sc-btn--toggle" aria-pressed={program.loop} onClick={() => c.setLoop(!program.loop)} aria-label="Loop" title="Continuous loop"><Icon name="loop" size={17} /></button>
        <button type="button" className="sc-btn sc-btn--icon sc-btn--toggle" aria-pressed={s.shuffle} onClick={() => c.setShuffle(!s.shuffle)} aria-label="Shuffle" title="Shuffle: Next picks a random ready preset"><Icon name="shuffle" size={17} /></button>
        <button type="button" className="sc-btn sc-btn--icon" onClick={() => toggleFullscreenOf(stageBoxRef.current)} aria-label="Fullscreen preview" title="Fullscreen program (F)"><Icon name="full" size={17} /></button>
        <select className="sc-select sc-transport__speed" value={program.rate} onChange={(e) => c.setRate(Number(e.target.value))} aria-label="Playback speed">
          {SPEEDS.map((v) => <option key={v} value={v}>{v}×</option>)}
        </select>
        <button type="button" className="sc-btn sc-blackout" aria-pressed={program.blackout} onClick={() => c.setBlackout(!program.blackout)} title="Emergency blackout (B)" data-testid="blackout">
          {program.blackout ? 'RESTORE' : 'BLACKOUT'}
        </button>
        {program.showBlackout && <button type="button" className="sc-btn sc-btn--small" onClick={() => c.liftShowBlackout()} title="The show scheduled this blackout. This lifts it (the show can put it back with its next blackout event). It never touches your own blackout." data-testid="lift-show-blackout">Lift the show’s blackout</button>}
        <FxQuick />
        <Scope levelsRef={c.levels} kind="spectrum" className="sc-transport__scope" label={s.audio.state === 'on' ? 'Live audio spectrum' : 'Audio spectrum: no audio input'} />
      </div>
      {deck.error && <p className="sc-program__error" role="alert">{deck.error}</p>}
    </section>
  );
}
