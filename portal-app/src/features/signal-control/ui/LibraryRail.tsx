import { PresetArt, pad2, useShow } from './shared';

export function LibraryRail() {
  const { c, s } = useShow();
  return (
    <aside className="sc-panel sc-rail" aria-labelledby="sc-rail-h">
      <h2 id="sc-rail-h" className="sc-panel__title">Visual Library ({s.presets.length})</h2>
      <ul className="sc-rail__list">
        {s.presets.map((preset) => {
          const ready = s.library.availability[preset.id]?.kind === 'ready';
          const onProgram = s.program.presetId === preset.id;
          const next = !onProgram && s.upNext?.target.presetId === preset.id ? s.upNext.state : null;
          return (
            <li key={preset.id}>
              <button
                type="button"
                className={`sc-rail__item${onProgram ? ' is-program' : ''}${!onProgram && s.focusedId === preset.id ? ' is-focused' : ''}${ready ? '' : ' is-pending'}`}
                onClick={(e) => (e.shiftKey ? c.cueNext(preset.id) : c.selectPreset(preset.id))}
                data-next={next ?? undefined}
                aria-current={onProgram ? 'true' : undefined}
                title={ready ? preset.name : `${preset.name} — ${preset.video ? 'video not imported on this machine' : 'video pending'}`}
                data-testid={`rail-${preset.id}`}
              >
                <span className="sc-rail__thumb"><PresetArt presetId={preset.id} /></span>
                <span className="sc-rail__name">{pad2(preset.id)} {preset.shortName}</span>
                {next && <span className={`sc-rail__next sc-rail__next--${next}`}>Next</span>}
                <span className={`sc-dot ${ready ? 'sc-dot--ready' : 'sc-dot--pending'}`}><span className="sp-sr-only">{ready ? 'video ready' : 'video pending'}</span></span>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
