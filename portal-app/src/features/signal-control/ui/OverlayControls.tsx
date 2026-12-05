// Every independent control of one overlay. Used both for the look on air and in the off-air editor.
import { CURVES, SOURCE_LABELS } from '../fx/registry';
import { generatorById, type GeneratorParam, type GeneratorValue } from '../lib/generators';
import {
  FONTS, MAX_OVERLAY_MODS, OVERLAY_BLENDS, OVERLAY_FITS, OVERLAY_FIT_LABELS, OVERLAY_HOSTS, OVERLAY_ROLES, OVERLAY_SOURCES, OVERLAY_SOURCE_LABELS, OVERLAY_TARGETS, TINT_MODES, VARIANTS, overlayMod, overlayTarget, restingValue,
  type OverlayItem, type OverlayMod, type OverlayTarget,
} from '../lib/graphics';
import { variationFor, type OverlayAsset } from '../lib/overlayAssets';
import { EdgeBorderControls } from './EdgeBorderControls';
import { MediaSyncControls, useInstanceMedia } from './MediaSyncControls';
import { Icon, useShow } from './shared';

export const HOST_LABEL = { L1: 'behind the cinematic (L1 Background)', L3: 'above L3 Reactive', L4: 'above L4 Effects', L5: 'with L5 Branding' } as const;

