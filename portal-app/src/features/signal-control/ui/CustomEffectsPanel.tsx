import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CUSTOM_LIMITS, parseCustomEffect } from '../fx/customSource';
import { startPreview } from '../engine/customEffects';
import { STARTER_EFFECTS, STARTER_PACK_VERSION } from '../fx/starterPack';
import { confirmAction } from './confirm';
import { useShow } from './shared';

/** One animated off-air preview at a time (each is its own graphics context). Parameters can be tried here without touching the show. */
function Preview({ id, name }: { id: string; name: string }) {
  const { c } = useShow();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState('');
  const [values, setValues] = useState<Record<string, number | boolean | string>>({});
  const record = c.customEffects.getSnapshot().find((r) => r.id === id);
  const parsed = record ? parseCustomEffect(record.source, record.fileName || 'effect.fs') : null;
  const spec = parsed && parsed.ok ? parsed.spec : null;
  useEffect(() => {
    if (!spec || !canvas.current) return undefined;
    setNote('');
    return startPreview(spec, canvas.current, setNote, values);
  }, [spec?.id, values]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!spec) return null;
  return (
    <div data-testid={`custom-preview-${id}`}>
      <canvas ref={canvas} width={256} height={144} aria-label={`Animated off-air preview of ${name}`} data-testid={`custom-preview-canvas-${id}`} style={{ width: '100%', maxWidth: 320, borderRadius: 4, background: '#000' }} />
      {spec.params.map((p) => p.type === 'float'
        ? <label key={p.id} className="sc-field"><span>{p.label}</span><input type="range" min={p.min} max={p.max} step={(p.max - p.min) / 100} value={typeof values[p.id] === 'number' ? (values[p.id] as number) : p.default} aria-label={`Preview ${name} ${p.label}`} onChange={(e) => setValues({ ...values, [p.id]: Number(e.target.value) })} /></label>
        : null)}
      {note && <p className="sc-hint sc-hint--warn" role="alert">{note}</p>}
      <p className="sc-hint">This is a private preview over a test picture. It does not change the show.</p>
    </div>
  );
}

/** An animated off-air preview of a starter effect straight from the pack, before it is installed. */
function StarterPreview({ source, file, name }: { source: string; file: string; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    const parsed = parseCustomEffect(source, file);
    if (!parsed.ok || !canvas.current) { setNote('This effect could not be read.'); return undefined; }
    setNote('');
    return startPreview(parsed.spec, canvas.current, setNote);
  }, [source, file]);
  return <div><canvas ref={canvas} width={256} height={144} aria-label={`Animated off-air preview of ${name}`} data-testid="starter-preview-canvas" style={{ width: '100%', maxWidth: 280, borderRadius: 4, background: '#000' }} />{note && <p className="sc-hint sc-hint--warn" role="alert">{note}</p>}</div>;
}

