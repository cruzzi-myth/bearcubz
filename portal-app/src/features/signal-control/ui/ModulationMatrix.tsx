import { useEffect, useRef, useState } from 'react';
import { OVERLAY_TARGETS } from '../lib/graphics';
import { CURVES, PROFILE_ROLES, SOURCES, assignmentsFor, type Assignment, type ModulationProfile, type ProfileRole, type ShapeCurve, type SourceId } from '../lib/modulation';
import { effectById } from '../fx/registry';
import { keyOf } from '../fx/rack';
import { effectLabel } from './fxNames';
import { Slider, useShow } from './shared';

const SOURCE_LABEL = Object.fromEntries(SOURCES.map((s) => [s.id, s.label])) as Record<SourceId, string>;
/** Where each profile role goes when a profile is applied: every animated overlay, the operator can then retarget any row. */
const DEFAULT_ROLE_TARGETS: Record<ProfileRole, string> = { pulse: 'overlay:all:scale', accent: 'overlay:all:opacity', glow: 'overlay:all:glowIntensity', motion: 'overlay:all:speed', wash: 'overlay:all:energy', edge: 'overlay:all:edgeFeather' };

/** A short text for a target: "All overlays · Opacity" or "<overlay name> · Opacity". */
function useTargets() {
  const { s } = useShow();
  const out: { value: string; label: string }[] = [];
  for (const t of OVERLAY_TARGETS) out.push({ value: `overlay:all:${t.id}`, label: `All overlays · ${t.label}` });
  for (const o of s.program.overlays) for (const t of OVERLAY_TARGETS) out.push({ value: `overlay:${o.id}:${t.id}`, label: `${o.name} · ${t.label}` });
  // Built-in and external effects: strength and wet/dry, for every effect or one instance of the rack.
  out.push({ value: 'fx:all:intensity', label: 'All effects · Intensity' }, { value: 'fx:all:mix', label: 'All effects · Wet/dry (mix)' });
  for (const e of s.fx.effects) {
    const def = effectById(e.id);
    const name = def ? effectLabel(e, def) : e.id;
    const key = keyOf(e).replace('~', '.');
    out.push({ value: `fx:${key}:intensity`, label: `${name} · Intensity` }, { value: `fx:${key}:mix`, label: `${name} · Wet/dry (mix)` });
  }
  out.push({ value: 'global:cinematic:speed', label: 'Cinematic playback speed (0.5× to 1.5×)' });
  return out;
}

function Estimates() {
  const { c } = useShow();
  const tempo = useRef<HTMLSpanElement>(null); const down = useRef<HTMLSpanElement>(null); const hits = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0; let last = 0;
    const draw = (t: number) => {
      frame = window.requestAnimationFrame(draw);
      if (t - last < 200) return;
      last = t;
      const f = c.features.current;
      if (tempo.current) tempo.current.textContent = !f ? 'no input' : f.tempo.bpm ? `≈ ${f.tempo.bpm} BPM · confidence ${Math.round(f.tempo.confidence * 100)}%` : 'no steady tempo yet';
      if (down.current) down.current.textContent = !f ? 'no input' : f.downbeat.anchorMs !== null ? `bar start estimated · confidence ${Math.round(f.downbeat.confidence * 100)}%` : 'unknown (nothing stands out yet)';
      if (hits.current && f) hits.current.textContent = `kick ${Math.round((f.values.kick ?? 0) * 100)} · snare ${Math.round((f.values.snare ?? 0) * 100)} · percussion ${Math.round((f.values.percussion ?? 0) * 100)} · onset ${Math.round((f.values.onset ?? 0) * 100)}`;
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [c]);
  return (
    <dl className="sc-syncfeed" data-testid="mod-estimates" aria-label="Estimated musical features">
      <div><dt>Tempo (estimate)</dt><dd ref={tempo} data-testid="mod-est-tempo">no input</dd></div>
      <div><dt>Downbeat (estimate)</dt><dd ref={down} data-testid="mod-est-downbeat">no input</dd></div>
      <div><dt>Hits now (0–100)</dt><dd ref={hits} data-testid="mod-est-hits">–</dd></div>
    </dl>
  );
}

