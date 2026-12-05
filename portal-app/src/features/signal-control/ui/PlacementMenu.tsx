import { useState } from 'react';
import { OverlayControls } from './OverlayControls';
import { PLACE_ACTIONS, ROLES, roleSupport, type Role, type UniversalAsset } from '../lib/universal';
import { useShow } from './shared';

/** The placements an animation offers, in the order the operator sees them. Each is a role, except the two that act on a cinematic. */
export type Placement = Exclude<Role, 'variation'> | 'cue-next';
const PLACEMENTS: Placement[] = ['overlay', 'atmosphere', 'background', 'foreground', 'branding', 'reactive', 'transition', 'cue', 'cinematic', 'cue-next'];
const LABEL: Record<Placement, string> = {
  ...PLACE_ACTIONS, cinematic: 'Play as cinematic', 'cue-next': 'Cue as next cinematic',
  transition: 'Set as transition (hidden until shown)', cue: 'Set as cue asset (hidden until shown)',
} as Record<Placement, string>;
const LAYERS: { id: '' | 'L1' | 'L3' | 'L4' | 'L5'; label: string }[] = [
  { id: '', label: 'Layer: automatic for this placement' }, { id: 'L1', label: 'Behind the cinematic' }, { id: 'L3', label: 'Atmosphere layer' },
  { id: 'L4', label: 'Foreground / overlay layer' }, { id: 'L5', label: 'Branding layer (on top)' },
];
const KEY = 'sc5.placement';

/**
 * One control for every animation: choose what it is for, and which layer it goes on, then activate. It replaces a bare
 * "Place" button. The asset can be given as a library record or, from the overlay list, by the overlay artwork's file identity.
 * Right after an overlay-type placement the new instance's controls open (layer, position, scale, rotation, opacity, blend,
 * speed, loop, fit, tint, blur, glow, fades, audio links, lock, solo), so it can be set up straight away.
 */
export function PlacementMenu({ asset, fingerprint, name, testId, showControls = true }: { asset?: UniversalAsset; fingerprint?: string; name: string; testId: string; showControls?: boolean }) {
  const { c, s } = useShow();
  const lib = c.universal;
  const [placement, setPlacement] = useState<Placement>(() => { try { return (window.sessionStorage.getItem(KEY) as Placement) || 'overlay'; } catch { return 'overlay'; } });
  const [layer, setLayer] = useState<'' | 'L1' | 'L3' | 'L4' | 'L5'>('');
  const [message, setMessage] = useState('');
  const [placed, setPlaced] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choose = (next: Placement) => { setPlacement(next); try { window.sessionStorage.setItem(KEY, next); } catch { /* a convenience only */ } };

  const find = (): UniversalAsset | undefined => asset ?? lib.getSnapshot().assets.find((a) => a.fingerprint === fingerprint || a.playback?.fingerprint === fingerprint);
  const resolve = async (): Promise<UniversalAsset | undefined> => { const known = find(); if (known) return known; await lib.refresh(); return find(); };
  const current = find();
  const role = (placement === 'cue-next' ? 'cinematic' : placement) as Role;
  const support = current ? roleSupport(current, role) : { ok: true as const };
  const isPicture = placement !== 'cinematic' && placement !== 'cue-next';

  const go = async () => {
    setBusy(true); setMessage('');
    try {
      const target = await resolve();
      if (!target) { setMessage('That media is not in the library yet. Open the Library page once so it is indexed.'); return; }
      const out = await lib.useAs(target.id, role, { name: target.name, ...(layer && isPicture ? { layer } : {}) });
      if (!out.ok) { setMessage(out.error); return; }
      if (placement === 'cinematic' && out.presetId) { c.selectPreset(out.presetId); setMessage(`${target.name}: playing as a cinematic.`); return; }
      if (placement === 'cue-next' && out.presetId) { c.cueNext(out.presetId); setMessage(`${target.name}: cued as the next cinematic.`); return; }
      setMessage(`${target.name}: ${out.detail}`);
      if (out.itemId) setPlaced(out.itemId);
    } finally { setBusy(false); }
  };
  const item = placed ? s.overlays.find((o) => o.id === placed) : undefined;

  return (
    <div className="sc-place" data-testid={testId}>
      <div className="sc-row">
        <select className="sc-select" aria-label={`Placement for ${name}`} data-testid={`${testId}-placement`} value={placement} onChange={(e) => choose(e.target.value as Placement)}>
          {PLACEMENTS.map((p) => {
            const why = current && p !== 'cue-next' ? roleSupport(current, (p === 'cinematic' ? 'cinematic' : p) as Role) : { ok: true as const };
            return <option key={p} value={p} disabled={!why.ok}>{LABEL[p]}{!why.ok ? ' (not for this file)' : ''}</option>;
          })}
        </select>
        {isPicture && (
          <select className="sc-select" aria-label={`Layer for ${name}`} data-testid={`${testId}-layer`} value={layer} onChange={(e) => setLayer(e.target.value as typeof layer)}>
            {LAYERS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        )}
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid={`${testId}-go`} disabled={busy || !support.ok} title={!support.ok ? support.why : undefined} aria-label={`${LABEL[placement]}: ${name}`} onClick={() => void go()}>{busy ? 'Working…' : placement === 'cinematic' ? 'Play' : placement === 'cue-next' ? 'Cue' : 'Place'}</button>
      </div>
      {message && <p className="sc-hint" role="status" data-testid={`${testId}-message`}>{message}</p>}
      {showControls && item && (
        <div className="sc-place__controls" data-testid={`${testId}-controls`}>
          <div className="sc-row"><strong>Just placed: {item.name}</strong><button type="button" className="sc-btn sc-btn--small" onClick={() => setPlaced(null)}>Done</button></div>
          <OverlayControls item={item} assets={s.overlayLibrary.assets} onChange={(patch) => c.updateOverlay(item.id, patch)} />
        </div>
      )}
    </div>
  );
}

export const PLACEMENT_ROLES = ROLES;
