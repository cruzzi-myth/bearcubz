import { useState, useSyncExternalStore } from 'react';
import {
  BORDER_BLENDS, BORDER_GEOMETRIES, BORDER_LIMITS, BORDER_POSITIONS, BORDER_STYLES, BORDER_STYLE_INFO, DEFAULT_BORDER, DEFAULT_EDGE, EDGE_LIMITS, EDGE_SHAPES, EDGE_SHAPE_LABELS, FEATHER_CURVES, FEATHER_CURVE_LABELS,
  normalizeBorder, normalizeEdge, setSide, type BorderSettings, type EdgeBorderKind, type EdgeSettings,
} from '../lib/edgeBorder';
import type { OverlayItem } from '../lib/graphics';
import { confirmAction } from './confirm';
import { previewBus } from './previewBus';
import { Slider, useShow } from './shared';

const px = (v: number) => `${Math.round(v)} px`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const BLEND_LABEL: Record<(typeof BORDER_BLENDS)[number], string> = { normal: 'Normal', screen: 'Screen', add: 'Add', multiply: 'Multiply', overlay: 'Overlay', difference: 'Difference' };

/** The save / apply / rename / duplicate / delete / reset / preview row shared by both sections. */
function ConfigBar({ kind, item, current, apply, reset }: { kind: EdgeBorderKind; item: OverlayItem; current: EdgeSettings | BorderSettings; apply: (saved: EdgeSettings | BorderSettings) => void; reset: () => void }) {
  const { c } = useShow();
  const lib = c.edgeBorders;
  const all = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const mine = all.filter((s) => s.kind === kind);
  const [chosen, setChosen] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const saved = mine.find((s) => s.id === chosen);
  const label = kind === 'edge' ? 'edge' : 'border';
  const say = (text: string) => setMessage(text);
  return (
    <div className="sc-ebconfig" data-testid={`${label}-configs`}>
      <div className="sc-row">
        <select className="sc-select" aria-label={`Saved ${label} configurations for ${item.name}`} data-testid={`${label}-saved`} value={chosen} onChange={(e) => setChosen(e.target.value)}>
          <option value="">Saved {label} configurations…</option>
          {mine.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button type="button" className="sc-btn sc-btn--small" disabled={!saved} data-testid={`${label}-apply`} onClick={() => { const s = mine.find((x) => x.id === chosen); const v = s && (kind === 'edge' ? s.edge : s.border); if (v) { apply(v); say(`Applied “${s!.name}” to ${item.name}. Only its ${label} changed.`); } }}>Apply</button>
        <button type="button" className="sc-btn sc-btn--small" disabled={!saved} onClick={() => { if (saved && name.trim()) { say(lib.rename(saved.id, name) ? `Renamed to “${name.trim()}”.` : 'It could not be renamed.'); setName(''); } else say('Type the new name in the box first.'); }}>Rename</button>
        <button type="button" className="sc-btn sc-btn--small" disabled={!saved} onClick={() => { const d = saved && lib.duplicate(saved.id); say(d ? `Duplicated as “${d.name}”.` : 'It could not be duplicated.'); }}>Duplicate</button>
        <button type="button" className="sc-btn sc-btn--small sc-btn--warn" disabled={!saved} onClick={() => { if (saved) void confirmAction(`Delete the saved ${label} configuration “${saved.name}”? Animations that use its settings keep them.`, 'Delete').then((yes) => { if (yes) { lib.remove(saved.id); setChosen(''); say('Deleted.'); } }); }}>Delete</button>
      </div>
      <div className="sc-row">
        <input className="sc-input" aria-label={`Name for the ${label} configuration`} data-testid={`${label}-name`} placeholder="Name (to save, or to rename the one chosen)" value={name} maxLength={56} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={!name.trim()} data-testid={`${label}-save`} onClick={() => { const out = lib.save(kind, name, current); if (out.ok) { setChosen(out.saved.id); say(`Saved “${out.saved.name}”.`); setName(''); } else say(out.error); }}>Save current</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid={`${label}-reset`} onClick={reset}>Reset to defaults</button>
        <button type="button" className="sc-btn sc-btn--small" disabled={!previewBus.open} title={previewBus.open ? 'Shows this animation off air with these settings' : 'Open Engine → Overlays to preview off air'} data-testid={`${label}-preview`} onClick={() => previewBus.open?.([{ ...structuredClone(item) }])}>Preview off air</button>
      </div>
      {message && <p className="sc-hint" role="status" data-testid={`${label}-message`}>{message}</p>}
    </div>
  );
}

/**
 * Edge blending and border styling for one animation instance. Two independent sections, both collapsed until opened. They
 * change only this instance: the underlying media is never copied, and the other instances of it are untouched.
 */
export function EdgeBorderControls({ item, onChange }: { item: OverlayItem; onChange: (patch: Partial<OverlayItem>) => void }) {
  const e: EdgeSettings = item.edge ?? DEFAULT_EDGE;
  const b: BorderSettings = item.border ?? DEFAULT_BORDER;
  const setEdge = (patch: Partial<EdgeSettings>) => onChange({ edge: normalizeEdge({ ...e, ...patch }) });
  const setBorder = (patch: Partial<BorderSettings>) => onChange({ border: normalizeBorder({ ...b, ...patch }) });
  const label = (what: string) => `${item.name} ${what}`;
  const sidesApply = e.shape === 'rect' || e.shape === 'rounded';
  const info = BORDER_STYLE_INFO[b.style];
  return (
    <div className="sc-edgeborder" data-testid="edge-border">
      <details className="sc-ovgroup" data-testid="edge-section">
        <summary>Edge blending{e.on ? ' · on' : ''}</summary>
        <div className="sc-ovcontrols">
          <label className="sc-field"><span>Edge blending</span><input type="checkbox" className="sc-switch" aria-label={label('edge blending')} checked={e.on} onChange={(ev) => setEdge({ on: ev.target.checked })} /></label>
          <label className="sc-field"><span>Shape</span><select className="sc-select" aria-label={label('edge shape')} value={e.shape} onChange={(ev) => setEdge({ shape: ev.target.value as EdgeSettings['shape'] })}>{EDGE_SHAPES.map((s) => <option key={s} value={s}>{EDGE_SHAPE_LABELS[s]}</option>)}</select></label>
          <Slider label={label('feather width')} value={e.feather} min={EDGE_LIMITS.feather[0]} max={EDGE_LIMITS.feather[1]} step={1} format={px} onChange={(v) => setEdge({ feather: v })} />
          <Slider label={label('edge blur')} value={e.blur} min={EDGE_LIMITS.blur[0]} max={EDGE_LIMITS.blur[1]} step={0.5} format={px} onChange={(v) => setEdge({ blur: v })} />
          <Slider label={label('edge opacity')} value={e.opacity} min={0} max={1} step={0.01} format={pct} onChange={(v) => setEdge({ opacity: v })} />
          <label className="sc-field"><span>Falloff curve</span><select className="sc-select" aria-label={label('feather curve')} value={e.curve} onChange={(ev) => setEdge({ curve: ev.target.value as EdgeSettings['curve'] })}>{FEATHER_CURVES.map((c) => <option key={c} value={c}>{FEATHER_CURVE_LABELS[c]}</option>)}</select></label>
          <Slider label={label('edge corner radius')} value={e.radius} min={EDGE_LIMITS.radius[0]} max={EDGE_LIMITS.radius[1]} step={1} format={(v) => `${Math.round(v)}%`} onChange={(v) => setEdge({ radius: v })} />
          <p className="sc-hint">The centre of the picture is never blurred: only the band the feather reaches in from the edge. Transparency in the picture is kept.</p>
          <fieldset className="sc-ovgroup" disabled={!sidesApply}>
            <legend>Sides {sidesApply ? '' : '(rectangles only)'}</legend>
            <label className="sc-field"><span>Linked</span><input type="checkbox" className="sc-switch" aria-label={label('edges linked')} checked={e.linked} onChange={(ev) => setEdge({ linked: ev.target.checked })} /></label>
            {(['top', 'bottom', 'left', 'right'] as const).map((side) => <Slider key={side} label={label(`${side} edge`)} value={e[side]} min={0} max={1} step={0.01} format={pct} onChange={(v) => onChange({ edge: normalizeEdge(setSide(e, side, v)) })} />)}
          </fieldset>
          <ConfigBar kind="edge" item={item} current={e} apply={(s) => onChange({ edge: normalizeEdge({ ...(s as EdgeSettings), on: true }) })} reset={() => onChange({ edge: undefined })} />
        </div>
      </details>
      <details className="sc-ovgroup" data-testid="border-section">
        <summary>Border styling{b.on ? ` · ${info.label}` : ''}</summary>
        <div className="sc-ovcontrols">
          <label className="sc-field"><span>Border</span><input type="checkbox" className="sc-switch" aria-label={label('border')} checked={b.on} onChange={(ev) => setBorder({ on: ev.target.checked })} /></label>
          <label className="sc-field"><span>Style</span><select className="sc-select" aria-label={label('border style')} value={b.style} onChange={(ev) => setBorder({ style: ev.target.value as BorderSettings['style'] })}>{BORDER_STYLES.map((s) => <option key={s} value={s}>{BORDER_STYLE_INFO[s].label}</option>)}</select></label>
          <p className="sc-hint" data-testid="border-style-hint">{info.hint}{info.moves ? ' Moves.' : ''}</p>
          <label className="sc-field"><span>Follows</span><select className="sc-select" aria-label={label('border geometry')} value={b.geometry} onChange={(ev) => setBorder({ geometry: ev.target.value as BorderSettings['geometry'] })}>{BORDER_GEOMETRIES.map((g) => <option key={g} value={g}>{g === 'canvas' ? 'The picture’s frame (canvas border)' : 'The visible subject (alpha silhouette)'}</option>)}</select></label>
          <Slider label={label('border thickness')} value={b.thickness} min={BORDER_LIMITS.thickness[0]} max={BORDER_LIMITS.thickness[1]} step={0.5} format={px} onChange={(v) => setBorder({ thickness: v })} />
          <label className="sc-field"><span>Colour</span><input type="color" className="sc-color" aria-label={label('border colour')} value={b.color} onChange={(ev) => setBorder({ color: ev.target.value })} /></label>
          <label className="sc-field"><span>Second colour</span><input type="color" className="sc-color" aria-label={label('border second colour')} value={b.color2} onChange={(ev) => setBorder({ color2: ev.target.value })} /></label>
          <Slider label={label('border opacity')} value={b.opacity} min={0} max={1} step={0.01} format={pct} onChange={(v) => setBorder({ opacity: v })} />
          <label className="sc-field"><span>Position</span><select className="sc-select" aria-label={label('border position')} value={b.position} onChange={(ev) => setBorder({ position: ev.target.value as BorderSettings['position'] })}>{BORDER_POSITIONS.map((p) => <option key={p} value={p}>{p === 'center' ? 'Centred on the edge' : p === 'inside' ? 'Inside' : 'Outside'}</option>)}</select></label>
          <Slider label={label('border corner radius')} value={b.radius} min={BORDER_LIMITS.radius[0]} max={BORDER_LIMITS.radius[1]} step={1} format={(v) => `${Math.round(v)}%`} onChange={(v) => setBorder({ radius: v })} />
          <Slider label={label('border glow')} value={b.glow} min={0} max={1} step={0.01} format={pct} onChange={(v) => setBorder({ glow: v })} />
          <label className="sc-field"><span>Glow colour</span><input type="color" className="sc-color" aria-label={label('border glow colour')} value={b.glowColor} onChange={(ev) => setBorder({ glowColor: ev.target.value })} /></label>
          <Slider label={label('border glow radius')} value={b.glowRadius} min={BORDER_LIMITS.glowRadius[0]} max={BORDER_LIMITS.glowRadius[1]} step={1} format={px} onChange={(v) => setBorder({ glowRadius: v })} />
          <Slider label={label('border animation speed')} value={b.speed} min={BORDER_LIMITS.speed[0]} max={BORDER_LIMITS.speed[1]} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setBorder({ speed: v })} />
          <Slider label={label('border intensity')} value={b.intensity} min={0} max={1} step={0.01} format={pct} onChange={(v) => setBorder({ intensity: v })} />
          <label className="sc-field"><span>Blend mode</span><select className="sc-select" aria-label={label('border blend mode')} value={b.blend} onChange={(ev) => setBorder({ blend: ev.target.value as BorderSettings['blend'] })}>{BORDER_BLENDS.map((m) => <option key={m} value={m}>{BLEND_LABEL[m]}</option>)}</select></label>
          {b.geometry === 'silhouette' && <p className="sc-hint">Silhouette borders are built from the picture’s own transparency. Dashed, dotted, glitch and HUD show as a broken outline; Chrome, Gradient and Holographic change colour instead of sweeping.</p>}
          <p className="sc-hint">Link audio to border thickness, colour, glow, glow radius, opacity, speed and edge feathering in the links below. With flash safety on they can brighten and move only a little.</p>
          <ConfigBar kind="border" item={item} current={b} apply={(s) => onChange({ border: normalizeBorder({ ...(s as BorderSettings), on: true }) })} reset={() => onChange({ border: undefined })} />
        </div>
      </details>
    </div>
  );
}