function Row({ a, targets }: { a: Assignment; targets: { value: string; label: string }[] }) {
  const { c } = useShow();
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => { frame = window.requestAnimationFrame(draw); bar.current?.style.setProperty('--level', (c.matrixOut.current[a.target]?.value ?? 0).toFixed(3)); };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [c, a.target]);
  const sh = a.shaping;
  const set = (shaping: Partial<typeof sh>) => c.updateAssignment(a.id, { shaping });
  const known = targets.some((t) => t.value === a.target);
  return (
    <li className="sc-fx" data-testid={`mod-row-${a.id}`} data-enabled={a.enabled ? 'yes' : 'no'}>
      <div className="sc-row">
        <label className="sc-field"><span>On</span><input type="checkbox" className="sc-switch" aria-label={`${a.label} enabled`} checked={a.enabled} onChange={(e) => c.updateAssignment(a.id, { enabled: e.target.checked })} /></label>
        <select className="sc-select" aria-label={`${a.label} source`} value={a.source} onChange={(e) => c.updateAssignment(a.id, { source: e.target.value as SourceId })}>
          {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <span aria-hidden="true">→</span>
        <select className="sc-select" aria-label={`${a.label} target`} value={a.target} onChange={(e) => c.updateAssignment(a.id, { target: e.target.value, label: targets.find((t) => t.value === e.target.value)?.label ?? e.target.value })}>
          {!known && <option value={a.target}>{a.target} (not on screen now)</option>}
          {targets.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <div className="sc-meter"><span className="sc-meter__bar" ref={bar} data-testid={`mod-out-${a.id}`} /><span>Out</span></div>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.duplicateAssignment(a.id)} aria-label={`${a.label} duplicate assignment`}>Copy</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => c.removeAssignment(a.id)} aria-label={`${a.label} remove assignment`}>×</button>
      </div>
      <details className="sc-ovgroup">
        <summary>Shaping: sensitivity, threshold, attack, release, smoothing, range, curve</summary>
        <Slider label={`${a.label} sensitivity`} min={0.1} max={4} step={0.05} value={sh.sensitivity} onChange={(v) => set({ sensitivity: v })} format={(v) => `${v.toFixed(2)}×`} />
        <Slider label={`${a.label} threshold`} min={0} max={0.95} step={0.01} value={sh.threshold} onChange={(v) => set({ threshold: v })} format={(v) => `${Math.round(v * 100)}%`} />
        <Slider label={`${a.label} attack`} min={0} max={2000} step={5} value={sh.attackMs} onChange={(v) => set({ attackMs: v })} format={(v) => `${v} ms`} />
        <Slider label={`${a.label} release`} min={0} max={5000} step={10} value={sh.releaseMs} onChange={(v) => set({ releaseMs: v })} format={(v) => `${v} ms`} />
        <Slider label={`${a.label} smoothing`} min={0} max={0.95} step={0.01} value={sh.smoothing} onChange={(v) => set({ smoothing: v })} format={(v) => `${Math.round(v * 100)}%`} />
        <Slider label={`${a.label} minimum`} min={0} max={1} step={0.01} value={sh.min} onChange={(v) => set({ min: Math.min(v, sh.max) })} format={(v) => `${Math.round(v * 100)}% of range`} />
        <Slider label={`${a.label} maximum`} min={0} max={1} step={0.01} value={sh.max} onChange={(v) => set({ max: Math.max(v, sh.min) })} format={(v) => `${Math.round(v * 100)}% of range`} />
        <div className="sc-row">
          <label className="sc-field"><span>Invert</span><input type="checkbox" className="sc-switch" aria-label={`${a.label} invert`} checked={sh.invert} onChange={(e) => set({ invert: e.target.checked })} /></label>
          <label className="sc-field"><span>Curve</span>
            <select className="sc-select" aria-label={`${a.label} curve`} value={sh.curve} onChange={(e) => set({ curve: e.target.value as ShapeCurve })}>{CURVES.map((k) => <option key={k} value={k}>{k}</option>)}</select>
          </label>
        </div>
      </details>
    </li>
  );
}

