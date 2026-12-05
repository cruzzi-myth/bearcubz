import { useState, useSyncExternalStore } from 'react';
import type { ActionKind, Section } from '../lib/director';
import { useShow } from './shared';

const SECTION_LABEL: Record<Section, string> = { unknown: 'Unknown', steady: 'Steady groove', build: 'Build-up', drop: 'Drop', breakdown: 'Breakdown' };
const PREF_SECTIONS = ['steady', 'build', 'drop', 'breakdown'] as const;
const KINDS: readonly { kind: ActionKind; label: string; one: string }[] = [
  { kind: 'look', label: 'Saved looks', one: 'look' }, { kind: 'cinematic', label: 'Cinematics', one: 'cinematic' }, { kind: 'variation', label: 'Cinematic variations', one: 'variation' },
  { kind: 'background', label: 'Backgrounds', one: 'background' }, { kind: 'foreground', label: 'Foreground styles', one: 'foreground style' }, { kind: 'overlay', label: 'Saved overlay configurations', one: 'overlay configuration' },
  { kind: 'atmosphere', label: 'Saved atmospheres', one: 'atmosphere' }, { kind: 'effects', label: 'FX chains', one: 'FX chain' }, { kind: 'external', label: 'Imported effects', one: 'imported effect' }, { kind: 'transition', label: 'Transitions', one: 'transition' },
];
const TRANSITIONS = [{ id: 'cut', name: 'Cut (no fade)' }, { id: 'quick', name: 'Quick fade (0.8 s)' }, { id: 'slow', name: 'Slow fade (4 s)' }];
const BACKDROPS = ['black', 'midnight', 'violet'].map((id) => ({ id, name: id }));
const STYLES = ['spectrum', 'waveform', 'ring', 'particles'].map((id) => ({ id, name: id }));

