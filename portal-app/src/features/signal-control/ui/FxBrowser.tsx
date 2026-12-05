import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ALL_EFFECTS, COLLECTIONS, COLLECTION_LABELS, type EffectDefinition } from '../fx/registry';
import { canAdd, addEffect, keyOf, patchEffect, type FxRack } from '../fx/rack';
import { NO_LIVE_PREVIEW, PreviewRenderer, loadStills, makeStills, previewKey } from '../fx/preview';
import { costClass, costOf } from '../fx/costs';
import { useShow } from './shared';
import { CustomEffectsPanel } from './CustomEffectsPanel';

/** The tabs: every collection, then the ones still to come (listed so nothing seems to be missing). */
const TABS = [...COLLECTIONS, 'future'];
const TAB_LABEL = (tab: string) => (tab === 'core' ? 'Original FX' : tab === 'future' ? 'Future collections' : COLLECTION_LABELS[tab as keyof typeof COLLECTION_LABELS]);

/**
 * Browse every effect with a picture of what it does. The pictures are drawn by a separate small renderer on a built-in
 * test picture (see fx/preview.ts), one at a time with pauses, so the program output is never in the loop.
 */
export function FxBrowser({ rack, tab, onTab }: { rack: FxRack; tab: string; onTab: (tab: string) => void }) {
  const { c } = useShow();
  const [stills, setStills] = useState<Record<string, string>>(() => loadStills());
  const [state, setState] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const [playing, setPlaying] = useState<string | null>(null);
  const renderer = useRef<PreviewRenderer | null>(null);
  const viewer = useRef<HTMLDivElement>(null);
  // Imported effects come and go while this is open: redraw, and make a picture for each new one (off-air, like the others).
  const customs = useSyncExternalStore(c.customEffects.subscribe, c.customEffects.getSnapshot);
  useEffect(() => {
    const r = renderer.current;
    const missing = ALL_EFFECTS.filter((d) => d.collection === 'custom' && !stills[previewKey(d.id)]).map((d) => d.id);
    if (!r || state !== 'ready' || !missing.length) return undefined;
    let stop = false;
    void makeStills(r, missing, () => stop, (id, url) => setStills((s) => ({ ...s, [previewKey(id)]: url })));
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customs, state]);

  useEffect(() => {
    let stop = false;
    void (async () => {
      const made = await PreviewRenderer.create();
      if (stop) { made?.dispose(); return; }
      if (!made) { setState('unavailable'); return; }
      renderer.current = made;
      setState('ready');
      const ids = ALL_EFFECTS.map((e) => e.id);
      await makeStills(made, ids, () => stop, (id, url) => setStills((s) => ({ ...s, [previewKey(id)]: url })));
    })();
    return () => { stop = true; renderer.current?.dispose(); renderer.current = null; };
  }, []);

  const list: EffectDefinition[] = tab === 'future' ? [] : ALL_EFFECTS.filter((d) => d.collection === tab);
  const ready = ALL_EFFECTS.filter((d) => stills[previewKey(d.id)]).length;

  const play = (id: string) => {
    const r = renderer.current;
    if (!r) return;
    if (playing === id) { r.stopLive(); setPlaying(null); return; }
    if (viewer.current && !viewer.current.contains(r.canvas)) viewer.current.replaceChildren(r.canvas);
    setPlaying(r.live(id, 8, () => setPlaying(null)) ? id : null);
  };

  const place = (d: EffectDefinition) => {
    const present = rack.effects.find((e) => e.id === d.id && !e.uid);
    if (present && !present.enabled) c.editRack((r) => patchEffect(r, keyOf(present), { enabled: true }));
    else if (!present) c.editRack((r) => addEffect(r, d.id).rack);
    else c.editRack((r) => addEffect(r, d.id).rack);
  };

  return (
    <section className="sc-fxb" aria-label="Effect browser" data-testid="fx-browser">
      <div className="sc-row sc-fxb__tabs" role="tablist" aria-label="Effect collections">
        {TABS.map((id) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`sc-btn sc-btn--small${tab === id ? ' sc-btn--accent' : ''}`} data-testid={`fxb-tab-${id}`} onClick={() => onTab(id)}>
            {TAB_LABEL(id)}{id === 'future' ? '' : ` · ${ALL_EFFECTS.filter((d) => d.collection === id).length}`}
          </button>
        ))}
      </div>
      <p className="sc-hint" data-testid="fxb-status">
        {state === 'unavailable' ? 'This browser could not start the preview renderer, so effects are listed without pictures.' : `Pictures are drawn off-air on a built-in test picture, one at a time, and never touch the program or the projector. ${ready} of ${ALL_EFFECTS.length} ready.`}
      </p>
      <div className="sc-fxb__viewer" ref={viewer} hidden={!playing} data-testid="fxb-viewer" />
      {tab === 'custom' && <CustomEffectsPanel />}
      {tab === 'future' ? (
        <p className="sc-hint" data-testid="fxb-future">Further collections arrive here as they are built (external shaders, a visual director). Nothing in this tab can be switched on yet.</p>
      ) : (
        <ul className="sc-fxb__grid">
          {list.map((d) => {
            const url = stills[previewKey(d.id)];
            const present = rack.effects.filter((e) => e.id === d.id);
            const on = present.some((e) => e.enabled);
            return (
              <li key={d.id} className={`sc-fxb__card${on ? ' is-on' : ''}`} data-testid={`fxb-${d.id}`}>
                <div className="sc-fxb__pic">{url ? <img src={url} alt={`${d.name} preview`} width={160} height={90} loading="lazy" /> : <span className="sc-fxb__wait">{state === 'unavailable' ? 'no picture' : '…'}</span>}</div>
                <strong>{d.name} <span className={`sc-fxb__cost is-${costClass(costOf(d.id))}`} title="Measured on a Mac mini M4 at 1080p; other machines differ">{costOf(d.id)} ms</span></strong>
                <small>{d.hint.length > 92 ? `${d.hint.slice(0, 90)}…` : d.hint}</small>
                <div className="sc-row">
                  <button type="button" className="sc-btn sc-btn--small" disabled={state !== 'ready' || NO_LIVE_PREVIEW.has(d.id)} title={NO_LIVE_PREVIEW.has(d.id) ? 'A flashing effect is shown as a still picture only' : 'Plays on the test picture, off-air'} aria-label={`${playing === d.id ? 'Stop preview of' : 'Preview'} ${d.name}`} onClick={() => play(d.id)}>{playing === d.id ? 'Stop' : 'Preview'}</button>
                  <button type="button" className="sc-btn sc-btn--small" disabled={d.collection === 'core' ? on : !canAdd(rack, d.id)} aria-label={`${d.collection === 'core' ? 'Switch on' : 'Add'} ${d.name} from the browser`} onClick={() => place(d)}>{d.collection === 'core' ? (on ? 'On' : 'Switch on') : present.length ? 'Add another' : 'Add'}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
