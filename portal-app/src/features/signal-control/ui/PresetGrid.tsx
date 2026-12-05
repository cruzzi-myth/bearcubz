import { useState } from 'react';
import { PresetArt, pad2, useShow } from './shared';
import { CUE_TEXT } from './NextCue';
import { GRID_FILTERS, categoriesOf, filterPresets, type GridFilter, type MediaGroup } from '../lib/presetFilter';

const BROKEN_REASONS = ['variation-missing', 'variation-changed', 'variation-session', 'copy-lost', 'link-lost'];
const RECONNECT_REASONS = ['variation-permission', 'needs-permission'];

/** Every preset, however many there are: five rows show at once and the rest scroll. */
export function PresetGrid() {
  const { c, s } = useShow();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<GridFilter>('all');
  const [category, setCategory] = useState('');
  const categories = categoriesOf(s.presets);
  const chosenCategory = categories.includes(category) ? category : '';
  const groupOf = (preset: (typeof s.presets)[number]): MediaGroup => {
    const found = s.library.availability[preset.id];
    if (found?.kind === 'ready') return 'ready';
    return found?.kind === 'missing' && [...BROKEN_REASONS, ...RECONNECT_REASONS].includes(found.reason) ? 'attention' : 'awaiting';
  };
  const shown = filterPresets(s.presets, query, show, chosenCategory, groupOf);
  return (
    <section className="sc-grid-panel" aria-labelledby="sc-grid-h">
      <h2 id="sc-grid-h" className="sc-grid-panel__title">BEλR CUBZ // Visual Library — {s.presets.length} Cinematic Presets (16:9)</h2>
      <div className="sc-grid-panel__find" role="search">
        <input className="sc-input" type="search" placeholder="Find a preset by name or number" aria-label="Find a preset" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="sc-select" aria-label="Show in grid" value={show} onChange={(e) => setShow(e.target.value as GridFilter)}>
          {GRID_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {categories.length > 0 && (
          <select className="sc-select" aria-label="Grid category" value={chosenCategory} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>{categories.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        )}
        {shown.length !== s.presets.length && <span className="sc-hint" role="status">{shown.length} of {s.presets.length}</span>}
      </div>
      <ul className="sc-grid" data-testid="preset-grid">
        {shown.map((preset) => {
          const availability = s.library.availability[preset.id];
          const ready = availability?.kind === 'ready';
          const onProgram = s.program.presetId === preset.id;
          const reason = availability?.kind === 'missing' ? availability.reason : '';
          const next = !onProgram && s.upNext?.target.presetId === preset.id ? s.upNext.state : null;
          const state = onProgram ? 'On program' : next ? `Next · ${CUE_TEXT[next]}` : ready ? 'Ready' : BROKEN_REASONS.includes(reason) ? 'Missing media' : RECONNECT_REASONS.includes(reason) ? 'Reconnect' : 'Awaiting media';
          return (
            <li key={preset.id}>
              <button
                type="button"
                className={`sc-card${onProgram ? ' is-program' : ''}${!onProgram && s.focusedId === preset.id ? ' is-focused' : ''}${ready ? ' is-ready' : ' is-pending'}`}
                onClick={(e) => (e.shiftKey ? c.cueNext(preset.id) : c.selectPreset(preset.id))}
                title="Click: put on air · Shift-click: cue as next"
                data-next={next ?? undefined}
                aria-pressed={onProgram}
                data-testid={`card-${preset.id}`}
                data-state={onProgram ? 'program' : ready ? 'ready' : 'pending'}
              >
                <span className="sc-card__art">
                  <PresetArt presetId={preset.id} />
                  <span className={`sc-card__state sc-card__state--${onProgram ? 'program' : next ? `next-${next}` : ready ? 'ready' : 'pending'}`}>{state}</span>
                </span>
                <span className="sc-card__label">{pad2(preset.id)} — {preset.shortName}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <p className="sc-hint sc-grid-panel__none">No preset matches.</p>}
    </section>
  );
}
