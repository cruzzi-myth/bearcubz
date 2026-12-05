import { useEffect, useRef, useState } from 'react';
import { ALL_EFFECTS, COLLECTIONS, COLLECTION_LABELS, CURVES, FX_SOURCES, SOURCE_LABELS, effectById, modTargets, targetRange, type EffectDefinition, type ModAssignment, type ParamDef } from '../fx/registry';
import { MAX_MODS_PER_EFFECT, addEffect, assignment, canAdd, canRemove, clearChain, disableAll, duplicateEffect, keyOf, moveAmong, moveRelative, moveToEdge, patchEffect, removableDisabled, removeDisabledAdded, removeEffect, resetEffect, sections, setMaster, type EffectState, type FxRack } from '../fx/rack';
import { loadView, matches, saveView, type FxView } from '../fx/view';
import { chainCost, costClass, costOf } from '../fx/costs';
import { BLEND_LABELS, BLEND_MODES, type BlendMode } from '../lib/blend';
import { BEAT_STEPS, DEFAULT_TRIGGER, TRIGGER_LABELS, TRIGGER_MODES, type TriggerSettings } from '../lib/envelope';
import { smoothingToMs } from '../fx/resolve';
import { FxLiveButton } from './FxActivation';
import { FxBrowser } from './FxBrowser';
import { effectLabel } from './fxNames';
import { LEVELS, WORKLOAD_PROFILES, profileOf, type BudgetSettings, type WorkloadProfile } from '../fx/budget';
import { useShow } from './shared';
import { confirmAction } from './confirm';

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

function Range({ label, value, min, max, step, onChange, format }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return (
    <label className="sc-fx__range">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{format ? format(value) : Number.isInteger(step) ? value : value.toFixed(step < 0.01 ? 3 : 2)}</output>
    </label>
  );
}

function Param({ effect, def }: { effect: EffectState; def: ParamDef }) {
  const { c } = useShow();
  const name = effectLabel(effect, effectById(effect.id)!);
  const set = (value: number | string | boolean) => c.editRack((rack) => patchEffect(rack, keyOf(effect), { params: { [def.id]: value } }));
  const label = `${name} ${def.label}`;
  if (def.type === 'float') return <Range label={label} min={def.min} max={def.max} step={def.step} value={effect.params[def.id] as number} onChange={set} />;
  if (def.type === 'choice') {
    return <label className="sc-fx__field"><span>{label}</span><select className="sc-select" aria-label={label} value={effect.params[def.id] as string} onChange={(e) => set(e.target.value)}>{def.options.map((o) => <option key={o}>{o}</option>)}</select></label>;
  }
  if (def.type === 'color') return <label className="sc-fx__field"><span>{label}</span><input type="color" aria-label={label} value={effect.params[def.id] as string} onChange={(e) => set(e.target.value)} /></label>;
  return <label className="sc-fx__field"><span>{label}</span><input type="checkbox" className="sc-switch" aria-label={label} checked={effect.params[def.id] as boolean} onChange={(e) => set(e.target.checked)} /></label>;
}