function ProfileEditor({ profile }: { profile: ModulationProfile }) {
  const { c } = useShow();
  const edit = (role: ProfileRole, patch: Partial<ModulationProfile['slots'][ProfileRole]['shaping']> & { source?: SourceId }) => {
    const slot = profile.slots[role];
    const { source, ...shaping } = patch;
    c.updateModProfile({ ...profile, slots: { ...profile.slots, [role]: { ...slot, source: source ?? slot.source, shaping: { ...slot.shaping, ...shaping } } } });
  };
  return (
    <div data-testid="mod-profile-editor">
      {PROFILE_ROLES.map((role) => {
        const slot = profile.slots[role];
        return (
          <fieldset key={role} className="sc-ovgroup"><legend>{role}</legend>
            <select className="sc-select" aria-label={`${profile.name} ${role} source`} value={slot.source} onChange={(e) => edit(role, { source: e.target.value as SourceId })}>{SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
            <Slider label={`${profile.name} ${role} sensitivity`} min={0.1} max={4} step={0.05} value={slot.shaping.sensitivity} onChange={(v) => edit(role, { sensitivity: v })} format={(v) => `${v.toFixed(2)}×`} />
            <Slider label={`${profile.name} ${role} attack`} min={0} max={2000} step={5} value={slot.shaping.attackMs} onChange={(v) => edit(role, { attackMs: v })} format={(v) => `${v} ms`} />
            <Slider label={`${profile.name} ${role} release`} min={0} max={5000} step={10} value={slot.shaping.releaseMs} onChange={(v) => edit(role, { releaseMs: v })} format={(v) => `${v} ms`} />
          </fieldset>
        );
      })}
    </div>
  );
}

/** The operator's modulation matrix and performance profiles (Engine → Audio). Collapsed by default. */
export function ModulationMatrix() {
  const { c, s } = useShow();
  const targets = useTargets();
  const { assignments, profiles } = s.modulation;
  const [source, setSource] = useState<SourceId>('bass');
  const [target, setTarget] = useState('overlay:all:opacity');
  const [profileId, setProfileId] = useState(profiles[0]?.id ?? '');
  const [note, setNote] = useState('');
  const profile = profiles.find((p) => p.id === profileId) ?? profiles[0];
  return (
    <details className="sc-ovgroup" data-testid="mod-matrix">
      <summary data-testid="mod-matrix-summary">Modulation matrix · {assignments.length} assignment{assignments.length === 1 ? '' : 's'}</summary>
      <p className="sc-hint">Assign what the music does (a band, a kick, a snare, an onset, the beat or bar) to what the picture does. Several assignments can drive one parameter; a missing audio input never stops the rest. Flash safety still limits how fast brightness may rise.</p>
      <Estimates />
      <ul className="sc-fx__list" data-testid="mod-list">{assignments.map((a) => <Row key={a.id} a={a} targets={targets} />)}</ul>
      {!assignments.length && <p className="sc-hint" data-testid="mod-empty">No assignments yet. Pick a source and a parameter below, or apply a performance profile.</p>}
      <div className="sc-row">
        <label className="sc-field"><span>Source</span>
          <select className="sc-select" aria-label="New assignment source" data-testid="mod-new-source" value={source} onChange={(e) => setSource(e.target.value as SourceId)}>{SOURCES.map((o) => <option key={o.id} value={o.id}>{SOURCE_LABEL[o.id]}</option>)}</select>
        </label>
        <label className="sc-field"><span>Drives</span>
          <select className="sc-select" aria-label="New assignment target" data-testid="mod-new-target" value={target} onChange={(e) => setTarget(e.target.value)}>{targets.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
        </label>
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="mod-add" onClick={() => { c.addAssignment({ source, target, label: targets.find((t) => t.value === target)?.label ?? target }); }}>Add assignment</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="mod-clear" disabled={!assignments.length} onClick={() => c.setAssignments([])}>Clear all</button>
      </div>

      <h3 className="sc-view__sub">Performance profiles</h3>
      <div className="sc-row">
        <select className="sc-select" aria-label="Performance profile" data-testid="mod-profile" value={profile?.id ?? ''} onChange={(e) => setProfileId(e.target.value)}>
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.builtin ? '' : ' (custom)'}</option>)}
        </select>
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="mod-profile-apply" disabled={!profile} onClick={() => { if (profile) { for (const a of assignmentsFor(profile, DEFAULT_ROLE_TARGETS)) c.addAssignment(a); setNote(`Added ${PROFILE_ROLES.length} assignments from “${profile.name}”: all overlays. Retarget any row above.`); } }}>Apply to all overlays</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="mod-profile-duplicate" disabled={!profile} onClick={() => { if (profile) { const id = c.duplicateModProfile(profile.id, `${profile.name} copy`); if (id) setProfileId(id); } }}>Duplicate</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="mod-profile-delete" disabled={!profile || profile.builtin} onClick={() => { if (profile) { c.deleteModProfile(profile.id); setProfileId(profiles[0]?.id ?? ''); } }}>Delete</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="mod-profile-export" onClick={() => { const url = URL.createObjectURL(new Blob([c.exportModProfiles()], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'signal-control-profiles.json'; a.click(); URL.revokeObjectURL(url); }}>Export custom</button>
        <label className="sc-btn sc-btn--small">Import<input type="file" accept="application/json,.json" data-testid="mod-profile-import" hidden onChange={async (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) setNote(c.importModProfiles(await file.text()).message); }} /></label>
      </div>
      {profile && <p className="sc-hint" data-testid="mod-profile-desc">{profile.description}</p>}
      {profile && !profile.builtin && <details className="sc-ovgroup" data-testid="mod-profile-edit"><summary>Edit “{profile.name}”</summary><ProfileEditor profile={profile} /></details>}
      {profile?.builtin && <p className="sc-hint">Built-in profiles are fixed; duplicate one to edit it.</p>}
      {note && <p className="sc-hint" role="status" data-testid="mod-note">{note}</p>}
    </details>
  );
}
