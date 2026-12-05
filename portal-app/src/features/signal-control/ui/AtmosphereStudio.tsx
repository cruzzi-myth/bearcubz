import { useEffect, useRef, useState } from 'react';
import { ATMOSPHERE_FILTERS, MAX_CONFIGS, MAX_CONFIG_NAME, categoryOf, loadConfigs, loadFavorites, parseConfigFile, randomParams, saveConfigs, saveFavorites, serializeConfig, startingConfig, usedCategories, visibleFilters, type AtmosphereConfig } from '../fx/atmosphere';
import { effectById, type ParamDef } from '../fx/registry';
import { addEffect, keyOf, patchEffect, removeEffect, uniqueName, type ParamValue } from '../fx/rack';
import { NO_LIVE_PREVIEW, PreviewRenderer, loadStills, makeStills, previewKey } from '../fx/preview';
import { costClass, costOf } from '../fx/costs';
import { confirmAction } from './confirm';
import { MyAtmospheres, SavedAtmospheres } from './MyAtmospheres';
import { download } from './FxRack';
import { useShow } from './shared';

type Values = Record<string, ParamValue>;

function Control({ def, value, onChange, label }: { def: ParamDef; value: ParamValue; onChange: (v: ParamValue) => void; label: string }) {
  if (def.type === 'float') {
    const v = value as number;
    return (
      <label className="sc-fx__range">
        <span>{def.label}</span>
        <input type="range" min={def.min} max={def.max} step={def.step} value={v} aria-label={`${label} ${def.label}`} style={{ '--fill': `${((v - def.min) / (def.max - def.min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
        <output>{Number.isInteger(def.step) ? v : v.toFixed(2)}</output>
      </label>
    );
  }
  if (def.type === 'choice') return <label className="sc-fx__field"><span>{def.label}</span><select className="sc-select" aria-label={`${label} ${def.label}`} value={value as string} onChange={(e) => onChange(e.target.value)}>{def.options.map((o) => <option key={o}>{o}</option>)}</select></label>;
  if (def.type === 'color') return <label className="sc-fx__field"><span>{def.label}</span><input type="color" aria-label={`${label} ${def.label}`} value={value as string} onChange={(e) => onChange(e.target.value)} /></label>;
  return <label className="sc-fx__field"><span>{def.label}</span><input type="checkbox" className="sc-switch" aria-label={`${label} ${def.label}`} checked={value as boolean} onChange={(e) => onChange(e.target.checked)} /></label>;
}

/**
 * Atmosphere Studio: browse the twelve signature filters by category, see a picture of each (drawn off-air), try one on a
 * built-in test picture, set its controls, randomize within safe ranges, save and reuse configurations, and put it in the
 * FX Rack. Nothing here touches the program until "Add to FX Rack" is pressed.
 */
function ProgrammableFilters() {
  const { c, s } = useShow();
  const rack = c.liveRack();
  const [text, setText] = useState('');
  const [category, setCategory] = useState('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(() => loadFavorites());
  const [selected, setSelected] = useState<string>(ATMOSPHERE_FILTERS[0].id);
  const [drafts, setDrafts] = useState<Record<string, Values>>({});
  const [undo, setUndo] = useState<{ id: string; values: Values } | null>(null);
  const [configs, setConfigs] = useState<Record<string, AtmosphereConfig>>(() => loadConfigs());
  const [configName, setConfigName] = useState('');
  const [stills, setStills] = useState<Record<string, string>>(() => loadStills());
  const [state, setState] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const [playing, setPlaying] = useState<string | null>(null);
  const renderer = useRef<PreviewRenderer | null>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let stop = false;
    void (async () => {
      const made = await PreviewRenderer.create();
      if (stop) { made?.dispose(); return; }
      if (!made) { setState('unavailable'); return; }
      renderer.current = made; setState('ready');
      await makeStills(made, ATMOSPHERE_FILTERS.map((d) => d.id), () => stop, (id, url) => setStills((all) => ({ ...all, [previewKey(id)]: url })));
    })();
    return () => { stop = true; renderer.current?.dispose(); renderer.current = null; };
  }, []);

  const shown = visibleFilters({ text, category, favoritesOnly, favorites });
  const def = effectById(selected)!;
  const present = rack.effects.find((e) => e.id === selected && !e.uid);
  const values: Values = present ? present.params : drafts[selected] ?? Object.fromEntries(def.params.map((p) => [p.id, p.default]));
  const failed = s.fxStatus.failed[selected];

  const setValues = (next: Values) => {
    if (present) c.editRack((r) => patchEffect(r, keyOf(present), { params: next }));
    else setDrafts((d) => ({ ...d, [selected]: next }));
  };
  const toggleFavorite = (id: string) => setFavorites((f) => { const n = new Set(f); if (n.has(id)) n.delete(id); else n.add(id); saveFavorites(n); return n; });
  const randomize = () => {
    const next = randomParams(selected);
    if (!next) return;
    setUndo({ id: selected, values });
    setValues({ ...values, ...next });
  };
  const undoRandom = () => { if (undo && undo.id === selected) { setValues(undo.values); setUndo(null); } };
  const add = () => c.editRack((r) => addEffect(r, selected, { params: values }).rack);
  const state_ = (id: string) => (s.fxStatus.failed[id] ? 'Unavailable' : rack.effects.some((e) => e.id === id && e.enabled) ? 'On air' : rack.effects.some((e) => e.id === id) ? 'In the rack' : '');
  const play = () => {
    const r = renderer.current;
    if (!r) return;
    if (playing === selected) { r.stopLive(); setPlaying(null); return; }
    if (viewer.current && !viewer.current.contains(r.canvas)) viewer.current.replaceChildren(r.canvas);
    setPlaying(r.live(selected, 12, () => setPlaying(null), values) ? selected : null);
  };

  const currentConfig = (): AtmosphereConfig => {
    const base = startingConfig(selected)!;
    return { ...base, intensity: present?.intensity ?? base.intensity, mix: present?.mix ?? 1, speed: present?.speed ?? 1, params: { ...values } };
  };
  const saveConfig = () => {
    const name = configName.trim().slice(0, MAX_CONFIG_NAME);
    if (!name || name === '__proto__') return;
    const commit = () => { const next = { ...configs, [name]: currentConfig() }; if (saveConfigs(next)) setConfigs(next); else c.notify('Could not save: browser storage is blocked or full.', 'error'); };
    if (Object.hasOwn(configs, name)) { void confirmAction(`Replace the saved Atmosphere configuration “${name}”?`, 'Replace').then((ok) => { if (ok) commit(); }); return; }
    if (Object.keys(configs).length >= MAX_CONFIGS) { c.notify(`Up to ${MAX_CONFIGS} Atmosphere configurations can be saved here. Delete one first.`, 'warn'); return; }
    commit();
  };
  const apply = (config: AtmosphereConfig) => {
    setSelected(config.id);
    // The same service the Intelligent Visual Director uses: a missing filter is reported, not half-applied.
    const done = c.applyAtmosphereConfig(config);
    if (!done.ok) c.notify(done.why ?? 'That atmosphere could not be applied.', 'warn');
  };
  const importFile = async (f: File) => {
    const parsed = parseConfigFile(await f.text());
    if (!parsed.ok) { c.notify(parsed.error, 'error'); return; }
    if (Object.keys(configs).length >= MAX_CONFIGS) { c.notify(`Up to ${MAX_CONFIGS} Atmosphere configurations can be saved here.`, 'warn'); return; }
    const name = uniqueName(parsed.name, Object.keys(configs));
    const next = { ...configs, [name]: parsed.config };
    if (saveConfigs(next)) { setConfigs(next); c.notify(`Imported “${name}”.`, 'info'); }
  };

  return (
    <div className="sc-atmos" data-testid="atmosphere-studio">
      <div className="sc-row sc-atmos__bar">
        <input className="sc-input" type="search" placeholder="Search filters" aria-label="Search Atmosphere filters" value={text} maxLength={60} onChange={(e) => setText(e.target.value)} />
        <button type="button" className={`sc-btn sc-btn--small${favoritesOnly ? ' sc-btn--accent' : ''}`} aria-pressed={favoritesOnly} data-testid="atmos-favorites-only" onClick={() => setFavoritesOnly(!favoritesOnly)}>★ Favorites</button>
        <span className="sc-hint">{shown.length} of {ATMOSPHERE_FILTERS.length} filters</span>
      </div>
      <div className="sc-row sc-atmos__chips" role="tablist" aria-label="Atmosphere categories">
        {['all', ...usedCategories()].map((cat) => (
          <button key={cat} type="button" role="tab" aria-selected={category === cat} className={`sc-btn sc-btn--small${category === cat ? ' sc-btn--accent' : ''}`} data-testid={`atmos-cat-${cat.replace(/\W+/g, '-').toLowerCase()}`} onClick={() => setCategory(cat)}>{cat === 'all' ? 'All' : cat}</button>
        ))}
      </div>
      <p className="sc-hint" data-testid="atmos-status">{state === 'unavailable' ? 'This browser could not start the preview renderer, so filters are listed without pictures.' : 'Pictures and previews are drawn off-air on a built-in test picture; they never touch the program or the projector.'}</p>

      <div className="sc-atmos__layout">
        <ul className="sc-fxb__grid sc-atmos__grid" aria-label="Atmosphere filters">
          {shown.map((d) => {
            const url = stills[previewKey(d.id)];
            const badge = state_(d.id);
            return (
              <li key={d.id} className={`sc-fxb__card${selected === d.id ? ' is-on' : ''}`} data-testid={`atmos-${d.id}`}>
                <button type="button" className="sc-atmos__pick" aria-pressed={selected === d.id} aria-label={`Select ${d.name}`} onClick={() => setSelected(d.id)}>
                  <div className="sc-fxb__pic">{url ? <img src={url} alt={`${d.name} preview`} width={160} height={90} loading="lazy" /> : <span className="sc-fxb__wait">{state === 'unavailable' ? 'no picture' : 'Preparing'}</span>}</div>
                  <strong>{d.name}</strong>
                  <small>{categoryOf(d.id)}{badge ? ` · ${badge}` : ''}</small>
                </button>
                <button type="button" className="sc-btn sc-btn--icon sc-atmos__star" aria-pressed={favorites.has(d.id)} aria-label={`${favorites.has(d.id) ? 'Remove' : 'Add'} ${d.name} ${favorites.has(d.id) ? 'from' : 'to'} favorites`} onClick={() => toggleFavorite(d.id)}>{favorites.has(d.id) ? '★' : '☆'}</button>
              </li>
            );
          })}
          {!shown.length && <li className="sc-hint">No filter matches. Clear the search or the category.</li>}
        </ul>

        <section className="sc-atmos__inspector" aria-label={`${def.name} controls`} data-testid="atmos-inspector">
          <h3 className="sc-view__sub">{def.name} <span className={`sc-fxb__cost is-${costClass(costOf(def.id))}`}>{costOf(def.id)} ms</span></h3>
          <p className="sc-hint">{def.hint}{def.remaps ? ' It re-frames the picture near its centre.' : ''}</p>
          {failed && <p className="sc-hint sc-hint--warn" data-testid="atmos-failed">Unavailable: {failed}. The video continues clean.</p>}
          <div className="sc-fxb__viewer" ref={viewer} hidden={!playing} data-testid="atmos-viewer" />
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" disabled={state !== 'ready' || NO_LIVE_PREVIEW.has(selected)} data-testid="atmos-try" onClick={play}>{playing === selected ? 'Stop' : 'Try off air'}</button>
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="atmos-add" disabled={Boolean(present)} onClick={add}>{present ? 'In the FX Rack' : 'Add to FX Rack'}</button>
            {present && <button type="button" className="sc-btn sc-btn--small" data-testid="atmos-toggle" onClick={() => c.editRack((r) => patchEffect(r, keyOf(present), { enabled: !present.enabled }))}>{present.enabled ? 'Switch off' : 'Switch on'}</button>}
            {present && <button type="button" className="sc-btn sc-btn--small" data-testid="atmos-remove" onClick={() => c.editRack((r) => removeEffect(r, keyOf(present)), `Removed ${def.name}`)}>Remove</button>}
            <button type="button" className="sc-btn sc-btn--small" data-testid="atmos-random" onClick={randomize}>Randomize</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="atmos-undo" disabled={!undo || undo.id !== selected} onClick={undoRandom}>Undo</button>
          </div>
          {present && (
            <label className="sc-fx__range"><span>Intensity</span>
              <input type="range" min={0} max={1} step={0.01} value={present.intensity} aria-label={`${def.name} intensity`} style={{ '--fill': `${present.intensity * 100}%` } as React.CSSProperties} onChange={(e) => c.editRack((r) => patchEffect(r, keyOf(present), { intensity: Number(e.target.value) }))} />
              <output>{Math.round(present.intensity * 100)}%</output>
            </label>
          )}
          {def.params.map((p) => <Control key={p.id} def={p} value={values[p.id] ?? p.default} label={def.name} onChange={(v) => setValues({ ...values, [p.id]: v })} />)}
          {!present && <p className="sc-hint">These settings are used when you add the filter. Audio, beat and blend controls are in the FX Rack row once it is added.</p>}

          <h4 className="sc-view__sub">Saved configurations</h4>
          <div className="sc-row">
            <input className="sc-input" placeholder="Name this look" aria-label="Atmosphere configuration name" value={configName} maxLength={MAX_CONFIG_NAME} onChange={(e) => setConfigName(e.target.value)} />
            <button type="button" className="sc-btn sc-btn--small" disabled={!configName.trim()} data-testid="atmos-save" onClick={saveConfig}>Save</button>
            <button type="button" className="sc-btn sc-btn--small" onClick={() => file.current?.click()}>Import file</button>
            <input ref={file} type="file" accept="application/json,.json" hidden data-testid="atmos-import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
          </div>
          <ul className="sc-atmos__configs" data-testid="atmos-configs">
            {Object.entries(configs).map(([name, cfg]) => (
              <li key={name} className="sc-row">
                <span>{name} <small className="sc-hint">{effectById(cfg.id)?.name}</small></span>
                <button type="button" className="sc-btn sc-btn--small" aria-label={`Apply ${name}`} onClick={() => apply(cfg)}>Apply</button>
                <button type="button" className="sc-btn sc-btn--small" aria-label={`Export ${name}`} onClick={() => download(`signal-control-atmosphere-${name.replace(/[^\w-]+/g, '-')}.json`, `${serializeConfig(name, cfg)}\n`)}>Export</button>
                <button type="button" className="sc-btn sc-btn--small" aria-label={`Delete ${name}`} onClick={() => { void confirmAction(`Delete the saved Atmosphere configuration “${name}”?`, 'Delete').then((ok) => { if (!ok) return; const { [name]: _gone, ...rest } = configs; if (saveConfigs(rest)) setConfigs(rest); }); }}>Delete</button>
              </li>
            ))}
            {!Object.keys(configs).length && <li className="sc-hint">Nothing saved yet.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}

type Mode = 'filters' | 'mine' | 'saved';
const MODES: [Mode, string][] = [['filters', 'Programmable filters'], ['mine', 'My Atmospheres'], ['saved', 'Saved atmospheres']];

/**
 * Atmosphere Studio holds three different things, kept apart on purpose: the twelve programmable shader filters, your own
 * imported animated textures, and complete saved atmospheres that combine the two.
 */
export function AtmosphereStudio() {
  const [mode, setMode] = useState<Mode>(() => { try { const kept = window.sessionStorage.getItem('sc5.atmos-mode'); return MODES.some(([m]) => m === kept) ? (kept as Mode) : 'filters'; } catch { return 'filters'; } });
  const choose = (next: Mode) => { setMode(next); try { window.sessionStorage.setItem('sc5.atmos-mode', next); } catch { /* a convenience */ } };
  return (
    <div className="sc-atmosphere-root" data-testid="atmosphere-root">
      <div className="sc-row sc-atmos__modes" role="tablist" aria-label="Atmosphere collections">
        {MODES.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={mode === id} className={`sc-btn sc-btn--small${mode === id ? ' sc-btn--accent' : ''}`} data-testid={`atmos-mode-${id}`} onClick={() => choose(id)}>{label}</button>)}
      </div>
      {mode === 'filters' && <ProgrammableFilters />}
      {mode === 'mine' && <MyAtmospheres />}
      {mode === 'saved' && <SavedAtmospheres />}
    </div>
  );
}