function Assignment({ effect, mod }: { effect: EffectState; mod: ModAssignment }) {
  const { c } = useShow();
  const definition = effectById(effect.id)!;
  const range = targetRange(definition, mod.target)!;
  const targetLabel = modTargets(definition).find((t) => t.id === mod.target)?.label ?? mod.target;
  const name = effectLabel(effect, definition);
  const prefix = `${name} ${targetLabel} modulation`;
  const change = (patch: Partial<ModAssignment>) => c.editRack((rack) => patchEffect(rack, keyOf(effect), { mods: effect.mods.map((m) => (m.target === mod.target ? { ...m, ...patch } : m)) }));
  const step = (range.max - range.min) / 200;
  const ring = effect.id === 'ripple' && mod.target === 'rings';
  return (
    <div className="sc-fx__mod" data-testid={`mod-${keyOf(effect)}-${mod.target}`}>
      <div className="sc-fx__mod-head">
        <strong>{targetLabel}</strong><span>from</span>
        <select className="sc-select" aria-label={`${prefix} source`} value={mod.source} onChange={(e) => change({ source: e.target.value as ModAssignment['source'] })}>
          {FX_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s]}</option>)}
        </select>
        <select className="sc-select" aria-label={`${prefix} response curve`} value={mod.curve} onChange={(e) => change({ curve: e.target.value as ModAssignment['curve'] })}>
          {CURVES.map((curve) => <option key={curve}>{curve}</option>)}
        </select>
        <button type="button" className="sc-btn sc-btn--small" aria-label={`Remove ${prefix}`} onClick={() => c.editRack((rack) => patchEffect(rack, keyOf(effect), { mods: effect.mods.filter((m) => m.target !== mod.target) }))}>Manual</button>
      </div>
      {ring && <p className="sc-hint">A ring launches each time this source rises; Maximum is its strength.</p>}
      <Range label={`${prefix} sensitivity`} min={0.25} max={4} step={0.05} value={mod.sensitivity} onChange={(v) => change({ sensitivity: v })} format={(v) => `${v.toFixed(2)}×`} />
      <Range label={`${prefix} smoothing`} min={0} max={0.95} step={0.01} value={mod.smoothing} onChange={(v) => change({ smoothing: v })} format={percent} />
      {!ring && (
        <>
          <Range label={`${prefix} attack`} min={0} max={2000} step={10} value={mod.attackMs ?? Math.round(smoothingToMs(mod.smoothing))} onChange={(v) => change({ attackMs: v })} format={(v) => (v === 0 ? 'instant' : `${(v / 1000).toFixed(2)} s`)} />
          <Range label={`${prefix} release`} min={0} max={5000} step={10} value={mod.releaseMs ?? Math.round(smoothingToMs(mod.smoothing))} onChange={(v) => change({ releaseMs: v })} format={(v) => (v === 0 ? 'instant' : `${(v / 1000).toFixed(2)} s`)} />
        </>
      )}
      {!ring && <Range label={`${prefix} minimum`} min={range.min} max={range.max} step={step} value={mod.min} onChange={(v) => change({ min: v })} format={(v) => v.toFixed(2)} />}
      <Range label={`${prefix} maximum`} min={range.min} max={range.max} step={step} value={mod.max} onChange={(v) => change({ max: v })} format={(v) => v.toFixed(2)} />
      <Range label={`${prefix} intensity`} min={0} max={1} step={0.01} value={mod.amount} onChange={(v) => change({ amount: v })} format={percent} />
    </div>
  );
}

/** Blend mode and the way an effect is brought on and off. */
function Behaviour({ effect, name }: { effect: EffectState; name: string }) {
  const { c } = useShow();
  const trigger = effect.trigger ?? DEFAULT_TRIGGER;
  const patch = (p: Parameters<typeof patchEffect>[2]) => c.editRack((rack) => patchEffect(rack, keyOf(effect), p));
  const set = (change: Partial<TriggerSettings>) => patch({ trigger: { ...trigger, ...change } });
  const seconds = (ms: number) => (ms === 0 ? 'instant' : `${(ms / 1000).toFixed(2)} s`);
  return (
    <>
      <div className="sc-row">
        <label className="sc-field"><span>Blend mode</span>
          <select className="sc-select" aria-label={`${name} blend mode`} value={effect.blend ?? 'normal'} onChange={(e) => patch({ blend: e.target.value as BlendMode })}>{BLEND_MODES.map((m) => <option key={m} value={m}>{BLEND_LABELS[m]}</option>)}</select>
        </label>
        <label className="sc-field"><span>Activation</span>
          <select className="sc-select" aria-label={`${name} activation`} value={trigger.mode} onChange={(e) => set({ mode: e.target.value as TriggerSettings['mode'] })}>{TRIGGER_MODES.map((m) => <option key={m} value={m}>{TRIGGER_LABELS[m]}</option>)}</select>
        </label>
        {trigger.mode === 'beat' && (
          <label className="sc-field"><span>Every</span>
            <select className="sc-select" aria-label={`${name} beats between launches`} value={trigger.everyBeats} onChange={(e) => set({ everyBeats: Number(e.target.value) })}>{BEAT_STEPS.map((n) => <option key={n} value={n}>{n === 1 ? 'beat' : `${n} beats`}</option>)}</select>
          </label>
        )}
      </div>
      <Range label={`${name} attack`} min={0} max={5000} step={10} value={trigger.attackMs} onChange={(v) => set({ attackMs: v })} format={seconds} />
      <Range label={`${name} release`} min={0} max={10000} step={10} value={trigger.releaseMs} onChange={(v) => set({ releaseMs: v })} format={seconds} />
      {(trigger.mode === 'timed' || trigger.mode === 'beat') && <Range label={`${name} length`} min={50} max={10000} step={10} value={trigger.lengthMs} onChange={(v) => set({ lengthMs: v })} format={seconds} />}
    </>
  );
}

