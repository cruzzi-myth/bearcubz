import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BANK_SLOTS, slotKey, type Scope, type VisualConfig } from '../lib/visualConfig';
import type { RecallHow } from '../engine/visualConfigs';
import { PreviewRenderer } from '../fx/preview';
import { confirmAction } from './confirm';
import { download } from './FxRack';
import { useShow } from './shared';

const WHEN = { now: 'Now', beat: 'On the next beat', bar: 'On the next bar' } as const;

/** What a saved look holds, in a line. */
function summary(c: VisualConfig): string {
  const parts: string[] = [];
  if (c.cinematic) parts.push(`cinematic ${c.cinematic.presetId}`);
  if (c.fx) parts.push(`${c.fx.effects.filter((e) => e.enabled).length} effects on`);
  if (c.overlays.length) parts.push(`${c.overlays.length} overlay${c.overlays.length === 1 ? '' : 's'}`);
  if (c.layers) parts.push('layers');
  if (c.tempo) parts.push(`${Math.round(c.tempo.bpm)} BPM`);
  return parts.join(' · ') || 'empty';
}

export function LooksPanel() {
  const { c, s } = useShow();
  const looks = c.looks;
  const state = useSyncExternalStore(looks.subscribe, looks.getSnapshot);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('full');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [when, setWhen] = useState<RecallHow['when']>('now');
  const [fade, setFade] = useState(() => c.bankFade());
  const [bankId, setBankId] = useState<string>(() => c.activeBank());
  const [bankName, setBankName] = useState('');
  const [message, setMessage] = useState('');
  const [previewing, setPreviewing] = useState<string | null>(null);
  const renderer = useRef<PreviewRenderer | null>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!state.loaded) void looks.load(); }, [looks, state.loaded]);
  useEffect(() => () => { renderer.current?.dispose(); renderer.current = null; }, []);
  const bank = state.banks.find((b) => b.id === bankId) ?? null;
  useEffect(() => { if (bankId && !bank && state.loaded) setBankId(''); }, [bankId, bank, state.loaded]);
  const chooseBank = (id: string) => { setBankId(id); c.setActiveBank(id); };
  const setFadeSec = (v: number) => { setFade(v); c.setBankFade(v); };
  const how: RecallHow = { when, crossfadeSec: fade };
  const shown = useMemo(() => state.configs.filter((k) => (!favoritesOnly || k.favorite) && (!query.trim() || [k.name, k.category].some((t) => t.toLowerCase().includes(query.trim().toLowerCase())))).sort((a, b) => a.name.localeCompare(b.name)), [state.configs, favoritesOnly, query]);
  const nameOf = (id: string | null) => state.configs.find((k) => k.id === id)?.name ?? '';

  const save = async (overwrite: boolean) => {
    const out = await looks.save(name, scope, { overwrite, category: category.trim() || undefined });
    if (out.ok) { setMessage(`Saved “${name.trim()}”.`); return; }
    if (out.exists) {
      if (await confirmAction(`Replace the saved look “${name.trim()}” with what is on air now?`, 'Replace')) { const again = await looks.save(name, scope, { overwrite: true, category: category.trim() || undefined }); setMessage(again.ok ? `Replaced “${name.trim()}”.` : again.error); }
      else setMessage('Nothing was changed.');
    } else setMessage(out.error);
  };
  const preview = async (k: VisualConfig) => {
    if (previewing === k.id) { renderer.current?.stopLive(); setPreviewing(null); return; }
    renderer.current ??= await PreviewRenderer.create();
    const r = renderer.current;
    if (!r || !k.fx) { setMessage('This browser could not start the off-air preview.'); return; }
    if (viewer.current && !viewer.current.contains(r.canvas)) viewer.current.replaceChildren(r.canvas);
    setPreviewing(r.liveRack(k.fx, 10, () => setPreviewing(null)) ? k.id : null);
  };
  const recall = (id: string) => { const out = looks.recall(id, how); setMessage(out.ok ? `Recalled “${nameOf(id)}”.` : 'That look is gone.'); };

  return (
    <div className="sc-looks" data-testid="looks-panel">
      <h3 className="sc-view__sub">Save what is on air</h3>
      <div className="sc-row">
        <input className="sc-input" placeholder="Name this look" aria-label="Look name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <select className="sc-select" aria-label="What to save" value={scope} onChange={(e) => setScope(e.target.value as Scope)}><option value="full">The whole look</option><option value="atmosphere">Atmosphere only</option></select>
        <input className="sc-input" placeholder="Category" aria-label="Look category" value={category} maxLength={40} onChange={(e) => setCategory(e.target.value)} />
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={!name.trim()} data-testid="look-save" onClick={() => void save(false)}>Save</button>
        <button type="button" className="sc-btn sc-btn--small" disabled={!name.trim()} data-testid="look-save-as" onClick={() => void looks.saveAs(name, scope, category.trim() || undefined).then((o) => setMessage(o.ok ? 'Saved as a new look.' : o.error))}>Save as new</button>
      </div>
      <p className="sc-hint">A whole look holds the cinematic, the FX chain, atmosphere filters and textures, overlays, layers, playback, transition, intensity, audio-reactive settings and tempo. It never holds flash safety, strobe arming, bypass or blackout: recalling a look cannot turn those off.</p>
      {message && <p className="sc-hint" role="status" data-testid="look-message">{message}</p>}

      <h3 className="sc-view__sub">Recall</h3>
      <div className="sc-row">
        <label className="sc-field"><span>When</span><select className="sc-select" aria-label="When a look arrives" value={when} onChange={(e) => setWhen(e.target.value as RecallHow['when'])}>{Object.entries(WHEN).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
        <label className="sc-field"><span>Crossfade (s)</span><input className="sc-input" type="number" min={0} max={20} step={0.5} aria-label="Crossfade seconds" value={fade} onChange={(e) => setFadeSec(Math.min(20, Math.max(0, Number(e.target.value) || 0)))} /></label>
        <input className="sc-input" type="search" placeholder="Search looks" aria-label="Search looks" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="button" className={`sc-btn sc-btn--small${favoritesOnly ? ' sc-btn--accent' : ''}`} aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>★ Favorites</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => file.current?.click()}>Import file</button>
        <input ref={file} type="file" hidden accept="application/json,.json" data-testid="looks-import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => looks.importFile(t)).then((o) => setMessage(o.ok ? `Added ${o.configs} look${o.configs === 1 ? '' : 's'} and ${o.banks} bank${o.banks === 1 ? '' : 's'}${o.skipped ? `; ${o.skipped} could not be read` : ''}. Nothing was replaced.` : o.error)); e.target.value = ''; }} />
        <button type="button" className="sc-btn sc-btn--small" disabled={!state.configs.length} data-testid="looks-export" onClick={() => download('signal-control-looks.json', `${looks.exportAll()}\n`)}>Export all</button>
      </div>
      {state.queued && <p className="sc-hint" data-testid="look-queued">Next: “{nameOf(state.queued)}” (its cinematic is being prepared). <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="look-take-queued" onClick={() => { recall(state.queued!); looks.queue_(null); }}>Take live</button> <button type="button" className="sc-btn sc-btn--small" onClick={() => looks.queue_(null)}>Clear</button></p>}
      <div className="sc-ual__viewer" ref={viewer} hidden={!previewing} data-testid="look-viewer" />
      <ul className="sc-looks__list" data-testid="looks-list" aria-label="Saved looks">
        {shown.map((k) => (
          <li key={k.id} className="sc-row sc-looks__row" data-testid={`look-${k.id}`}>
            <button type="button" className="sc-btn sc-btn--icon" aria-pressed={k.favorite} aria-label={`${k.favorite ? 'Unfavorite' : 'Favorite'} ${k.name}`} onClick={() => void looks.toggleFavorite(k.id)}>{k.favorite ? '★' : '☆'}</button>
            <span className="sc-looks__name"><strong>{k.name}</strong> <small className="sc-hint">{k.scope === 'atmosphere' ? 'atmosphere' : 'whole look'} · {k.category} · {summary(k)}</small></span>
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-label={`Take ${k.name} live`} data-testid={`look-take-${k.id}`} onClick={() => recall(k.id)}>Take live</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Cue ${k.name} next`} onClick={() => looks.queue_(k.id)}>Cue next</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Preview ${k.name} off air`} disabled={!k.fx} onClick={() => void preview(k)}>{previewing === k.id ? 'Stop' : 'Preview'}</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Duplicate ${k.name}`} onClick={() => void looks.duplicate(k.id)}>Duplicate</button>
            <input className="sc-input sc-looks__rename" aria-label={`Name of ${k.name}`} key={`${k.id}-${k.name}`} defaultValue={k.name} maxLength={60} onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== k.name) void looks.rename(k.id, e.target.value); }} />
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Export ${k.name}`} onClick={() => download(`signal-control-look-${k.name.replace(/[^\w-]+/g, '-')}.json`, `${looks.exportAll([k.id])}\n`)}>Export</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Delete ${k.name}`} onClick={() => { void confirmAction(`Delete the saved look “${k.name}”? Any bank slot that holds it becomes empty.`, 'Delete').then((ok) => { if (ok) void looks.remove(k.id); }); }}>Delete</button>
          </li>
        ))}
        {!shown.length && <li className="sc-hint">{state.configs.length ? 'No look matches.' : 'Nothing saved yet. Set up what you want on air, then save it here.'}</li>}
      </ul>

      <h3 className="sc-view__sub">Performance banks</h3>
      <div className="sc-row">
        <select className="sc-select" aria-label="Active performance bank" data-testid="bank-select" value={bankId} onChange={(e) => chooseBank(e.target.value)}><option value="">Choose a bank…</option>{state.banks.map((b) => <option key={b.id} value={b.id}>{b.favorite ? '★ ' : ''}{b.name}</option>)}</select>
        <input className="sc-input" placeholder="New bank name" aria-label="New bank name" value={bankName} maxLength={40} onChange={(e) => setBankName(e.target.value)} />
        <button type="button" className="sc-btn sc-btn--small" disabled={!bankName.trim()} data-testid="bank-create" onClick={() => void looks.createBank(bankName).then((id) => { if (id) { chooseBank(id); setBankName(''); } })}>Create bank</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="bank-examples" onClick={() => void looks.addExampleBanks().then((n) => setMessage(n ? `Added ${n} empty example bank${n === 1 ? '' : 's'}. Your own looks and banks were not touched.` : 'The example banks are already here.'))}>Add example banks</button>
        {bank && <>
          <button type="button" className="sc-btn sc-btn--small" aria-pressed={bank.favorite} onClick={() => void looks.toggleBankFavorite(bank.id)}>{bank.favorite ? '★' : '☆'} Favorite</button>
          <button type="button" className="sc-btn sc-btn--small" onClick={() => void looks.duplicateBank(bank.id).then((id) => { if (id) chooseBank(id); })}>Duplicate bank</button>
          <button type="button" className="sc-btn sc-btn--small" onClick={() => download(`signal-control-bank-${bank.name.replace(/[^\w-]+/g, '-')}.json`, `${looks.exportAll(bank.slots.filter((x): x is string => Boolean(x)), [bank.id])}\n`)}>Export bank</button>
          <button type="button" className="sc-btn sc-btn--small" onClick={() => { void confirmAction(`Delete the bank “${bank.name}”? The looks in it are kept.`, 'Delete').then((ok) => { if (ok) { void looks.removeBank(bank.id); chooseBank(''); } }); }}>Delete bank</button>
        </>}
      </div>
      {bank && (
        <>
          <div className="sc-row"><label className="sc-field"><span>Bank name</span><input className="sc-input" aria-label="Bank name" key={`${bank.id}-${bank.name}`} defaultValue={bank.name} maxLength={40} onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== bank.name) void looks.renameBank(bank.id, e.target.value); }} /></label>
            <span className="sc-hint">Alt+1 … Alt+9 and Alt+0 fire the first ten slots from any page{fade > 0 ? ` with a ${fade} s crossfade` : ''}.</span></div>
          <ol className="sc-pads" aria-label={`${bank.name} slots`} data-testid="bank-pads">
            {bank.slots.map((slot, i) => (
              <li key={i} className={`sc-pad${slot ? ' is-set' : ''}`} data-testid={`pad-${i + 1}`}>
                <button type="button" className="sc-pad__fire" disabled={!slot} aria-label={`Fire slot ${i + 1}${slot ? `: ${nameOf(slot)}` : ' (empty)'}`} onClick={() => { if (slot) recall(slot); }}>
                  <span className="sc-pad__n">{i + 1}{slotKey(i) ? ` · ${slotKey(i)}` : ''}</span>
                  <strong>{slot ? nameOf(slot) || 'missing' : '—'}</strong>
                </button>
                <select className="sc-select" aria-label={`Look for slot ${i + 1}`} value={slot ?? ''} onChange={(e) => void looks.assign(bank.id, i, e.target.value || null)}><option value="">Empty</option>{state.configs.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
                {i > 0 && <button type="button" className="sc-btn sc-btn--icon" aria-label={`Move slot ${i + 1} earlier`} onClick={() => void looks.move(bank.id, i, i - 1)}>←</button>}
              </li>
            ))}
          </ol>
          <p className="sc-hint">{BANK_SLOTS} slots. {s.program.bpm ? `Tempo ${Math.round(s.program.bpm)} BPM is used when a look is set to arrive on the beat or the bar.` : ''}</p>
        </>
      )}
    </div>
  );
}