export function Range({ label, text, value, min, max, step, onChange, suffix = '' }: { label: string; text?: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <label className="sc-fx__range">
      <span>{text ?? label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{step < 1 ? Math.round(value * 100) / 100 : value}{suffix}</output>
    </label>
  );
}

function Param({ label, text, param, value, onChange }: { label: string; text: string; param: GeneratorParam; value: GeneratorValue; onChange: (v: GeneratorValue) => void }) {
  if (param.type === 'float') return <Range label={label} text={text} min={param.min} max={param.max} step={param.step} value={value as number} onChange={onChange} />;
  if (param.type === 'choice') return <label className="sc-fx__field"><span>{text}</span><select className="sc-select" aria-label={label} value={value as string} onChange={(e) => onChange(e.target.value)}>{param.options.map((o) => <option key={o}>{o}</option>)}</select></label>;
  if (param.type === 'color') return <label className="sc-fx__field"><span>{text}</span><input type="color" aria-label={label} value={value as string} onChange={(e) => onChange(e.target.value)} /></label>;
  if (param.type === 'bool') return <label className="sc-fx__field"><span>{text}</span><input type="checkbox" className="sc-switch" aria-label={label} checked={value as boolean} onChange={(e) => onChange(e.target.checked)} /></label>;
  return <label className="sc-fx__field"><span>{text}</span><input className="sc-input" aria-label={label} value={value as string} maxLength={param.maxLength} onChange={(e) => onChange(e.target.value)} /></label>;
}

const targetsFor = (item: OverlayItem) => OVERLAY_TARGETS.filter((t) => t.id !== 'energy' || item.kind === 'generator');
const sourceLabel = (source: OverlayMod['source']) => (source === 'manual' ? OVERLAY_SOURCE_LABELS.manual : source === 'bpm' ? OVERLAY_SOURCE_LABELS.bpm : SOURCE_LABELS[source]);

/** A starting point for a new link: it moves the target around where it already is. */
function suggestedMod(item: OverlayItem, target: OverlayTarget): OverlayMod {
  const rest = restingValue(item, target);
  if (target === 'opacity') return overlayMod(target, 'bass', Math.round(rest * 0.6 * 100) / 100, rest);
  if (target === 'energy') return overlayMod(target, 'bass', 0.2, 1);
  if (target === 'scale') return overlayMod(target, 'bass', 1, 1.12);
  if (target === 'speed') return overlayMod(target, 'level', 0.6, 2, { smoothing: 0.8 });
  if (target === 'rotation') return overlayMod(target, 'manual', -45, 45);
  return overlayMod(target, 'manual', -15, 15);
}

function Links({ item, onChange }: { item: OverlayItem; onChange: (mods: OverlayMod[]) => void }) {
  const free = targetsFor(item).filter((t) => !item.mods.some((m) => m.target === t.id));
  const set = (index: number, patch: Partial<OverlayMod>) => onChange(item.mods.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  return (
    <div className="sc-ovlinks">
      <div className="sc-fx__mod-head">
        <strong>Sound, tempo and manual links</strong>
        {item.mods.length < MAX_OVERLAY_MODS && free.length > 0 && (
          <select className="sc-select" aria-label={`${item.name} add a link`} value="" onChange={(e) => { if (e.target.value) onChange([...item.mods, suggestedMod(item, e.target.value as OverlayTarget)]); }}>
            <option value="">Add a link to…</option>
            {free.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        )}
      </div>
      {item.mods.map((mod, index) => {
        const target = overlayTarget(mod.target)!;
        const label = (what: string) => `${item.name} ${target.label} link ${what}`;
        return (
          <div className="sc-fx__mod" key={mod.target} data-testid={`link-${mod.target}`}>
            <div className="sc-fx__mod-head">
              <strong>{target.label}</strong><span>from</span>
              <select className="sc-select" aria-label={label('source')} value={mod.source} onChange={(e) => set(index, { source: e.target.value as OverlayMod['source'] })}>{OVERLAY_SOURCES.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}</select>
              <select className="sc-select" aria-label={label('response curve')} value={mod.curve} onChange={(e) => set(index, { curve: e.target.value as OverlayMod['curve'] })}>{CURVES.map((c) => <option key={c}>{c}</option>)}</select>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" aria-label={label('unlink')} title="Remove this link" onClick={() => onChange(item.mods.filter((_, i) => i !== index))}><Icon name="close" size={12} /></button>
            </div>
            <Range label={label('lower limit')} text="At silence (limit)" min={target.min} max={target.max} step={target.step} value={mod.min} onChange={(min) => set(index, { min })} />
            <Range label={label('upper limit')} text="At full signal (limit)" min={target.min} max={target.max} step={target.step} value={mod.max} onChange={(max) => set(index, { max })} />
            <Range label={label('amount')} text="Amount" min={0} max={1} step={0.05} value={mod.amount} onChange={(amount) => set(index, { amount })} />
            {mod.source !== 'manual' && <Range label={label('sensitivity')} text="Sensitivity" min={0.25} max={4} step={0.05} value={mod.sensitivity} onChange={(sensitivity) => set(index, { sensitivity })} suffix="×" />}
            <Range label={label('smoothing')} text="Smoothing" min={0} max={0.95} step={0.01} value={mod.smoothing} onChange={(smoothing) => set(index, { smoothing })} />
          </div>
        );
      })}
      {item.mods.length === 0 && <p className="sc-hint">No links: every value stays where you set it.</p>}
    </div>
  );
}

/** Tempo-synchronised playback for one animation: inherits the workstation setting unless it says otherwise. */
function InstanceSync({ item, onChange }: { item: OverlayItem; onChange: (patch: Partial<OverlayItem>) => void }) {
  const { s } = useShow();
  const media = useInstanceMedia(item);
  return <MediaSyncControls scope="instance" level={item.sync} above={[{ name: 'the workstation', level: s.program.mediaSync }]} onChange={(next) => onChange({ sync: next })} kind={media.kind} durationSec={media.durationSec} instance={item} testId="instance-sync" />;
}

export function OverlayControls({ item, assets, onChange }: { item: OverlayItem; assets: readonly OverlayAsset[]; onChange: (patch: Partial<OverlayItem>) => void }) {
  const label = (what: string) => `${item.name} ${what}`;
  const asset = item.assetId ? assets.find((a) => a.id === item.assetId) : undefined;
  const variation = variationFor(asset, item.variationId);
  const definition = item.kind === 'generator' ? generatorById(item.generator) : undefined;
  const moves = definition !== undefined || item.kind === 'video' || item.kind === 'hud' || item.kind === 'atmosphere' || variation?.kind === 'animation';
  const vector = item.kind === 'shape' || item.kind === 'hud' || item.kind === 'atmosphere';
  const locked = item.locked === true;
  const picture = item.kind === 'image' || item.kind === 'video';
  return (
    <div className="sc-fx__body">
      <div className="sc-row sc-ov__state">
        {picture && <label className="sc-field"><span>Used as</span><select className="sc-select" aria-label={label('role')} value={item.role ?? 'overlay'} onChange={(e) => onChange({ role: e.target.value as OverlayItem['role'] })}>{OVERLAY_ROLES.map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}</select></label>}
        {picture && <label className="sc-field"><span>Fill</span><select className="sc-select" aria-label={label('fit')} value={item.fit ?? ''} onChange={(e) => onChange({ fit: (e.target.value || undefined) as OverlayItem['fit'] })}><option value="">Natural size</option>{OVERLAY_FITS.map((f) => <option key={f} value={f}>{OVERLAY_FIT_LABELS[f]}</option>)}</select></label>}
        <label className="sc-field"><span>Lock</span><input type="checkbox" className="sc-switch" aria-label={label('lock')} checked={locked} onChange={(e) => onChange({ locked: e.target.checked || undefined })} /></label>
        <label className="sc-field"><span>Solo</span><input type="checkbox" className="sc-switch" aria-label={label('solo')} checked={item.solo === true} onChange={(e) => onChange({ solo: e.target.checked || undefined })} /></label>
        <button type="button" className="sc-btn sc-btn--small" disabled={locked} aria-label={label('reset')} title="Back to the starting placement, look and movement; the artwork stays" onClick={() => onChange(RESET)}>Reset</button>
      </div>
      <fieldset className="sc-ovlock" disabled={locked}>
      <label className="sc-fx__field"><span>Name</span><input className="sc-input" aria-label={label('name')} defaultValue={item.name} maxLength={60} onBlur={(e) => { if (e.target.value.trim() && e.target.value !== item.name) onChange({ name: e.target.value.trim() }); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></label>
      {asset && asset.variations.length > 1 && (
        <label className="sc-fx__field"><span>Variation</span>
          <select className="sc-select" aria-label={label('variation')} value={item.variationId ?? ''} onChange={(e) => onChange({ variationId: e.target.value || undefined })}>
            <option value="">Library choice</option>
            {asset.variations.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </label>
      )}
      {definition && (
        <fieldset className="sc-ovgroup"><legend>{definition.name}</legend>
          <p className="sc-hint">{definition.hint}</p>
          {definition.params.map((param) => <Param key={param.id} label={label(param.label.toLowerCase())} text={param.label} param={param} value={item.params![param.id]} onChange={(value) => onChange({ params: { ...item.params, [param.id]: value } })} />)}
          <Range label={label('energy')} text={`Energy: ${definition.energy.toLowerCase()}`} min={0} max={1} step={0.01} value={item.energy} onChange={(energy) => onChange({ energy })} />
        </fieldset>
      )}
      {item.kind === 'text' && (
        <>
          <label className="sc-fx__field"><span>Text</span><input className="sc-input" aria-label={label('text')} value={item.text} maxLength={80} onChange={(e) => onChange({ text: e.target.value })} /></label>
          <label className="sc-fx__field"><span>Typeface</span><select className="sc-select" aria-label={label('typeface')} value={item.font} onChange={(e) => onChange({ font: e.target.value as OverlayItem['font'] })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select></label>
          <Range label={label('letter spacing')} text="Letter spacing" min={0} max={80} step={1} value={item.tracking ?? 0} onChange={(tracking) => onChange({ tracking })} />
        </>
      )}
      {vector && <label className="sc-fx__field"><span>Design</span><select className="sc-select" aria-label={label('design')} value={item.variant} onChange={(e) => onChange({ variant: e.target.value })}>{VARIANTS[item.kind as 'shape' | 'hud' | 'atmosphere'].map((v) => <option key={v}>{v}</option>)}</select></label>}
      {item.color !== undefined && (
        <>
          <label className="sc-fx__field"><span>Colour</span><input type="color" aria-label={label('colour')} value={item.color} onChange={(e) => onChange({ color: e.target.value })} /></label>
          <label className="sc-fx__field"><span>Glow</span><input type="checkbox" className="sc-switch" aria-label={label('glow')} checked={item.glow} onChange={(e) => onChange({ glow: e.target.checked })} /></label>
        </>
      )}
      <fieldset className="sc-ovgroup"><legend>Placement</legend>
        <Range label={label('horizontal position')} text="Horizontal position" min={-20} max={120} step={0.5} value={item.x} onChange={(x) => onChange({ x })} suffix="%" />
        <Range label={label('vertical position')} text="Vertical position" min={-20} max={120} step={0.5} value={item.y} onChange={(y) => onChange({ y })} suffix="%" />
        <Range label={label('scale')} text="Scale" min={1} max={item.kind === 'atmosphere' ? 200 : 150} step={0.5} value={item.scale} onChange={(scale) => onChange({ scale })} suffix="%" />
        <Range label={label('rotation')} text="Rotation" min={-180} max={180} step={1} value={item.rotation} onChange={(rotation) => onChange({ rotation })} suffix="°" />
        <label className="sc-fx__field"><span>Layer</span><select className="sc-select" aria-label={label('layer')} value={item.layer} onChange={(e) => onChange({ layer: e.target.value as OverlayItem['layer'] })}>{OVERLAY_HOSTS.map((h) => <option key={h} value={h}>{HOST_LABEL[h]}</option>)}</select></label>
      </fieldset>
      <fieldset className="sc-ovgroup"><legend>Look</legend>
        <Range label={label('opacity limit')} text="Opacity limit (never exceeded)" min={0} max={1} step={0.01} value={item.limit} onChange={(limit) => onChange({ limit })} />
        <label className="sc-fx__field"><span>Blend mode</span><select className="sc-select" aria-label={label('blend mode')} value={item.blend} onChange={(e) => onChange({ blend: e.target.value as OverlayItem['blend'] })}>{OVERLAY_BLENDS.map((b) => <option key={b}>{b}</option>)}</select></label>
        <label className="sc-fx__field"><span>Tint colour</span><input type="color" aria-label={label('tint colour')} value={item.tint.color} onChange={(e) => onChange({ tint: { ...item.tint, color: e.target.value, amount: item.tint.amount || 0.8 } })} /></label>
        <Range label={label('tint amount')} text="Tint amount" min={0} max={1} step={0.01} value={item.tint.amount} onChange={(amount) => onChange({ tint: { ...item.tint, amount } })} />
        {item.tint.amount > 0 && <label className="sc-fx__field"><span>Tint method</span><select className="sc-select" aria-label={label('tint method')} value={item.tint.mode} onChange={(e) => onChange({ tint: { ...item.tint, mode: e.target.value as OverlayItem['tint']['mode'] } })}>{TINT_MODES.map((m) => <option key={m}>{m}</option>)}</select></label>}
        {picture && <Range label={label('blur')} text="Blur" min={0} max={40} step={0.5} value={item.blur ?? 0} onChange={(blur) => onChange({ blur: blur || undefined })} suffix=" px" />}
        {picture && <Range label={label('glow')} text="Glow" min={0} max={1} step={0.01} value={item.halo ?? 0} onChange={(halo) => onChange({ halo: halo || undefined })} />}
        <Range label={label('fade in')} text="Fade in" min={0} max={10_000} step={50} value={item.fadeInMs ?? 0} onChange={(fadeInMs) => onChange({ fadeInMs: fadeInMs || undefined })} suffix=" ms" />
        <Range label={label('fade out')} text="Fade out" min={0} max={10_000} step={50} value={item.fadeOutMs ?? 0} onChange={(fadeOutMs) => onChange({ fadeOutMs: fadeOutMs || undefined })} suffix=" ms" />
      </fieldset>
      <fieldset className="sc-ovgroup"><legend>Movement and sound</legend>
        {moves ? <Range label={label('animation speed')} text="Animation speed" min={0} max={4} step={0.05} value={item.speed} onChange={(speed) => onChange({ speed })} suffix="×" /> : <p className="sc-hint">A still picture: there is no animation to speed up. Links below can still move, size or fade it.</p>}
        {moves && picture && <label className="sc-fx__field"><span>Loop</span><input type="checkbox" className="sc-switch" aria-label={label('loop')} checked={item.loop !== false} onChange={(e) => onChange({ loop: e.target.checked ? undefined : false })} /></label>}
        {moves && picture && <Range label={label('animation offset')} text="Start point" min={0} max={30} step={0.1} value={item.offset ?? 0} onChange={(offset) => onChange({ offset: offset || undefined })} suffix=" s" />}
        <Range label={label('audio sensitivity')} text="Audio sensitivity" min={0} max={2} step={0.05} value={item.audio} onChange={(audio) => onChange({ audio })} suffix="×" />
        <Links item={item} onChange={(mods) => onChange({ mods })} />
      </fieldset>
      {picture && <EdgeBorderControls item={item} onChange={onChange} />}
      {item.kind !== 'text' && <InstanceSync item={item} onChange={onChange} />}
      </fieldset>
    </div>
  );
}

const ROLE_NAME = { overlay: 'Graphic overlay', background: 'Background', foreground: 'Foreground', atmosphere: 'Atmospheric texture', branding: 'Branding', reactive: 'Audio-reactive visual', transition: 'Transition', cue: 'Cue asset' } as const;
/** Back to the starting placement, look and movement. The artwork, name, layer and role stay. */
const RESET: Partial<OverlayItem> = { x: 50, y: 50, scale: 30, rotation: 0, opacity: 0.85, limit: 1, blend: 'normal', speed: 1, audio: 1, mods: [], tint: { color: '#7928ff', amount: 0, mode: 'colorize' }, blur: undefined, halo: undefined, fit: undefined, edge: undefined, border: undefined, sync: undefined, fadeInMs: undefined, fadeOutMs: undefined, offset: undefined, loop: undefined };