/** The three-dot menu of one effect. Everything in it acts on this one effect and changes nothing about the others' settings. */
function RowMenu({ effect, name, step, steps, among, open, onToggleOpen }: { effect: EffectState; name: string; step: number; steps: number; among: (e: EffectState) => boolean; open: boolean; onToggleOpen: () => void }) {
  const { c } = useShow();
  const [shown, setShown] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);
  const key = keyOf(effect);
  useEffect(() => {
    if (!shown) return undefined;
    const away = (e: Event) => { if (!holder.current?.contains(e.target as Node)) setShown(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setShown(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [shown]);
  const room = canAdd(c.liveRack(), effect.id);
  const item = (label: string, run: () => void, disabled = false, hint?: string) => (
    <li role="none"><button type="button" role="menuitem" className="sc-fx__item" disabled={disabled} title={hint} onClick={() => { setShown(false); run(); }}>{label}</button></li>
  );
  const first = step === 0; const last = step === steps - 1;
  return (
    <span className="sc-fx__menu" ref={holder}>
      <button type="button" className="sc-btn sc-btn--icon sc-fx__dots" aria-haspopup="menu" aria-expanded={shown} aria-label={`Manage ${name}`} data-testid={`fx-menu-${key}`} onClick={() => setShown(!shown)}>⋯</button>
      {shown && (
        <ul className="sc-fx__popup" role="menu" aria-label={`${name} menu`}>
          {item(open ? 'Collapse' : 'Expand', onToggleOpen)}
          {item('Duplicate with current settings', () => c.editRack((rack) => duplicateEffect(rack, key).rack), !room, room ? undefined : 'This chain already holds as many of this effect as it may')}
          {item('Reset parameters', () => c.editRack((rack) => resetEffect(rack, key), `Reset ${name}`))}
          {item('Move earlier', () => c.editRack((rack) => moveAmong(rack, key, -1, among)), first)}
          {item('Move later', () => c.editRack((rack) => moveAmong(rack, key, 1, among)), last)}
          {item('Move to the start', () => c.editRack((rack) => moveToEdge(rack, key, 'start')), first)}
          {item('Move to the end', () => c.editRack((rack) => moveToEdge(rack, key, 'end')), last)}
          {item(effect.enabled ? 'Switch off' : 'Switch on', () => c.editRack((rack) => patchEffect(rack, key, { enabled: !effect.enabled })))}
          {item('Remove from chain', () => c.editRack((rack) => removeEffect(rack, key), `Removed ${name}`), !canRemove(effect), canRemove(effect) ? 'The effect stays in the list of effects you can add' : 'A built-in effect stays in the chain: switch it off instead')}
        </ul>
      )}
    </span>
  );
}

function EffectRow({ effect, index, count, open, onOpen, among, onDragKey, onDropOn, dragging }: { effect: EffectState; index: number; count: number; open: boolean; onOpen: () => void; among: (e: EffectState) => boolean; onDragKey: (key: string | null) => void; onDropOn: (key: string) => void; dragging: boolean }) {
  const { c, s } = useShow();
  const definition = effectById(effect.id)!;
  const key = keyOf(effect);
  const name = effectLabel(effect, definition);
  const group = c.liveRack().effects.filter(among);
  const step = group.findIndex((e) => keyOf(e) === key);
  const failed = s.fxStatus.failed[effect.id] ?? (s.output.state === 'connected' ? s.output.status?.fxFailed[effect.id] : undefined);
  const shed = s.fxStatus.shed.includes(effect.id);
  const patch = (p: Parameters<typeof patchEffect>[2]) => c.editRack((rack) => patchEffect(rack, key, p));
  const free = modTargets(definition).filter((t) => !effect.mods.some((m) => m.target === t.id));
  return (
    <li className={`sc-fx__row${effect.enabled ? ' is-on' : ''}${open ? ' is-open' : ''}${dragging ? ' is-dragging' : ''}`} data-testid={`fx-${key}`} data-step={index + 1}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-sc-fx')) e.preventDefault(); }}
      onDrop={(e) => { const from = e.dataTransfer.getData('application/x-sc-fx'); if (from) { e.preventDefault(); onDropOn(key); } }}>
      <div className="sc-fx__head">
        <span className="sc-fx__grip" draggable aria-label={`Drag ${name} to change its processing order`} title={`Processing step ${index + 1} of ${count}. Drag to reorder.`} data-testid={`fx-grip-${key}`}
          onDragStart={(e) => { e.dataTransfer.setData('application/x-sc-fx', key); e.dataTransfer.effectAllowed = 'move'; onDragKey(key); }} onDragEnd={() => onDragKey(null)}>⠿</span>
        <span className="sc-fx__step" aria-hidden title="Processing step">{index + 1}</span>
        <input type="checkbox" className="sc-switch" aria-label={`Enable ${name}`} checked={effect.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
        <button type="button" className="sc-fx__name" aria-expanded={open} onClick={onOpen}>
          <span>{name}</span>
          <small>
            {definition.collection !== 'core' ? `${COLLECTION_LABELS[definition.collection]} · ` : ''}
            {effect.mods.length ? `${effect.mods.length} audio link${effect.mods.length === 1 ? '' : 's'}` : 'manual'}
            {effect.blend ? ` · ${BLEND_LABELS[effect.blend].toLowerCase()}` : ''}
            {definition.remaps ? ' · re-frames picture' : ''}{definition.optional ? ' · optional under load' : ''}
            {costClass(costOf(effect.id)) === 'heavy' ? ` · heavy: about ${costOf(effect.id)} ms a frame` : ''}
          </small>
        </button>
        <FxLiveButton effect={effect} name={name} />
        {definition.needsArm && (
          <button type="button" className={`sc-btn sc-btn--small${s.strobeArmed ? ' sc-btn--warn' : ''}`} aria-pressed={s.strobeArmed} data-testid="strobe-arm" onClick={() => c.armStrobe(!s.strobeArmed)}>{s.strobeArmed ? 'Armed' : 'Arm'}</button>
        )}
        {failed && <span className="sc-fx__flag sc-fx__flag--error" title={failed}>failed</span>}
        {shed && <span className="sc-fx__flag" title="Paused by the performance budget">paused</span>}
        <input type="range" className="sc-fx__quick" min={0} max={1} step={0.01} value={effect.intensity} aria-label={`${name} intensity`} style={{ '--fill': percent(effect.intensity) } as React.CSSProperties} onChange={(e) => patch({ intensity: Number(e.target.value) })} />
        <RowMenu effect={effect} name={name} step={step} steps={group.length} among={among} open={open} onToggleOpen={onOpen} />
      </div>
      {open && (
        <div className="sc-fx__body">
          <p className="sc-hint">{definition.hint} <span className="sc-fx__meta">built-in · v{definition.version} · relative GPU cost {definition.cost}/5</span></p>
          <Range label={`${name} wet/dry mix`} min={0} max={1} step={0.01} value={effect.mix} onChange={(v) => patch({ mix: v })} format={percent} />
          {definition.usesSpeed && <Range label={`${name} speed`} min={0} max={3} step={0.05} value={effect.speed} onChange={(v) => patch({ speed: v })} format={(v) => `${v.toFixed(2)}×`} />}
          {definition.params.map((def) => <Param key={def.id} effect={effect} def={def} />)}
          <Behaviour effect={effect} name={name} />
          {effect.mods.map((mod) => <Assignment key={mod.target} effect={effect} mod={mod} />)}
          <div className="sc-row">
            {free.length > 0 && effect.mods.length < MAX_MODS_PER_EFFECT && (
              <label className="sc-field"><span>Link audio to</span>
                <select className="sc-select" aria-label={`Link audio to a ${name} control`} value="" onChange={(e) => {
                  const range = targetRange(definition, e.target.value);
                  if (range) patch({ mods: [...effect.mods, assignment(e.target.value, 'bass', range.min, e.target.value === 'intensity' || e.target.value === 'mix' ? 1 : range.max)] });
                }}>
                  <option value="">Choose…</option>{free.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </label>
            )}
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Reset ${name}`} onClick={() => c.editRack((rack) => resetEffect(rack, key), `Reset ${name}`)}>Reset effect</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Duplicate ${name}`} disabled={!canAdd(c.liveRack(), effect.id)} title={canAdd(c.liveRack(), effect.id) ? 'Add a second copy with its own settings' : 'This chain already holds as many of this effect as it may'} onClick={() => c.editRack((rack) => duplicateEffect(rack, key).rack)}>Duplicate</button>
            {canRemove(effect) && <button type="button" className="sc-btn sc-btn--small" aria-label={`Remove ${name} from the chain`} onClick={() => c.editRack((rack) => removeEffect(rack, key), `Removed ${name}`)}>Remove from chain</button>}
          </div>
        </div>
      )}
    </li>
  );
}

function PipelineStatus() {
  const { s } = useShow();
  const report = s.fxStatus;
  const output = s.output.state === 'connected' ? s.output.status : null;
  const line = (active: boolean, passes: number, level: number, frameMs: number | null, external: boolean) =>
    `${active ? `${passes} pass${passes === 1 ? '' : 'es'}` : 'idle (plain video)'} · ${LEVELS[level]?.label ?? '—'}${frameMs !== null ? ` · typical frame ${frameMs} ms` : ''}${external ? ' · frames are slow even without effects (display rate or other load), so effects stay on' : ''}`;
  return (
    <dl className="sc-perf" data-testid="fx-status">
      <dt>Preview</dt><dd>{report.unavailable ? 'WebGL2 unavailable right now: the plain video is shown and this window tries again by itself' : line(report.active, report.passes, report.level, report.frameMs, report.external)}</dd>
      <dt>Projector</dt><dd>{output ? line(output.effects, output.fxPasses, output.fxLevel, output.fxFrameMs, output.fxExternal) : 'not connected'}</dd>
      <dt>Graphics resets</dt><dd>preview {report.contextLosses}{output ? ` · projector ${output.fxContextLosses}` : ''}</dd>
    </dl>
  );
}

/** Whole-chain actions: switch everything off, tidy away the unused, start again, undo. */
function ChainMenu({ rack }: { rack: FxRack }) {
  const { c, s } = useShow();
  const [shown, setShown] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!shown) return undefined;
    const away = (e: Event) => { if (!holder.current?.contains(e.target as Node)) setShown(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setShown(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [shown]);
  const unused = removableDisabled(rack).length;
  const anyOn = rack.effects.some((e) => e.enabled);
  const removable = rack.effects.filter(canRemove).length;
  const item = (label: string, run: () => void, disabled = false, hint?: string) => (
    <li role="none"><button type="button" role="menuitem" className="sc-fx__item" disabled={disabled} title={hint} onClick={() => { setShown(false); run(); }}>{label}</button></li>
  );
  return (
    <span className="sc-fx__menu" ref={holder}>
      <button type="button" className="sc-btn sc-btn--small sc-fx__dots" aria-haspopup="menu" aria-expanded={shown} aria-label="Chain actions" data-testid="fx-chain-menu" onClick={() => setShown(!shown)}>Chain ⋯</button>
      {shown && (
        <ul className="sc-fx__popup sc-fx__popup--wide" role="menu" aria-label="Chain actions">
          {item('Disable all effects', () => c.editRack((r) => disableAll(r), 'Disabled all effects'), !anyOn, 'Switches everything off; settings and order stay')}
          {item(`Remove disabled added effects${unused ? ` (${unused})` : ''}`, () => c.editRack((r) => removeDisabledAdded(r), `Removed ${unused} disabled effect${unused === 1 ? '' : 's'}`), !unused, 'Copies and collection effects that are switched off leave the chain. They stay in the list you can add from.')}
          {item('Clear chain', () => void confirmAction('Clear this chain? Added effects leave it and everything is switched off. You can undo this.', 'Clear').then((ok) => { if (ok) c.editRack((r) => clearChain(r), 'Cleared the chain'); }), !anyOn && !removable)}
          {item(s.fxUndo ? `Undo: ${s.fxUndo}` : 'Nothing to undo', () => c.undoRack(), !s.fxUndo)}
        </ul>
      )}
    </span>
  );
}

export function FxRackPanel() {
  const { c, s } = useShow();
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(new Set());
  const [view, setViewState] = useState<FxView>(loadView);
  const setView = (patch: Partial<FxView>) => setViewState((v) => { const next = { ...v, ...patch }; saveView(next); return next; });
  const [query, setQuery] = useState('');
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [renameTo, setRenameTo] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const rack = c.liveRack();
  const live = c.preset(s.program.presetId);
  const own = Boolean(c.profileFor(s.program.presetId)?.fx);
  const budget = s.program.budget;
  const enabled = rack.effects.filter((e) => e.enabled).length;
  const cost = chainCost(rack, 1000 / budget.targetFps);
  // A removed copy, or a different chain, may take open rows away.
  const stale = [...openKeys].some((k) => !rack.effects.some((e) => keyOf(e) === k));
  useEffect(() => { if (stale) setOpenKeys((keys) => new Set([...keys].filter((k) => rack.effects.some((e) => keyOf(e) === k)))); }, [stale, rack]);
  const addable = (collection: EffectDefinition['collection']) => ALL_EFFECTS.filter((d) => d.collection === collection && canAdd(rack, d.id));
  const shownIn = (e: EffectState) => {
    const d = effectById(e.id);
    if (!d) return true;
    if (view.collection !== 'all' && d.collection !== view.collection) return false;
    return matches(effectLabel(e, d), [d.name, d.group, d.hint, COLLECTION_LABELS[d.collection]], query);
  };
  const toggleOpen = (key: string) => setOpenKeys((keys) => (keys.has(key) ? new Set([...keys].filter((k) => k !== key)) : new Set([key])));
  const dropOn = (target: string) => {
    const from = dragKey; setDragKey(null);
    const a = rack.effects.findIndex((e) => keyOf(e) === from); const b = rack.effects.findIndex((e) => keyOf(e) === target);
    if (from === null || a < 0 || b < 0 || a === b) return;
    // In the grouped view a row can only be dropped among its own group: the groups are a view, so crossing them would show nothing.
    if (view.grouped && rack.effects[a].enabled !== rack.effects[b].enabled) return;
    c.editRack((r) => moveRelative(r, from, target, a > b ? 'before' : 'after'));
  };
  const row = (e: EffectState) => (
    <EffectRow key={keyOf(e)} effect={e} index={rack.effects.indexOf(e)} count={rack.effects.length} open={openKeys.has(keyOf(e))} onOpen={() => toggleOpen(keyOf(e))}
      among={view.grouped ? (x) => x.enabled === e.enabled : () => true} onDragKey={setDragKey} onDropOn={dropOn} dragging={dragKey === keyOf(e)} />
  );
  const parts = sections(rack);
  const visibleKeys = rack.effects.filter(shownIn).map(keyOf);
  const section = (id: 'active' | 'inactive', title: string, list: EffectState[], open: boolean, toggle: () => void) => {
    const shown = list.filter(shownIn);
    return (
      <section className={`sc-fx__section is-${id}`} data-testid={`fx-section-${id}`}>
        <h4><button type="button" className="sc-fx__section-head" aria-expanded={open} data-testid={`fx-section-${id}-toggle`} onClick={toggle}>
          <span aria-hidden>{open ? '▾' : '▸'}</span> {title} <span className="sc-fx__count" data-testid={`fx-count-${id}`}>{shown.length === list.length ? list.length : `${shown.length} of ${list.length}`}</span>
        </button></h4>
        {open && (shown.length ? <ol className="sc-fx__list">{shown.map(row)}</ol> : <p className="sc-hint">{list.length ? 'Nothing here matches the search or filter.' : id === 'active' ? 'No effect is switched on.' : 'Every effect is switched on.'}</p>)}
      </section>
    );
  };

  return (
    <div className="sc-fx" data-testid="fx-rack">
      <div className="sc-row">
        <button type="button" className={`sc-btn sc-fx__bypass${s.program.fxBypass ? ' sc-btn--warn' : ''}`} aria-pressed={s.program.fxBypass} data-testid="fx-bypass" onClick={() => c.setFxBypass(!s.program.fxBypass)}>{s.program.fxBypass ? 'FX BYPASSED — restore' : 'Bypass all FX (X)'}</button>
        <span className="sc-hint">{enabled} enabled · processed top to bottom · applies to L2 Cinematics</span>
      </div>
      {cost.enabled > 0 && (
        <p className={`sc-hint sc-fx__cost is-${cost.level}`} data-testid="fx-cost" data-level={cost.level}>
          Estimated cost of the {cost.enabled} active effect{cost.enabled === 1 ? '' : 's'}: about {cost.ms} ms of the {Math.round(1000 / budget.targetFps)} ms a frame at {budget.targetFps} fps (1080p, measured on a Mac mini M4; other machines differ).
          {cost.level === 'caution' && ` More than half of the frame. Heaviest: ${effectById(cost.heaviest!.id)?.name} (${cost.heaviest!.ms} ms).`}
          {cost.level === 'high' && ` Most of the frame: expect the automatic quality reduction to step in. Switch off ${effectById(cost.heaviest!.id)?.name} (${cost.heaviest!.ms} ms) first.`}
        </p>
      )}
      <div className="sc-engine__scope-for" data-testid="fx-scope">
        <p><strong>{own ? `${live?.name} has its own chain` : 'Global chain'}</strong>{own ? ' — changes are saved with this preset.' : ' — used by every preset without its own.'}</p>
        <label className="sc-field"><span>{live ? `Own chain for ${live.shortName}` : 'Own chain (no preset live)'}</span>
          <input type="checkbox" className="sc-switch" aria-label="Live preset uses its own FX chain" checked={own} disabled={!live} onChange={(e) => { if (live) c.setPresetOwn(live.id, 'fx', e.target.checked); }} />
        </label>
      </div>
      <p className="sc-hint">Audio links are scaled by Reactive intensity (now {percent(s.program.reactive.intensity)}) and do nothing without an audio input, except the BPM pulse. Flash safety (Audio tab) limits how fast any effect may change brightness.{!s.program.reactive.flashSafety && <strong className="sc-hint--warn"> Flash safety is OFF. Strobe is still capped under 3 a second.</strong>}</p>

      <div className="sc-row">
        <label className="sc-field"><span>Add effect</span>
          <select className="sc-select" aria-label="Add an effect to the chain" data-testid="fx-add" value="" onChange={(e) => {
            const id = e.target.value;
            if (!id) return;
            let added: string | null = null;
            c.editRack((r) => { const out = addEffect(r, id); added = out.key; return out.rack; });
            if (added) setOpenKeys(new Set([added]));
          }}>
            <option value="">Choose a collection effect…</option>
            {COLLECTIONS.filter((group) => group !== 'core' && addable(group).length).map((group) => <optgroup key={group} label={COLLECTION_LABELS[group]}>{addable(group).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</optgroup>)}
          </select>
        </label>
        <Range label="All effects strength" min={0} max={1} step={0.01} value={rack.master ?? 1} onChange={(v) => c.editRack((r) => setMaster(r, v))} format={percent} />
      </div>

      <div className="sc-row">
        <button type="button" className={`sc-btn sc-btn--small${view.browserOpen ? ' sc-btn--accent' : ''}`} aria-expanded={view.browserOpen} data-testid="fx-browse" onClick={() => setView({ browserOpen: !view.browserOpen })}>{view.browserOpen ? 'Close effect browser' : 'Browse effects with pictures'}</button>
      </div>
      {view.browserOpen && <FxBrowser rack={rack} tab={view.browserTab} onTab={(browserTab) => setView({ browserTab })} />}
      <div className="sc-row sc-fx__tools" data-testid="fx-tools">
        <input className="sc-input" type="search" placeholder="Search effects" aria-label="Search the chain" value={query} maxLength={60} onChange={(e) => setQuery(e.target.value)} />
        <select className="sc-select" aria-label="Show a collection" value={view.collection} onChange={(e) => setView({ collection: e.target.value })}>
          <option value="all">All collections</option>
          {COLLECTIONS.map((group) => <option key={group} value={group}>{COLLECTION_LABELS[group]}</option>)}
        </select>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => setOpenKeys(new Set(visibleKeys))}>Expand all</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => setOpenKeys(new Set())}>Collapse all</button>
        <label className="sc-field sc-fx__group"><span>Active first</span><input type="checkbox" className="sc-switch" aria-label="Show active effects first" data-testid="fx-grouped" checked={view.grouped} onChange={(e) => setView({ grouped: e.target.checked })} /></label>
        <ChainMenu rack={rack} />
        {s.fxUndo && <button type="button" className="sc-btn sc-btn--small" data-testid="fx-undo" onClick={() => c.undoRack()}>Undo {s.fxUndo}</button>}
      </div>
      {view.grouped && <p className="sc-hint" data-testid="fx-order-note">Active and inactive effects are only shown in two groups. They are still processed in one order, top to bottom of the full chain; each row’s step number shows its place.</p>}
      {view.grouped ? (
        <>
          {section('active', 'Active effects', parts.active, view.activeOpen, () => setView({ activeOpen: !view.activeOpen }))}
          {section('inactive', 'Inactive effects', parts.inactive, view.inactiveOpen, () => setView({ inactiveOpen: !view.inactiveOpen }))}
        </>
      ) : (
        <ol className="sc-fx__list" data-testid="fx-flat">{rack.effects.filter(shownIn).map(row)}</ol>
      )}

      <h3 className="sc-view__sub">Configurations</h3>
      <div className="sc-row">
        <input className="sc-input" placeholder="Name this chain" aria-label="FX configuration name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="sc-btn sc-btn--small" disabled={!name.trim()} data-testid="fx-save" onClick={() => {
          // A saved configuration is never replaced by accident: a taken name asks first.
          if (!s.savedRacks.includes(name.trim().slice(0, 60))) { c.saveRack(name); return; }
          void confirmAction(`Replace the saved configuration “${name.trim()}” with the chain as it is now?`, 'Replace').then((ok) => { if (ok) c.saveRack(name, true); });
        }}>Save</button>
        <select className="sc-select" aria-label="Load a saved FX configuration" value="" disabled={!s.savedRacks.length} onChange={(e) => { if (e.target.value) { c.loadRack(e.target.value); setName(e.target.value); } }}>
          <option value="">{s.savedRacks.length ? 'Load saved…' : 'Nothing saved yet'}</option>{s.savedRacks.map((n) => <option key={n}>{n}</option>)}
        </select>
        {s.savedRacks.includes(name.trim()) && <button type="button" className="sc-btn sc-btn--small" onClick={() => { void confirmAction(`Delete the saved FX configuration “${name.trim()}”?`, 'Delete').then((ok) => { if (ok) c.deleteRack(name.trim()); }); }}>Delete saved</button>}
      </div>
      {s.savedRacks.includes(name.trim()) && (
        <div className="sc-row" data-testid="fx-saved-tools">
          <button type="button" className="sc-btn sc-btn--small" data-testid="fx-duplicate-saved" onClick={() => { const made = c.duplicateRack(name.trim()); if (made) setName(made); }}>Duplicate saved</button>
          <input className="sc-input" placeholder="New name" aria-label="New name for this saved chain" value={renameTo} maxLength={60} onChange={(e) => setRenameTo(e.target.value)} />
          <button type="button" className="sc-btn sc-btn--small" data-testid="fx-rename-saved" disabled={!renameTo.trim() || renameTo.trim() === name.trim()} onClick={() => { if (c.renameRack(name.trim(), renameTo)) { setName(renameTo.trim().slice(0, 60)); setRenameTo(''); } }}>Rename saved</button>
          <button type="button" className="sc-btn sc-btn--small" data-testid="fx-export-saved" onClick={() => { const text = c.exportSavedRack(name.trim()); if (text) download(`signal-control-fx-${name.trim().replace(/[^\w-]+/g, '-')}.json`, text); }}>Export saved</button>
        </div>
      )}
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="fx-export" onClick={() => download(`signal-control-fx-${(name.trim() || 'chain').replace(/[^\w-]+/g, '-')}.json`, c.exportRack(name.trim() || 'chain'))}>Export file</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="fx-export-all" disabled={!s.savedRacks.length} onClick={() => download('signal-control-fx-all-saved.json', c.exportAllRacks())}>Export all saved</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => file.current?.click()}>Import file</button>
        <input ref={file} type="file" accept="application/json,.json" hidden data-testid="fx-import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => c.importRack(t)); e.target.value = ''; }} />
        <button type="button" className="sc-btn sc-btn--small" data-testid="fx-reset-all" onClick={() => { void confirmAction('Reset this FX chain to the starting setup?', 'Reset').then((ok) => { if (ok) c.resetRack(); }); }}>Reset chain</button>
      </div>

      <h3 className="sc-view__sub">Performance budget</h3>
      <div className="sc-row" role="radiogroup" aria-label="Workload profile" data-testid="workload-profiles">
        {(Object.keys(WORKLOAD_PROFILES) as WorkloadProfile[]).map((key) => (
          <label key={key} className="sc-field" title={WORKLOAD_PROFILES[key].blurb}><span>{WORKLOAD_PROFILES[key].label}</span><input type="radio" name="workload-profile" aria-label={`${WORKLOAD_PROFILES[key].label} workload`} data-testid={`workload-${key}`} checked={profileOf(budget) === key} onChange={() => c.setBudget(WORKLOAD_PROFILES[key].settings)} /></label>
        ))}
        <span className="sc-hint" data-testid="workload-note">{profileOf(budget) ? WORKLOAD_PROFILES[profileOf(budget)!].blurb : 'Custom: set by hand below.'} Choosing one changes only these render settings, never your video, looks, effects or overlays.</span>
      </div>
      <div className="sc-row">
        <label className="sc-field"><span>Reduce quality automatically</span><input type="checkbox" className="sc-switch" aria-label="Reduce effect quality automatically" checked={budget.auto} onChange={(e) => c.setBudget({ auto: e.target.checked })} /></label>
        <label className="sc-field"><span>Target</span><select className="sc-select" aria-label="Frame rate target" value={budget.targetFps} onChange={(e) => c.setBudget({ targetFps: Number(e.target.value) as BudgetSettings['targetFps'] })}><option value={30}>30 fps</option><option value={45}>45 fps</option><option value={55}>55 fps</option></select></label>
        <label className="sc-field"><span>Effect resolution</span><select className="sc-select" aria-label="Maximum effect resolution" value={budget.maxHeight} onChange={(e) => c.setBudget({ maxHeight: Number(e.target.value) as BudgetSettings['maxHeight'] })}><option value={1080}>up to 1080p</option><option value={720}>up to 720p</option><option value={540}>up to 540p</option></select></label>
        <label className="sc-field"><span>Preview resolution</span><select className="sc-select" aria-label="Workstation preview resolution" value={budget.previewHeight} onChange={(e) => c.setBudget({ previewHeight: Number(e.target.value) as BudgetSettings['previewHeight'] })}><option value={720}>up to 720p</option><option value={540}>up to 540p</option><option value={360}>up to 360p</option></select></label>
      </div>
      <p className="sc-hint">When frames miss the target, effects drop to 75%, then 50% resolution, then heavy optional effects pause, then all effects give way to the plain video. They return step by step once there is headroom. If frames stay slow even without effects (a 30 Hz projector, for example), the effects come back. The preview is capped at 720p.</p>
      <PipelineStatus />
    </div>
  );
}