/** The Intelligent Visual Director (Engine → Director). Off by default; it estimates, suggests, and only acts when you let it. */
export function DirectorPanel() {
  const { c, s } = useShow();
  const d = s.director;
  const looks = useSyncExternalStore(c.looks.subscribe, c.looks.getSnapshot).configs;
  const customs = useSyncExternalStore(c.customEffects.subscribe, c.customEffects.getSnapshot);
  const options: Record<ActionKind, { id: string; name: string }[]> = {
    look: looks.map((l) => ({ id: l.id, name: l.name })),
    cinematic: s.presets.map((p) => ({ id: p.id, name: `${p.id} ${p.shortName ?? p.name}` })),
    variation: s.presets.flatMap((p) => c.variationsOf(p.id).map((v) => ({ id: `${p.id}/${v.id}`, name: `${p.id} · ${v.name}` }))),
    background: BACKDROPS, foreground: STYLES, transition: TRANSITIONS,
    overlay: s.overlayLibrary.configs.map((o) => ({ id: o.id, name: o.name })),
    effects: s.savedRacks.map((n) => ({ id: n, name: n })),
    external: customs.filter((x) => x.status === 'tested').map((x) => ({ id: x.id, name: x.name })),
    atmosphere: c.atmosphereNames().map((n) => ({ id: n, name: n })),
  };
  /** What the operator knows it by (a variation by its label, a look by its name), never the internal id. */
  const nameOf = (kind: ActionKind | null, id: string | null | undefined) => (id === undefined || id === null || kind === null ? '' : options[kind].find((o) => o.id === id)?.name ?? id);
  const kindWord = (k: ActionKind) => KINDS.find((x) => x.kind === k)?.one ?? k;
  const [familyName, setFamilyName] = useState('');
  const families = Object.entries(d.prefs.families);
  const setFamily = (name: string, members: string[] | null) => { const next = { ...d.prefs.families }; if (members === null) delete next[name]; else next[name] = members; c.setDirectorPrefs({ families: next }); };
  const toggle = (section: (typeof PREF_SECTIONS)[number], kind: ActionKind, id: string, on: boolean) => {
    const current = d.prefs.allowed[section][kind] ?? [];
    c.setDirectorPrefs({ allowed: { ...d.prefs.allowed, [section]: { ...d.prefs.allowed[section], [kind]: on ? [...current, id] : current.filter((x) => x !== id) } } });
  };
  return (
    <div data-testid="director-panel">
      <p className="sc-hint" data-testid="director-promise">The director listens to the music and <strong>estimates</strong> whether it is a steady groove, a build-up, a drop or a breakdown, from loudness, bass, the kick and spectral change. It is a guess with a confidence, not knowledge of the track. It is off every time the app starts, it only ever uses the looks, cinematics and chains you tick below, and any move you make by hand pauses it for a minute.</p>
      <fieldset className="sc-ovgroup" aria-label="Director mode">
        <legend>Mode</legend>
        {([['off', 'Off'], ['manual', 'Manual: watch and explain only, never act'], ['assisted', 'Assisted: suggest, you press the button'], ['hybrid', 'Hybrid: act for you, but stand down for a minute after any move by hand'], ['automatic', 'Automatic: act for you and keep going after your moves (locks, blackout and bypass still win)']] as const).map(([mode, label]) => (
          <label key={mode} className="sc-field"><span>{label}</span><input type="radio" name="director-mode" aria-label={label} data-testid={`director-mode-${mode}`} checked={d.mode === mode} onChange={() => c.setDirectorMode(mode)} /></label>
        ))}
      </fieldset>
      {d.mode !== 'off' && (
        <dl className="sc-syncfeed" aria-label="What the director hears" data-testid="director-readout">
          <div><dt>Section (estimate)</dt><dd data-testid="director-section">{SECTION_LABEL[d.section]}{d.section !== 'unknown' ? ` · confidence ${Math.round(d.confidence * 100)}%` : ''}</dd></div>
          <div><dt>Because</dt><dd data-testid="director-reasons">{d.reasons.join('; ') || '–'}</dd></div>
          <div><dt>Suggested intensity</dt><dd data-testid="director-intensity">{d.intensity === null ? '–' : `${Math.round(d.intensity * 100)}%${d.mode === 'hybrid' || d.mode === 'automatic' ? ' (the master intensity eases toward it)' : ''}`}</dd></div>
          <div><dt>State</dt><dd data-testid="director-state">{d.paused ? 'paused: you made a move by hand' : 'watching'}</dd></div>
        </dl>
      )}
      {d.paused && <button type="button" className="sc-btn sc-btn--small" data-testid="director-resume" onClick={() => c.resumeDirector()}>Resume the director now</button>}
      {d.suggestion && (
        <div className="sc-row" role="status" data-testid="director-suggestion">
          <span>I would use the {kindWord(d.suggestion.kind)} “{options[d.suggestion.kind].find((o) => o.id === d.suggestion!.id)?.name ?? d.suggestion.id}” for this {SECTION_LABEL[d.suggestion.section].toLowerCase()} ({Math.round(d.suggestion.confidence * 100)}% sure){d.suggestion.when === 'bar' ? ', on the next bar' : ''}.</span>
          <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="director-do" onClick={() => { if (d.suggestion) c.performSuggestion(d.suggestion); }}>Do it</button>
          <button type="button" className="sc-btn sc-btn--small" data-testid="director-dismiss" onClick={() => c.dismissSuggestion()}>Not now</button>
        </div>
      )}
      <button type="button" className="sc-btn sc-btn--small" data-testid="director-restore-atmosphere" onClick={() => { const ok = c.restoreAtmosphere(); c.notify(ok ? 'The atmosphere is back as it was before the director changed it.' : 'The director has not changed the atmosphere, so there is nothing to put back.', ok ? 'info' : 'warn'); }}>Put the atmosphere back as it was</button>
      {d.last && <p className="sc-hint" data-testid="director-last">Last thing it did: {d.last}</p>}

      <h3 className="sc-view__sub">What it may use</h3>
      {PREF_SECTIONS.map((section) => (
        <details key={section} className="sc-ovgroup" data-testid={`director-pref-${section}`}>
          <summary>{SECTION_LABEL[section]} · {KINDS.reduce((n, k) => n + (d.prefs.allowed[section][k.kind]?.length ?? 0), 0)} allowed</summary>
          {KINDS.map(({ kind, label }) => (
            <fieldset key={kind} className="sc-ovgroup"><legend>{label}</legend>
              {!options[kind].length && <p className="sc-hint">None saved yet.</p>}
              {options[kind].slice(0, 40).map((o) => (
                <label key={o.id} className="sc-field"><span>{o.name}</span><input type="checkbox" className="sc-switch" aria-label={`${SECTION_LABEL[section]}: allow ${label.toLowerCase()} ${o.name}`} checked={(d.prefs.allowed[section][kind] ?? []).includes(o.id)} onChange={(e) => toggle(section, kind, o.id, e.target.checked)} /></label>
              ))}
            </fieldset>
          ))}
        </details>
      ))}
      <h3 className="sc-view__sub">Locks, exclusions and repetition</h3>
      <fieldset className="sc-ovgroup" data-testid="director-locks"><legend>Manual locks: the director may not change these</legend>
        {KINDS.map(({ kind, label }) => (
          <label key={kind} className="sc-field"><span>{label}</span><input type="checkbox" className="sc-switch" aria-label={`Lock ${label.toLowerCase()}`} checked={d.prefs.locked.includes(kind)} onChange={(e) => c.setDirectorPrefs({ locked: e.target.checked ? [...d.prefs.locked, kind] : d.prefs.locked.filter((k) => k !== kind) })} /></label>
        ))}
      </fieldset>
      <details className="sc-ovgroup" data-testid="director-excluded"><summary>Never choose these · {d.prefs.excluded.length}</summary>
        {KINDS.flatMap(({ kind, label }) => options[kind].slice(0, 40).map((o) => (
          <label key={`${kind}:${o.id}`} className="sc-field"><span>{label}: {o.name}</span><input type="checkbox" className="sc-switch" aria-label={`Never choose ${label.toLowerCase()} ${o.name}`} checked={d.prefs.excluded.includes(`${kind}:${o.id}`)} onChange={(e) => c.setDirectorPrefs({ excluded: e.target.checked ? [...d.prefs.excluded, `${kind}:${o.id}`] : d.prefs.excluded.filter((x) => x !== `${kind}:${o.id}`) })} /></label>
        )))}
      </details>
      <label className="sc-slider"><span className="sc-slider__row"><span>Do not repeat its last choices</span><output>{d.prefs.repeatWindow === 0 ? 'may repeat' : `last ${d.prefs.repeatWindow}`}</output></span><input type="range" min={0} max={8} step={1} value={d.prefs.repeatWindow} aria-label="Director repetition limit" onChange={(e) => c.setDirectorPrefs({ repeatWindow: Number(e.target.value) })} /></label>

      <h3 className="sc-view__sub">Visual families</h3>
      <p className="sc-hint">A family is one creative direction (for example “Liquid” or “Neon”). The Director only puts things together that share a family with the scene on air; a thing in no family fits with anything. Add a family, then tick what belongs to it. Nothing is combined just because it is available.</p>
      <div className="sc-row">
        <input className="sc-input" aria-label="New family name" data-testid="director-family-name" value={familyName} maxLength={40} onChange={(e) => setFamilyName(e.target.value)} />
        <button type="button" className="sc-btn sc-btn--small" data-testid="director-family-add" disabled={!familyName.trim() || families.length >= 12} onClick={() => { setFamily(familyName.trim(), []); setFamilyName(''); }}>Add family</button>
      </div>
      {families.map(([name, members]) => (
        <details key={name} className="sc-ovgroup" data-testid={`director-family-${name}`}>
          <summary>{name} · {members.length} member{members.length === 1 ? '' : 's'}</summary>
          {KINDS.filter((k) => k.kind !== 'transition').map(({ kind, label }) => options[kind].length > 0 && (
            <fieldset key={kind} className="sc-ovgroup"><legend>{label}</legend>
              {options[kind].slice(0, 60).map((o) => { const key = `${kind}:${o.id}`; return (
                <label key={key} className="sc-field"><span>{o.name}</span><input type="checkbox" className="sc-switch" aria-label={`Family ${name}: ${kindWord(kind)} ${o.name}`} checked={members.includes(key)} onChange={(e) => setFamily(name, e.target.checked ? [...members, key] : members.filter((m) => m !== key))} /></label>); })}
            </fieldset>
          ))}
          <button type="button" className="sc-btn sc-btn--small" aria-label={`Remove family ${name}`} onClick={() => setFamily(name, null)}>Remove this family</button>
        </details>
      ))}

      <h3 className="sc-view__sub">Decision history</h3>
      <ol className="sc-fx__list" data-testid="director-history" aria-label="What the director saw and did, newest first">
        {!d.history.length && <li className="sc-hint">Nothing yet.</li>}
        {d.history.slice(0, 30).map((h) => (
          <li key={`${h.at}-${h.result}-${h.id ?? ''}`} className="sc-hint" data-result={h.result}>
            {new Date(h.at).toLocaleTimeString()} · {h.mode} · {SECTION_LABEL[h.section]} ({Math.round(h.confidence * 100)}%) · {h.result === 'done' ? `did: ${h.kind} “${nameOf(h.kind, h.id)}”` : h.result === 'suggested' ? `suggested: ${h.kind} “${nameOf(h.kind, h.id)}”` : h.result === 'dismissed' ? `you declined: ${h.kind} “${nameOf(h.kind, h.id)}”` : h.result === 'refused' ? `could not apply: ${h.kind} “${nameOf(h.kind, h.id)}”` : 'noted'} — {h.why}
          </li>
        ))}
      </ol>

      <h3 className="sc-view__sub">Limits</h3>
      <label className="sc-slider"><span className="sc-slider__row"><span>Lowest intensity</span><output>{Math.round(d.prefs.intensityMin * 100)}%</output></span><input type="range" min={0} max={1} step={0.05} value={d.prefs.intensityMin} aria-label="Director lowest intensity" onChange={(e) => c.setDirectorPrefs({ intensityMin: Number(e.target.value) })} /></label>
      <label className="sc-slider"><span className="sc-slider__row"><span>Highest intensity</span><output>{Math.round(d.prefs.intensityMax * 100)}%</output></span><input type="range" min={0.2} max={1} step={0.05} value={d.prefs.intensityMax} aria-label="Director highest intensity" onChange={(e) => c.setDirectorPrefs({ intensityMax: Number(e.target.value) })} /></label>
      <label className="sc-slider"><span className="sc-slider__row"><span>Least time between choices</span><output>{d.prefs.minSecondsBetween} s</output></span><input type="range" min={4} max={300} step={2} value={d.prefs.minSecondsBetween} aria-label="Director least seconds between choices" onChange={(e) => c.setDirectorPrefs({ minSecondsBetween: Number(e.target.value) })} /></label>
      <label className="sc-slider"><span className="sc-slider__row"><span>Only act when at least this sure</span><output>{Math.round(d.prefs.minConfidence * 100)}%</output></span><input type="range" min={0.3} max={0.95} step={0.05} value={d.prefs.minConfidence} aria-label="Director minimum confidence" onChange={(e) => c.setDirectorPrefs({ minConfidence: Number(e.target.value) })} /></label>
      <label className="sc-slider"><span className="sc-slider__row"><span>Keep a scene at least this long</span><output>{d.prefs.minSceneSeconds} s</output></span><input type="range" min={0} max={300} step={5} value={d.prefs.minSceneSeconds} aria-label="Director minimum scene duration" data-testid="director-min-scene" onChange={(e) => c.setDirectorPrefs({ minSceneSeconds: Number(e.target.value) })} /></label>
      <label className="sc-field"><span>Wait for the next bar line</span><input type="checkbox" className="sc-switch" aria-label="Director waits for the bar" checked={d.prefs.onBar} onChange={(e) => c.setDirectorPrefs({ onBar: e.target.checked })} /></label>
      <p className="sc-hint">It never changes flash safety, blackout, the emergency bypass or your audio input, and flash safety still limits everything it chooses.</p>
    </div>
  );
}
