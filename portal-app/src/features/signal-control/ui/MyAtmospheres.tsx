import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ARTWORK_ACCEPT } from './OverlayAssets';
import { AnimationBrowser } from './AnimationBrowser';
import { ImportQuality } from './ImportQuality';
import { OverlayControls } from './OverlayControls';
import { confirmAction } from './confirm';
import { megabytes } from './libraryShared';
import { useShow } from './shared';

export const MY_ATMOSPHERES = 'My Atmospheres';

/**
 * Your own animated textures laid over the picture: smoke, liquid, energy fields, particles, digital rain, lightning, cosmic
 * scenes. They are pictures and videos you imported, drawn by the overlay system with the controls an overlay has. They are
 * NOT shaders: the twelve programmable filters are a separate collection and the two can run together.
 */
export function MyAtmospheres() {
  const { c, s } = useShow();
  const lib = c.universal;
  const state = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const input = useRef<HTMLInputElement>(null);
  // Index existing media and record the roles its uses show (repairs older assets) whenever this section opens.
  useEffect(() => { void lib.refresh(); }, [lib]);
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  // Registered by role (set at import or by "use as"), so it does not matter which category or collection an asset sits in.
  const mine = state.assets.filter((a) => a.category === MY_ATMOSPHERES || a.collections.includes(MY_ATMOSPHERES) || lib.rolesFor(a).has('atmosphere'));
  // Animated assets that are not yet atmospheric textures (for example imported before the switch was on): one action registers them.
  // Only pictures that are overlay artwork are offered (a cinematic master video is never suggested as a texture).
  const repairable = lib.missingRole('atmosphere', state.assets).filter((a) => lib.rolesFor(a).has('overlay') && a.mediaKind !== 'video');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const register = async (ids: string[]) => {
    const out = await lib.enableRoles(ids, ['atmosphere']);
    setPicked(new Set());
    setMessage(`${out.registered} added to My Atmospheres${out.failed.length ? `; not added: ${out.failed[0]}` : ''}`);
  };
  const placed = s.overlays.filter((o) => o.role === 'atmosphere' && o.assetId);
  const working = state.items.find((i) => i.status === 'working');
  const done = state.items.filter((i) => ['done', 'skipped', 'failed', 'cancelled'].includes(i.status)).length;
  const failed = state.items.filter((i) => i.status === 'failed');

  const add = async (id: string, name: string) => {
    const out = await lib.useAs(id, 'atmosphere', { name });
    setMessage(out.ok ? `${name}: ${out.detail}` : `${name}: ${out.error}`);
  };

  return (
    <div className="sc-myatmos" data-testid="my-atmospheres">
      <p className="sc-hint">Your own animated textures: smoke, liquid, energy, particles, digital rain, lightning, cosmic scenes. Import a GIF, an animated WebP, a transparent video or a picture once, and lay it over the program. These are not the programmable filters; both kinds can run together within the performance limits.</p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="mine-import" onClick={() => input.current?.click()}>Import textures…</button>
        <input ref={input} type="file" multiple hidden accept={ARTWORK_ACCEPT} data-testid="mine-input" onChange={(e) => { const files = [...(e.target.files ?? [])]; if (files.length) lib.start(files, { category: MY_ATMOSPHERES, naming: 'describe', also: { cinematic: false, overlay: false, atmosphere: true } }); e.target.value = ''; }} />
        {state.items.length > 0 && <span className="sc-hint" data-testid="mine-summary">{done} of {state.items.length}{working ? ` · reading “${working.name}”` : state.running ? '' : ' · finished'}{failed.length ? ` · ${failed.length} not imported: ${failed[0].note}` : ''}</span>}
        {state.items.length > 0 && !state.running && <button type="button" className="sc-btn sc-btn--small" onClick={() => lib.clearFinished()}>Clear</button>}
      </div>
      <ImportQuality />
      {state.activity && <p className="sc-hint" role="status" data-testid="mine-activity">{state.activity}</p>}
      {message && <p className="sc-hint" role="status" data-testid="mine-message">{message}</p>}

      {repairable.length > 0 && (
        <div className="sc-hint" data-testid="mine-repair">
          <p>{repairable.length} animated asset{repairable.length === 1 ? ' is' : 's are'} in your library as overlay artwork or cinematics but not registered as atmospheric textures. Nothing is imported again; the same stored file is used.</p>
          <ul>
            {repairable.slice(0, 24).map((a) => (
              <li key={a.id}><label><input type="checkbox" checked={picked.has(a.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })} /> {a.name}</label></li>
            ))}
          </ul>
          <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="mine-repair-selected" disabled={!picked.size} onClick={() => void register([...picked])}>Add selected to My Atmospheres</button>{' '}
          <button type="button" className="sc-btn sc-btn--small" data-testid="mine-repair-all" onClick={() => void register(repairable.map((a) => a.id))}>Add all {repairable.length}</button>
        </div>
      )}
      <h3 className="sc-view__sub">My Atmospheres <span className="sc-fx__count">{mine.length}</span></h3>
      <ul className="sc-ual__grid" aria-label="My Atmospheres" data-testid="mine-grid">
        {mine.map((a) => (
          <li key={a.id} className="sc-ual__card" data-testid={`mine-${a.id}`}>
            <span className="sc-ual__pic">{state.thumbs[a.id] ? <img src={state.thumbs[a.id]} alt="" width={160} height={90} loading="lazy" /> : <span className="sc-fxb__wait">{a.mediaKind}</span>}</span>
            <strong>{a.name}</strong>
            <small>{a.mediaKind}{a.hasAlpha ? ' · transparent' : ''} · {a.width}×{a.height}{a.durationSec ? ` · ${a.durationSec.toFixed(1)} s` : ''} · {megabytes(a.bytes)}</small>
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-label={`Add ${a.name} to the picture`} onClick={() => void add(a.id, a.name)}>Add to the picture</button>
          </li>
        ))}
        {!mine.length && <li className="sc-hint">Nothing here yet. Import a texture, or open the visual asset library on the Library page and use any asset as an atmospheric texture.</li>}
      </ul>

      <details className="sc-hint">
        <summary>Browse every animation in the library</summary>
        <AnimationBrowser initial="atmospheres" testId="anim-browser-mine" />
      </details>
      <h3 className="sc-view__sub">On the picture now <span className="sc-fx__count" data-testid="mine-placed-count">{placed.length}</span></h3>
      <ol className="sc-fx__list" data-testid="mine-placed">
        {placed.map((item) => (
          <li key={item.id} className={`sc-fx__row${item.visible ? ' is-on' : ''}`} data-testid={`mine-item-${item.id}`}>
            <div className="sc-fx__head">
              <button type="button" className="sc-layer__eye" aria-pressed={item.visible} aria-label={`${item.name} visible`} onClick={() => c.updateOverlay(item.id, { visible: !item.visible })}>{item.visible ? '●' : '○'}</button>
              <button type="button" className="sc-fx__name" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? null : item.id)}><span>{item.name}</span><small>{item.blend} · {Math.round(item.opacity * 100)}% · {item.layer}{item.locked ? ' · locked' : ''}</small></button>
              <input type="range" className="sc-fx__quick" min={0} max={1} step={0.01} value={item.opacity} aria-label={`${item.name} opacity`} style={{ '--fill': `${item.opacity * 100}%` } as React.CSSProperties} disabled={item.locked} onChange={(e) => c.updateOverlay(item.id, { opacity: Number(e.target.value) })} />
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={item.locked} aria-label={`Remove ${item.name} from the picture`} onClick={() => c.removeOverlay(item.id)}>×</button>
            </div>
            {open === item.id && <OverlayControls item={item} assets={s.overlayLibrary.assets} onChange={(patch) => c.updateOverlay(item.id, patch)} />}
          </li>
        ))}
        {!placed.length && <li className="sc-hint">No texture is on the picture. Add one above.</li>}
      </ol>
    </div>
  );
}