/** The built-in starter pack: ten original effects to install one by one or all at once. Installing never puts anything on the picture. */
function StarterPack() {
  const { c } = useShow();
  const lib = c.customEffects;
  const list = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const installed = STARTER_EFFECTS.filter((s) => list.some((r) => r.starter?.key === s.key)).length;
  const say = (text: string) => setMessage(text);
  const toggle = (key: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(key); else n.delete(key); return n; });
  return (
    <details className="sc-ovgroup" data-testid="starter-pack">
      <summary data-testid="starter-pack-summary">Starter pack · version {STARTER_PACK_VERSION} · {installed} of {STARTER_EFFECTS.length} installed</summary>
      <p className="sc-hint" data-testid="starter-pack-note">Ten original effects written for Signal Control (public domain, CC0). Installing one only adds it to the list below, after the same off-air check as any import. <strong>Nothing is added to the picture or the projector until you add it to the FX Rack yourself.</strong></p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="starter-install-all" onClick={() => { const r = lib.installAllStarters(); say(`Installed ${r.added}${r.skipped ? `, ${r.skipped} already there` : ''}${r.failed.length ? `, ${r.failed.length} failed: ${r.failed.join('; ')}` : ''}.`); }}>Install all</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="starter-install-selected" disabled={!picked.size} onClick={() => { let added = 0; for (const key of picked) if (lib.installStarter(key).ok) added += 1; setPicked(new Set()); say(`Installed ${added} of ${picked.size} selected.`); }}>Install selected ({picked.size})</button>
      </div>
      <ul className="sc-fx__list">
        {STARTER_EFFECTS.map((s) => {
          const parsed = parseCustomEffect(s.source, s.file);
          const name = parsed.ok ? parsed.spec.name : s.key;
          const state = lib.starterState(s.key);
          const record = list.find((r) => r.starter?.key === s.key);
          return (
            <li key={s.key} className="sc-fx__row" data-testid={`starter-${s.key}`} data-state={state}>
              <div className="sc-fx__head">
                <input type="checkbox" className="sc-switch" aria-label={`Select ${name}`} disabled={state !== 'not-installed'} checked={picked.has(s.key)} onChange={(e) => toggle(s.key, e.target.checked)} />
                <strong>{name}</strong>
                <small data-testid={`starter-perf-${s.key}`}>{s.note}{record?.measuredMs != null ? ` · ${record.measuredMs < 0.1 ? 'under 0.1' : record.measuredMs.toFixed(1)} ms at 1080p on this Mac` : ' · timed when installed'} · {parsed.ok ? parsed.spec.params.length : 0} adjustable parameter{parsed.ok && parsed.spec.params.length === 1 ? '' : 's'}</small>
                <span className="sc-tag" data-testid={`starter-state-${s.key}`}>{state === 'installed' ? `installed (v${record?.starter?.version})` : state === 'update-available' ? `update available (installed v${record?.starter?.version})` : 'not installed'}</span>
              </div>
              <p className="sc-hint">{parsed.ok ? parsed.spec.description : ''} Audio: its strength and wet/dry follow the music through the modulation matrix, and each of its parameters can take an audio link in the FX Rack.</p>
              <div className="sc-row">
                <button type="button" className="sc-btn sc-btn--small" aria-pressed={previewing === s.key} data-testid={`starter-preview-${s.key}`} onClick={() => setPreviewing(previewing === s.key ? null : s.key)}>{previewing === s.key ? 'Stop preview' : 'Animated preview'}</button>
                {state === 'not-installed'
                  ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid={`starter-install-${s.key}`} onClick={() => { const r = lib.installStarter(s.key); say(r.ok ? `${name} installed.` : r.errors[0] ?? 'Not installed.'); }}>Install</button>
                  : <>
                    <button type="button" className="sc-btn sc-btn--small" data-testid={`starter-restore-${s.key}`} onClick={() => { const r = lib.restoreStarter(s.key); say(r.ok ? `${name} restored to the original that ships with the pack.` : r.errors[0] ?? 'Not restored.'); }}>{state === 'update-available' ? 'Update' : 'Restore original'}</button>
                    <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid={`starter-remove-${s.key}`} onClick={() => { void confirmAction(`Remove “${name}”? A saved chain that uses it loses it. You can install it again from here.`, 'Remove').then((yes) => { if (yes && record) { lib.remove(record.id); say(`${name} removed.`); } }); }}>Remove</button>
                  </>}
              </div>
              {previewing === s.key && <StarterPreview source={s.source} file={s.file} name={name} />}
            </li>
          );
        })}
      </ul>
      {message && <p className="sc-hint" role="status" data-testid="starter-message">{message}</p>}
      <p className="sc-hint">“Restore original” puts the effect’s text and licence note back exactly as the pack ships it. To return a parameter to its default, use Reset on the effect’s row in the FX Rack.</p>
    </details>
  );
}

/**
 * Custom Effects: your own shaders, kept apart from the ones that ship with Signal Control. A file is read as text, checked off-air
 * (compiled in a private context and drawn once), and only then offered in the effect browser and the FX Rack. A shader is not a
 * script: it cannot reach the network or your files. If one fails later it is switched off on its own and the rest carry on.
 */
