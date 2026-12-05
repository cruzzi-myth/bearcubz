import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { OverlayControls } from './OverlayControls';
import { OVERLAY_ROLES, type OverlayItem, type OverlayRole } from '../lib/graphics';
import { HOST_FOR_ROLE, PLACE_ACTIONS, type Role } from '../lib/universal';
import { useShow } from './shared';

const HOST_NAME = { L1: 'Behind the cinematic', L3: 'Atmosphere', L4: 'Foreground', L5: 'Branding' } as const;
/** An animation this small plays as its own file in the row; a big one shows its still thumbnail (an animated thumbnail would be as heavy as the show). */
const ANIMATED_THUMB_MAX = 8 * 1024 * 1024;

/** A short, animated preview of one instance's media: the original file as a blob URL, only while the row is on screen. */
function LiveThumb({ assetId }: { assetId: string }) {
  const { c, s } = useShow();
  const lib = c.universal;
  const state = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const overlayAsset = s.overlayLibrary.assets.find((a) => a.id === assetId);
  const variation = overlayAsset?.variations.find((v) => v.id === overlayAsset.activeId) ?? overlayAsset?.variations[0];
  const ual = variation ? state.assets.find((a) => a.fingerprint === variation.fingerprint || a.playback?.fingerprint === variation.fingerprint) : undefined;
  const [url, setUrl] = useState<{ href: string; video: boolean } | null>(null);
  const holder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = holder.current;
    if (!node || typeof IntersectionObserver === 'undefined') { setVisible(true); return undefined; }
    const watch = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    let made = '';
    let gone = false;
    setUrl(null);
    if (!visible || !ual || ual.bytes > ANIMATED_THUMB_MAX) return undefined;
    void lib.fileOf(ual).then((file) => { if (!file || gone) return; made = URL.createObjectURL(file); setUrl({ href: made, video: file.type.startsWith('video/') }); });
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [lib, ual, visible]);
  const still = ual ? state.thumbs[ual.id] : variation ? s.overlayLibrary.thumbs[variation.id] : undefined;
  return (
    <span className="sc-activeanim__thumb" ref={holder} aria-hidden="true">
      {url?.video ? <video src={url.href} muted loop autoPlay playsInline width={96} height={54} /> : url ? <img src={url.href} alt="" width={96} height={54} /> : still ? <img src={still} alt="" width={96} height={54} /> : null}
    </span>
  );
}

/**
 * Every animation on the picture right now, in one list. Each row can be turned on or off, duplicated, moved, given a different
 * placement (which moves it to that placement's layer), set up in full, saved as part of a look, or taken off the picture.
 * Taking one off the picture never deletes the media: the original stays in the Universal Visual Asset Library.
 */
export function ActiveAnimations() {
  const { c, s } = useShow();
  const items = s.overlays.filter((o) => o.kind === 'image' || o.kind === 'video');
  const [open, setOpen] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const saveLook = async () => {
    const out = await c.looks.save(name.trim() || 'Animation look', 'full', { overwrite: false });
    setMessage(out.ok ? `Saved “${name.trim() || 'Animation look'}” with every animation and its settings.` : out.exists ? 'A look with that name exists; choose another name.' : out.error);
  };
  const regroup = (item: OverlayItem, role: OverlayRole) => c.updateOverlay(item.id, { role, layer: HOST_FOR_ROLE[role as Role] ?? item.layer });
  return (
    <section className="sc-activeanim" data-testid="active-animations" aria-label="Active animations">
      <h3 className="sc-view__sub">Active animations <span className="sc-fx__count" data-testid="active-animations-count">{items.length}</span></h3>
      <p className="sc-hint">Everything animated that is on the picture. Taking one off the picture does not delete it: the original stays in the Library.</p>
      <ol className="sc-fx__list">
        {items.map((item, index) => (
          <li key={item.id} className={`sc-fx__row${item.visible ? ' is-on' : ''}`} data-testid={`active-anim-${item.id}`} data-name={item.name}>
            <div className="sc-fx__head">
              {item.assetId && <LiveThumb assetId={item.assetId} />}
              <button type="button" className="sc-layer__eye" aria-pressed={item.visible} aria-label={`${item.name} enabled`} title="Enable or disable" onClick={() => c.updateOverlay(item.id, { visible: !item.visible })}>{item.visible ? '●' : '○'}</button>
              <button type="button" className="sc-fx__name" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? null : item.id)}>
                <span>{item.name}</span>
                <small>{PLACE_ACTIONS[(item.role ?? 'overlay') as Role].replace(/^(Place as |Set as )/, '')} · {HOST_NAME[item.layer]}{item.locked ? ' · locked' : ''}{item.solo ? ' · solo' : ''}</small>
              </button>
              <select className="sc-select" aria-label={`${item.name} placement`} disabled={item.locked} value={item.role ?? 'overlay'} onChange={(e) => regroup(item, e.target.value as OverlayRole)}>
                {OVERLAY_ROLES.map((r) => <option key={r} value={r}>{PLACE_ACTIONS[r as Role].replace(/^(Place as |Set as )/, '')}</option>)}
              </select>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={index === 0 || item.locked} aria-label={`${item.name} move earlier`} onClick={() => c.moveOverlay(item.id, -1)}>↑</button>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={index === items.length - 1 || item.locked} aria-label={`${item.name} move later`} onClick={() => c.moveOverlay(item.id, 1)}>↓</button>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" aria-label={`${item.name} duplicate`} title="Duplicate (same media, its own settings)" onClick={() => c.duplicateOverlay(item.id)}>⧉</button>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={item.locked} aria-label={`${item.name} remove from the picture`} title="Remove from the picture (the media stays in the Library)" onClick={() => { c.removeOverlay(item.id); setMessage(`${item.name} is off the picture. The media is still in the Library.`); }}>×</button>
            </div>
            {open === item.id && <OverlayControls item={item} assets={s.overlayLibrary.assets} onChange={(patch) => c.updateOverlay(item.id, patch)} />}
          </li>
        ))}
        {!items.length && <li className="sc-hint" data-testid="active-animations-empty">No animation is on the picture. Place one from the Library or the animation browser.</li>}
      </ol>
      {message && <p className="sc-hint" role="status" data-testid="active-animations-message">{message}</p>}
      {items.length > 0 && (
        <div className="sc-row">
          <input className="sc-input" aria-label="Name for the animation look" placeholder="Name for this set of animations" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <button type="button" className="sc-btn sc-btn--small" data-testid="active-animations-save" onClick={() => void saveLook()}>Save configuration as a look</button>
        </div>
      )}
    </section>
  );
}