/** Complete atmospheres: the programmable filters and the textures that are on now, saved together and recalled in one action. */
export function SavedAtmospheres() {
  const { c } = useShow();
  const looks = c.looks;
  const state = useSyncExternalStore(looks.subscribe, looks.getSnapshot);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const mine = state.configs.filter((k) => k.scope === 'atmosphere').sort((a, b) => a.name.localeCompare(b.name));
  const save = async () => {
    const out = await looks.save(name, 'atmosphere', { category: 'Atmospheres' });
    if (out.ok) { setMessage(`Saved “${name.trim()}”.`); return; }
    if (out.exists && (await confirmAction(`Replace the saved atmosphere “${name.trim()}” with what is on air now?`, 'Replace'))) setMessage((await looks.save(name, 'atmosphere', { overwrite: true, category: 'Atmospheres' })).ok ? 'Replaced.' : 'It could not be replaced.');
    else setMessage(out.exists ? 'Nothing was changed.' : out.error);
  };
  return (
    <div className="sc-myatmos" data-testid="saved-atmospheres">
      <p className="sc-hint">A complete atmosphere is the programmable filters that are in your chain plus the textures that are on the picture, saved together. Recalling it replaces the current atmosphere and leaves your cinematic, other effects and other overlays alone.</p>
      <div className="sc-row">
        <input className="sc-input" placeholder="Name this atmosphere" aria-label="Atmosphere name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={!name.trim()} data-testid="atmos-config-save" onClick={() => void save()}>Save the atmosphere on air</button>
      </div>
      {message && <p className="sc-hint" role="status" data-testid="atmos-config-message">{message}</p>}
      <ul className="sc-looks__list" data-testid="atmos-config-list">
        {mine.map((k) => (
          <li key={k.id} className="sc-row sc-looks__row" data-testid={`atmos-config-${k.id}`}>
            <span className="sc-looks__name"><strong>{k.name}</strong> <small className="sc-hint">{k.fx?.effects.length ?? 0} filters · {k.overlays.length} texture{k.overlays.length === 1 ? '' : 's'}</small></span>
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-label={`Apply ${k.name}`} onClick={() => { looks.recall(k.id, { when: 'now', crossfadeSec: 0 }); setMessage(`Applied “${k.name}”.`); }}>Apply</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Delete atmosphere ${k.name}`} onClick={() => { void confirmAction(`Delete the saved atmosphere “${k.name}”?`, 'Delete').then((ok) => { if (ok) void looks.remove(k.id); }); }}>Delete</button>
          </li>
        ))}
        {!mine.length && <li className="sc-hint">Nothing saved yet.</li>}
      </ul>
    </div>
  );
}