export function CustomEffectsPanel() {
  const { c } = useShow();
  const lib = c.customEffects;
  const list = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState<string | null>(null);

  const add = async (files: File[]) => {
    setBusy(true); setMessage('');
    const said: string[] = [];
    for (const file of files.slice(0, 10)) {
      const out = await lib.importFile(file);
      said.push(out.ok ? `${file.name}: passed the off-air check${out.record.measuredMs !== null ? ` (${out.record.measuredMs.toFixed(1)} ms at 1080p)` : ''}.` : `${file.name}: not added. ${out.errors[0] ?? ''}`);
    }
    setMessage(said.join(' · ')); setBusy(false);
  };
  const download = (id: string) => {
    const out = lib.exportSource(id); if (!out) return;
    const url = URL.createObjectURL(new Blob([out.text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: out.fileName }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="sc-customfx" data-testid="custom-effects">
      <StarterPack />
      <p className="sc-hint">Import a single-pass GLSL effect (Signal Control’s form, with <code>// @param</code> lines) or a single-pass ISF file. Every import is checked off-air before it can go on air. Nothing runs from the file but the shader; it cannot use the network. Limits: {CUSTOM_LIMITS.maxBytes / 1024} KB, {CUSTOM_LIMITS.maxParams} parameters, loops of at most {CUSTOM_LIMITS.maxLoopBound}, one pass. The emergency bypass and the performance budget apply to custom effects like any other; the performance budget pauses them first.</p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={busy} data-testid="custom-import" onClick={() => input.current?.click()}>{busy ? 'Checking…' : 'Import effect…'}</button>
        <input ref={input} type="file" multiple hidden accept=".fs,.glsl,.frag,.isf,.txt,text/plain" data-testid="custom-input" onChange={(e) => { const files = [...(e.target.files ?? [])]; if (files.length) void add(files); e.target.value = ''; }} />
        <span className="sc-hint" data-testid="custom-count">{list.length} custom effect{list.length === 1 ? '' : 's'}</span>
      </div>
      {message && <p className="sc-hint" role="status" data-testid="custom-message">{message}</p>}
      <ul className="sc-fx__list" data-testid="custom-list">
        {list.map((r) => {
          const parsed = parseCustomEffect(r.source, r.fileName || 'effect.fs');
          const params = parsed.ok ? parsed.spec.params : [];
          return (
            <li key={r.id} className={`sc-fx__row${r.status === 'tested' ? ' is-on' : ''}`} data-testid={`custom-${r.id}`} data-status={r.status}>
              <div className="sc-fx__head">
                <strong>{r.name}</strong>
                <span className={`sc-tag${r.status === 'tested' ? '' : ' sc-tag--warn'}`} data-testid={`custom-status-${r.id}`}>{r.status === 'tested' ? 'passed off-air' : 'failed the check: cannot be used'}</span>
                <small>{r.format.toUpperCase()} · {r.measuredMs !== null ? (r.measuredMs < 0.1 ? 'under 0.1 ms at 1080p' : `${r.measuredMs.toFixed(1)} ms at 1080p`) : 'not timed'} · {params.length} parameter{params.length === 1 ? '' : 's'}{params.length ? `: ${params.map((p) => p.label).join(', ')}` : ''}</small>
              </div>
              {r.diagnostics.length > 0 && <ul className="sc-hint" aria-label={`Diagnostics for ${r.name}`} data-testid={`custom-diagnostics-${r.id}`}>{r.diagnostics.map((d) => <li key={d}>{d}</li>)}</ul>}
              <details>
                <summary>Source and licence</summary>
                <div className="sc-row">
                  <label className="sc-field"><span>Author</span><input className="sc-input" aria-label={`Author of ${r.name}`} defaultValue={r.license.author} maxLength={120} onBlur={(e) => lib.setLicense(r.id, { author: e.target.value })} /></label>
                  <label className="sc-field"><span>Licence</span><input className="sc-input" aria-label={`Licence of ${r.name}`} data-testid={`custom-licence-${r.id}`} defaultValue={r.license.licence} maxLength={120} placeholder="e.g. CC0, MIT, original" onBlur={(e) => lib.setLicense(r.id, { licence: e.target.value })} /></label>
                  <label className="sc-field"><span>Source</span><input className="sc-input" aria-label={`Source of ${r.name}`} defaultValue={r.license.source} maxLength={300} placeholder="where it came from" onBlur={(e) => lib.setLicense(r.id, { source: e.target.value })} /></label>
                </div>
                <p className="sc-hint">Record the licence of anything you use in a public or commercial show. Signal Control does not check it for you.</p>
              </details>
              {previewing === r.id && <Preview id={r.id} name={r.name} />}
              <div className="sc-row">
                <button type="button" className="sc-btn sc-btn--small" onClick={() => { const next = lib.retest(r.id); setMessage(next ? `${r.name}: ${next.status === 'tested' ? 'passed again' : 'still fails'}.` : ''); }}>Test off air again</button>
                {r.status === 'tested' && <button type="button" className="sc-btn sc-btn--small" aria-pressed={previewing === r.id} data-testid={`custom-preview-toggle-${r.id}`} onClick={() => setPreviewing(previewing === r.id ? null : r.id)}>{previewing === r.id ? 'Stop preview' : 'Animated preview'}</button>}
                <button type="button" className="sc-btn sc-btn--small" aria-pressed={r.favorite} onClick={() => lib.toggleFavorite(r.id)}>{r.favorite ? '★ Favourite' : '☆ Favourite'}</button>
                <button type="button" className="sc-btn sc-btn--small" onClick={() => download(r.id)}>Export source</button>
                <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid={`custom-remove-${r.id}`} onClick={() => { void confirmAction(`Remove “${r.name}”? A saved chain that uses it loses it; your file on disk is untouched.`, 'Remove').then((yes) => { if (yes) lib.remove(r.id); }); }}>Remove</button>
              </div>
            </li>
          );
        })}
        {!list.length && <li className="sc-hint">No custom effects yet.</li>}
      </ul>
    </div>
  );
}
