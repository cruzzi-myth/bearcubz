import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { PlacementMenu } from './PlacementMenu';
import { ROLE_LABELS, browse, isAnimated, type Collection, type Facts, type Query, type Role, type UniversalAsset } from '../lib/universal';
import { megabytes } from './libraryShared';
import { useShow } from './shared';

export type BrowserTab = 'all' | 'overlays' | 'atmospheres' | 'backgrounds' | 'foregrounds' | 'branding' | 'reactive' | 'favorites';
const TABS: { id: BrowserTab; label: string; collection: Collection }[] = [
  { id: 'all', label: 'All animations', collection: 'animated' }, { id: 'overlays', label: 'Overlays', collection: 'overlays' }, { id: 'atmospheres', label: 'Atmospheres', collection: 'atmospheres' },
  { id: 'backgrounds', label: 'Backgrounds', collection: 'backgrounds' }, { id: 'foregrounds', label: 'Foregrounds', collection: 'foregrounds' }, { id: 'branding', label: 'Branding', collection: 'branding' },
  { id: 'reactive', label: 'Reactive visuals', collection: 'reactive' }, { id: 'favorites', label: 'Favorites', collection: 'favorites' },
];
const PAGE = 24;

/**
 * The one way to look through every animation, from any section that needs one. The Universal Visual Asset Library is the
 * only source: nothing is copied or stored again here. Shows the asset's descriptive name (never the stored file name).
 */
export function AnimationBrowser({ initial = 'all', testId = 'anim-browser' }: { initial?: BrowserTab; testId?: string }) {
  const { c } = useShow();
  const lib = c.universal;
  const state = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const [tab, setTab] = useState<BrowserTab>(initial);
  const [text, setText] = useState('');
  const [category, setCategory] = useState('all');
  const [collection, setCollection] = useState('');
  const [tag, setTag] = useState('');
  const [animatedOnly, setAnimatedOnly] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { void lib.refresh(); }, [lib]);

  const categories = useMemo(() => [...new Set(state.assets.map((a) => a.category))].sort(), [state.assets]);
  const collections = useMemo(() => [...new Set(state.assets.flatMap((a) => a.collections))].sort(), [state.assets]);
  const tags = useMemo(() => [...new Set(state.assets.flatMap((a) => a.tags))].sort(), [state.assets]);
  const shown = useMemo(() => {
    const def = TABS.find((t) => t.id === tab)!;
    const q: Query = { text, collection: collection ? (`mine:${collection}` as const) : def.collection, category, kind: 'all', sort: 'name', descending: false };
    const facts = (a: UniversalAsset): Facts => ({ roles: lib.rolesFor(a), missing: false });
    let list = browse(state.assets, facts, q);
    // A role tab and a collection can both apply: the collection narrows the role.
    if (collection && tab !== 'all' && tab !== 'favorites') { const role = ({ overlays: 'overlay', atmospheres: 'atmosphere', backgrounds: 'background', foregrounds: 'foreground', branding: 'branding', reactive: 'reactive' } as Record<string, Role>)[tab]; list = list.filter((a) => lib.rolesFor(a).has(role)); }
    if (tab === 'favorites') list = list.filter((a) => a.favorite);
    if (animatedOnly && tab !== 'all') list = list.filter(isAnimated);
    if (tag) list = list.filter((a) => a.tags.includes(tag));
    return list;
    // roles come from the library's uses as well as the records
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lib, state.assets, tab, text, category, collection, tag, animatedOnly]);

  return (
    <section className="sc-animbrowser" data-testid={testId} aria-label="Animation browser">
      <div role="tablist" className="sc-tabs" aria-label="Animation sections">
        {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`sc-tab${tab === t.id ? ' is-active' : ''}`} data-testid={`${testId}-tab-${t.id}`} onClick={() => { setTab(t.id); setLimit(PAGE); }}>{t.label}</button>)}
      </div>
      <div className="sc-row sc-ual__bar">
        <input className="sc-input" type="search" placeholder="Search names, tags, categories" aria-label="Search animations" data-testid={`${testId}-search`} value={text} maxLength={60} onChange={(e) => { setText(e.target.value); setLimit(PAGE); }} />
        <select className="sc-select" aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="all">All categories</option>{categories.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        <select className="sc-select" aria-label="Collection" value={collection} onChange={(e) => setCollection(e.target.value)}><option value="">All collections</option>{collections.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        <select className="sc-select" aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">All tags</option>{tags.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        {tab !== 'all' && <label className="sc-field"><span>Animated only</span><input type="checkbox" className="sc-switch" aria-label="Animated only" checked={animatedOnly} onChange={(e) => setAnimatedOnly(e.target.checked)} /></label>}
        <span className="sc-hint" data-testid={`${testId}-count`}>{shown.length} shown</span>
      </div>
      <ul className="sc-ual__grid" aria-label="Animations" data-testid={`${testId}-grid`}>
        {shown.slice(0, limit).map((a) => (
          <li key={a.id} className="sc-ual__card" data-testid={`${testId}-card-${a.id}`} data-name={a.name}>
            <span className="sc-ual__pic">{state.thumbs[a.id] ? <img src={state.thumbs[a.id]} alt="" width={160} height={90} loading="lazy" /> : <span className="sc-fxb__wait">{a.mediaKind}</span>}</span>
            <strong title={a.name}>{a.name}</strong>
            <small>{a.mediaKind}{a.hasAlpha ? ' · transparent' : ''}{a.durationSec ? ` · ${a.durationSec.toFixed(1)} s` : ''} · {megabytes(a.bytes)}{a.favorite ? ' · ★' : ''}</small>
            <small>{[...lib.rolesFor(a)].map((r) => ROLE_LABELS[r]).join(', ') || 'No role yet'}</small>
            <div className="sc-row">
              <button type="button" className="sc-btn sc-btn--icon" aria-pressed={a.favorite} aria-label={`${a.favorite ? 'Remove' : 'Add'} ${a.name} ${a.favorite ? 'from' : 'to'} favorites`} onClick={() => void lib.toggleFavorite(a.id)}>{a.favorite ? '★' : '☆'}</button>
              <button type="button" className="sc-btn sc-btn--small" aria-expanded={open === a.id} aria-label={`Placement options for ${a.name}`} onClick={() => setOpen(open === a.id ? null : a.id)}>Use…</button>
            </div>
            {open === a.id && <PlacementMenu asset={a} name={a.name} testId={`${testId}-place-${a.id}`} />}
          </li>
        ))}
        {!shown.length && <li className="sc-hint" data-testid={`${testId}-empty`}>Nothing here. Import animations on the Library page (Visual assets), and switch on the roles you want; they appear here and in every section that uses them.</li>}
      </ul>
      {shown.length > limit && <button type="button" className="sc-btn sc-btn--small" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button>}
    </section>
  );
}
