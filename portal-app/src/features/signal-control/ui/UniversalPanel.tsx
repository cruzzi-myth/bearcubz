import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { COLLECTION_LABELS, COLLECTIONS, EMPTY_QUERY, ROLES, ROLE_ACTIONS, ROLE_LABELS, browse, roleSupport, type Query, type Role, type UniversalAsset } from '../lib/universal';
import { DEFAULT_IMPORT, type FileAssessment, type ImportOptions } from '../engine/universalLibrary';
import { formatBytes, profileFor } from '../lib/mediaLimits';
import { ImportQuality } from './ImportQuality';
import { ARTWORK_ACCEPT } from './OverlayAssets';
import { confirmAction } from './confirm';
import { megabytes } from './libraryShared';
import { useShow } from './shared';

const PAGE = 48;
const seconds = (s: number) => (s > 0 ? `${s < 10 ? s.toFixed(2) : s.toFixed(1)} s` : 'still');
const KIND_LABEL = { still: 'Still', animation: 'Animation', video: 'Video', vector: 'Vector' } as const;

/** What "Standard (as before)" converts at, used for the size estimate shown before an import. */
const STANDARD_PROFILE = { id: 'custom', label: 'Standard', maxSide: 2048, maxFps: 0, quantizer: 20, keepAlpha: true, keepOriginal: false, hint: '' } as const;
/** The roles an import can enable, each on its own. */
const ALSO = [['cinematic', 'a cinematic preset'], ['overlay', 'overlay artwork'], ['atmosphere', 'an atmospheric texture'], ['background', 'a background layer'], ['foreground', 'a foreground layer'], ['branding', 'a branding element'], ['reactive', 'a reactive visual']] as const;
type Plan = { files: File[]; bytes: number; ok: boolean; message: string; free: number | null; assessments: FileAssessment[]; peakMemoryBytes: number; refused: number };

function Preview({ asset }: { asset: UniversalAsset }) {
  const { c } = useShow();
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true; let made: string | null = null;
    setUrl(null); setProblem('');
    void c.universal.fileOf(asset).then((file) => {
      if (!alive) return;
      if (!file) { setProblem('The media cannot be read right now: it may be missing, or Chrome needs you to reconnect local media.'); return; }
      made = URL.createObjectURL(file); setUrl(made);
    });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [c, asset]);
  if (problem) return <p className="sc-hint sc-hint--warn" data-testid="ual-preview-problem">{problem}</p>;
  if (!url) return <p className="sc-hint">Loading preview…</p>;
  // Off-air: this element belongs to the panel. It never reaches the program or the projector.
  return asset.mediaKind === 'video'
    ? <video className="sc-ual__preview" src={url} muted loop autoPlay playsInline data-testid="ual-preview" />
    : <img className="sc-ual__preview" src={url} alt={`${asset.name} preview`} data-testid="ual-preview" />;
}

export function UniversalPanel({ categories }: { categories: string[] }) {
  const { c, s } = useShow();
  const lib = c.universal;
  const state = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  // Remembered for this tab, so leaving the Library page and coming back finds the panel as it was.
  const [open, setOpenState] = useState(() => { try { return window.sessionStorage.getItem('sc5.ual-open') === '1'; } catch { return false; } });
  const setOpen = (next: boolean) => { setOpenState(next); try { window.sessionStorage.setItem('sc5.ual-open', next ? '1' : '0'); } catch { /* a convenience only */ } };
  const [query, setQuery] = useState<Query>(EMPTY_QUERY);
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_IMPORT);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [lastFiles, setLastFiles] = useState<File[]>([]);
  const [bulkText, setBulkText] = useState('');
  const [message, setMessage] = useState('');
  const [diag, setDiag] = useState<Awaited<ReturnType<typeof lib.diagnostics>> | null>(null);
  const [presetFor, setPresetFor] = useState('');
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [folderList, setFolderList] = useState<{ path: string; size: number }[] | null>(null);
  const [folderPick, setFolderPick] = useState<ReadonlySet<string>>(new Set());
  const [dropping, setDropping] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);

  // Rebuild the index when the cinematic or overlay libraries change (cheap when nothing is new).
  const overlayCount = s.overlayLibrary.assets.length;
  const mediaRevision = s.library.loaded ? Object.keys(s.library.entries).length : 0;
  useEffect(() => { if (open) void lib.refresh(); }, [lib, open, overlayCount, mediaRevision]);

  const facts = useMemo(() => {
    const map = new Map<string, { roles: Set<Role>; missing: boolean }>();
    for (const a of state.assets) map.set(a.id, { roles: lib.rolesFor(a), missing: missing.has(a.id) });
    return map;
    // The set of uses changes when the other libraries or the looks change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lib, state.assets, s.overlays, s.overlayLibrary.assets, s.library.entries, missing]);
  const customCollections = useMemo(() => [...new Set(state.assets.flatMap((a) => a.collections))].sort(), [state.assets]);
  const shown = useMemo(() => browse(state.assets, (a) => facts.get(a.id) ?? { roles: new Set<Role>(), missing: false }, query), [state.assets, facts, query]);
  const assetCategories = useMemo(() => [...new Set(state.assets.map((a) => a.category))].sort(), [state.assets]);
  const asset = state.assets.find((a) => a.id === focus) ?? null;
  const chosen = state.assets.filter((a) => selected.has(a.id));
  const distinctBytes = useMemo(() => state.assets.reduce((n, a) => n + a.bytes, 0), [state.assets]);

  const choose = async (files: File[]) => {
    if (!files.length) return;
    setLastFiles(files);
    const p = await lib.plan(files, options.storage, c.importProfile.id === 'standard' ? STANDARD_PROFILE : profileFor(c.importProfile.id, c.importProfile.custom));
    setPlan({ files, bytes: p.bytes, ok: p.ok, message: p.message, free: p.freeBytes, assessments: p.assessments, peakMemoryBytes: p.peakMemoryBytes, refused: p.refused });
  };
  const begin = (files: File[]) => {
    const { refused } = lib.start(files, options);
    setPlan(null);
    if (refused) setMessage(`${refused} file${refused === 1 ? '' : 's'} left out: at most 1000 at a time.`);
  };
  const toggle = (id: string) => setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const say = (text: string) => setMessage(text);
  const run = async (target: UniversalAsset, role: Role) => {
    const out = await lib.useAs(target.id, role, role === 'variation' ? { presetId: presetFor } : {});
    say(out.ok ? `${target.name}: ${out.detail}` : `${target.name}: ${out.error}`);
  };
  const actionsFor = (target: UniversalAsset) => ROLES.map((role) => ({ role, support: roleSupport(target, role) }));
  const doneCount = state.items.filter((i) => ['done', 'skipped', 'failed', 'cancelled'].includes(i.status)).length;
  const failed = state.items.filter((i) => i.status === 'failed' || i.status === 'cancelled');
  const working = state.items.find((i) => i.status === 'working');
  const presets = Object.values(s.library.entries).map((e) => ({ id: e.presetId, name: e.name || c.preset(e.presetId)?.name || e.presetId })).sort((a, b) => a.id.localeCompare(b.id));

  return (
    <section className={`sc-ual${dropping ? ' sc-ual--drop' : ''}`} aria-label="Visual asset library" data-testid="ual-panel"
      onDragOver={(e) => { if (open && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setDropping(true); } }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => { if (!open || !e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); setDropping(false); void choose([...e.dataTransfer.files]); }}>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-expanded={open} data-testid="ual-toggle" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Open'} the visual asset library</button>
        <span className="sc-hint" data-testid="ual-count">{state.loaded ? `${state.assets.length} asset${state.assets.length === 1 ? '' : 's'} · ${megabytes(distinctBytes)}` : 'Loading…'} — import once, use anywhere: cinematic, overlay, background, atmosphere, branding.</span>
      </div>
      {open && (
        <div className="sc-ual__body">
          <div className="sc-row sc-ual__import">
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="ual-import-files" onClick={() => input.current?.click()}>Import files…</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="ual-import-folder" onClick={() => folder.current?.click()}>Import a folder…</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="ual-from-linked" title="Adds files that stay in your linked media folder: nothing is copied" onClick={() => { void lib.folderCandidates().then((list) => { setFolderList(list ?? []); setFolderPick(new Set()); if (list === null) say('No media folder is linked. Link one on this page first.'); }); }}>Add from the linked folder…</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="ual-check-missing" onClick={() => { void lib.checkMissing().then((set) => { setMissing(set); say(set.size ? `${set.size} asset${set.size === 1 ? ' is' : 's are'} missing or cannot be read now. Open the Missing media collection.` : 'Every asset can be read.'); }); }}>Check for missing media</button>
            <input ref={input} type="file" multiple hidden accept={ARTWORK_ACCEPT} data-testid="ual-input" onChange={(e) => { void choose([...(e.target.files ?? [])]); e.target.value = ''; }} />
            <input ref={folder} type="file" hidden multiple data-testid="ual-folder-input" {...({ webkitdirectory: '' } as Record<string, string>)} onChange={(e) => { void choose([...(e.target.files ?? [])].filter((f) => /\.(gif|webp|png|jpe?g|svg|webm|mp4|mov)$/i.test(f.name))); e.target.value = ''; }} />
            <label className="sc-field"><span>Category</span><input className="sc-input" aria-label="Category for imported assets" list="ual-cats" value={options.category} maxLength={40} onChange={(e) => setOptions({ ...options, category: e.target.value })} /><datalist id="ual-cats">{[...new Set([...categories, ...assetCategories])].map((v) => <option key={v} value={v} />)}</datalist></label>
            <label className="sc-field"><span>Keep</span><select className="sc-select" aria-label="How imported assets are kept" value={options.storage} onChange={(e) => setOptions({ ...options, storage: e.target.value as ImportOptions['storage'] })}><option value="pool">One shared copy in this browser</option><option value="session">This session only</option></select></label>
            <label className="sc-field"><span>Names</span><select className="sc-select" aria-label="How imported assets are named" value={options.naming} onChange={(e) => setOptions({ ...options, naming: e.target.value as ImportOptions['naming'] })}><option value="describe">Readable from the file name</option><option value="file">Exactly the file name</option></select></label>
            <label className="sc-field"><span>Skip duplicates</span><input type="checkbox" className="sc-switch" aria-label="Skip files already in the library" checked={options.skipDuplicates} onChange={(e) => setOptions({ ...options, skipDuplicates: e.target.checked })} /></label>
          </div>
          <div className="sc-row sc-ual__also">
            <span className="sc-hint">Also make, as they import:</span>
            {ALSO.map(([key, label]) => (
              <label key={key} className="sc-field"><span>{label}</span><input type="checkbox" className="sc-switch" aria-label={`Also make ${label}`} checked={options.also[key] === true} onChange={(e) => setOptions({ ...options, also: { ...options.also, [key]: e.target.checked } })} /></label>
            ))}
            <button type="button" className="sc-btn sc-btn--small" data-testid="ual-also-all" onClick={() => setOptions({ ...options, also: Object.fromEntries(ALSO.map(([k]) => [k, true])) as ImportOptions['also'] })}>Select all roles</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="ual-also-none" onClick={() => setOptions({ ...options, also: Object.fromEntries(ALSO.map(([k]) => [k, false])) as ImportOptions['also'] })}>Clear all roles</button>
          </div>
          {folderList && (
            <div className="sc-ual__folder" data-testid="ual-folder-list">
              <div className="sc-row">
                <strong>{folderList.length ? `${folderList.length} file${folderList.length === 1 ? '' : 's'} in the linked folder not yet in the library` : 'Everything in the linked folder is already in the library.'}</strong>
                {folderList.length > 0 && <button type="button" className="sc-btn sc-btn--small" onClick={() => setFolderPick(new Set(folderList.slice(0, 200).map((f) => f.path)))}>Select the first 200</button>}
                {folderPick.size > 0 && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="ual-folder-add" onClick={() => { void lib.addFromFolder([...folderPick], options.category).then((out) => { say(`Added ${out.added} from the folder (nothing copied)${out.skipped ? `, ${out.skipped} already here` : ''}${out.problems.length ? `, ${out.problems.length} problem${out.problems.length === 1 ? '' : 's'}: ${out.problems[0]}` : ''}.`); setFolderList(null); }); }}>Add {folderPick.size} (no copy)</button>}
                <button type="button" className="sc-btn sc-btn--small" onClick={() => setFolderList(null)}>Close</button>
              </div>
              <ul className="sc-pictures__list" aria-label="Files in the linked folder">
                {folderList.slice(0, 400).map((f) => <li key={f.path}><label><input type="checkbox" checked={folderPick.has(f.path)} onChange={() => setFolderPick((prev) => { const n = new Set(prev); if (n.has(f.path)) n.delete(f.path); else n.add(f.path); return n; })} /> {f.path}</label> <span className="sc-hint">{megabytes(f.size)}</span></li>)}
              </ul>
            </div>
          )}
          <ImportQuality onChange={() => { if (plan) void choose(plan.files); }} />
          {plan && (
            <div className="sc-ual__plan" data-testid="ual-plan">
              <div className="sc-row">
                <span>{plan.files.length} file{plan.files.length === 1 ? '' : 's'}, {megabytes(plan.bytes)}{plan.free !== null ? ` · about ${megabytes(plan.free)} free in this browser` : ''}{plan.peakMemoryBytes > 0 ? ` · about ${formatBytes(plan.peakMemoryBytes)} of memory at the heaviest file` : ''}.</span>
                {plan.ok ? <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="ual-start" onClick={() => begin(plan.files)}>Start import{plan.refused ? ` (${plan.files.length - plan.refused} of ${plan.files.length})` : ''}</button> : <strong className="sc-hint--warn">{plan.message}</strong>}
                <button type="button" className="sc-btn sc-btn--small" onClick={() => setPlan(null)}>Cancel</button>
              </div>
              {plan.assessments.some((a) => a.warnings.length || a.reason || a.estimate) && (
                <ul className="sc-ual__warnings" data-testid="ual-assessments" aria-label="What these files will cost">
                  {plan.assessments.filter((a) => a.warnings.length || a.reason || a.estimate).slice(0, 12).map((a) => (
                    <li key={a.name} data-severity={a.severity}>
                      <strong>{a.name}</strong> <small>{megabytes(a.bytes)}</small>
                      {a.reason && <span className="sc-hint--warn"> {a.reason}</span>}
                      {a.warnings.map((w) => <span key={w} className="sc-hint"> {w}</span>)}
                      {a.estimate && <span className="sc-hint" data-testid="ual-estimate"> Converted size about {formatBytes(a.estimate.low)} to {formatBytes(a.estimate.high)} with this quality.</span>}
                      {a.alternatives.length > 0 && <span className="sc-hint"> Options: {a.alternatives.map((x) => x.label).join('; ')}.</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {state.items.length > 0 && (
            <div className="sc-pictures__queue" data-testid="ual-queue">
              <div className="sc-row">
                <progress max={state.items.length} value={doneCount} aria-label="Import progress" />
                <span data-testid="ual-summary">{doneCount} of {state.items.length}{working ? ` · reading “${working.name}”` : state.running ? '' : ' · finished'}</span>
                {state.activity && <span className="sc-hint" role="status" data-testid="ual-activity">{state.activity}</span>}
                {state.running && !state.paused && <button type="button" className="sc-btn sc-btn--small" data-testid="ual-pause" onClick={() => lib.pause()}>Pause</button>}
                {state.running && state.paused && <button type="button" className="sc-btn sc-btn--small" data-testid="ual-resume" onClick={() => lib.resume()}>Resume</button>}
                {state.running && <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid="ual-cancel" disabled={state.cancelling} onClick={() => lib.cancel()}>{state.cancelling ? 'Cancelling…' : 'Cancel'}</button>}
                {!state.running && failed.length > 0 && <button type="button" className="sc-btn sc-btn--small" data-testid="ual-retry" onClick={() => { if (!lib.retryFailed()) { const names = new Set(failed.map((i) => i.name)); lib.clearFinished(); begin(lastFiles.filter((f) => names.has(f.name))); } }}>Retry {failed.length} not imported</button>}
                {!state.running && <button type="button" className="sc-btn sc-btn--small" data-testid="ual-clear" onClick={() => lib.clearFinished()}>Clear list</button>}
              </div>
              <ol className="sc-pictures__list" aria-label="Files in this import">
                {state.items.map((i) => <li key={i.key} data-status={i.status} data-testid="ual-item"><span className="sc-pictures__state">{i.status}</span><span className="sc-pictures__name" title={i.name}>{i.name}</span><span className="sc-hint">{megabytes(i.bytes)}{i.note ? ` · ${i.note}` : ''}</span></li>)}
              </ol>
            </div>
          )}

          <div className="sc-row sc-ual__bar">
            <input className="sc-input" type="search" placeholder="Search the library" aria-label="Search the visual asset library" value={query.text} maxLength={60} onChange={(e) => { setQuery({ ...query, text: e.target.value }); setLimit(PAGE); }} />
            <select className="sc-select" aria-label="Collection" data-testid="ual-collection" value={query.collection} onChange={(e) => { setQuery({ ...query, collection: e.target.value as Query['collection'] }); setLimit(PAGE); }}>
              {COLLECTIONS.map((k) => <option key={k} value={k}>{COLLECTION_LABELS[k]}</option>)}
              {customCollections.map((k) => <option key={k} value={`mine:${k}`}>{k}</option>)}
            </select>
            <select className="sc-select" aria-label="Category filter" value={query.category} onChange={(e) => setQuery({ ...query, category: e.target.value })}><option value="all">All categories</option>{assetCategories.map((k) => <option key={k}>{k}</option>)}</select>
            <select className="sc-select" aria-label="Media type filter" value={query.kind} onChange={(e) => setQuery({ ...query, kind: e.target.value as Query['kind'] })}><option value="all">All types</option><option value="still">Stills</option><option value="animation">Animations</option><option value="video">Videos</option><option value="vector">Vectors</option></select>
            <select className="sc-select" aria-label="Sort" value={query.sort} onChange={(e) => setQuery({ ...query, sort: e.target.value as Query['sort'] })}><option value="added">Newest</option><option value="name">Name</option><option value="used">Last used</option><option value="size">Size</option><option value="duration">Duration</option></select>
            <button type="button" className="sc-btn sc-btn--small" aria-pressed={query.descending} onClick={() => setQuery({ ...query, descending: !query.descending })}>{query.descending ? '↓' : '↑'}</button>
            <span className="sc-hint" data-testid="ual-shown">{shown.length} shown</span>
          </div>

          {chosen.length > 0 && (
            <div className="sc-row sc-ual__bulk" data-testid="ual-bulk">
              <strong>{chosen.length} selected</strong>
              <input className="sc-input" placeholder="Category / tag / collection / name pattern" aria-label="Bulk value" value={bulkText} maxLength={40} onChange={(e) => setBulkText(e.target.value)} />
              <button type="button" className="sc-btn sc-btn--small" disabled={!bulkText.trim()} onClick={() => void lib.bulk(chosen.map((a) => a.id), (a) => ({ ...a, category: bulkText.trim() }))}>Set category</button>
              <button type="button" className="sc-btn sc-btn--small" disabled={!bulkText.trim()} onClick={() => void lib.bulk(chosen.map((a) => a.id), (a) => ({ ...a, tags: [...new Set([...a.tags, bulkText.trim().toLowerCase()])] }))}>Add tag</button>
              <button type="button" className="sc-btn sc-btn--small" disabled={!bulkText.trim()} onClick={() => void lib.bulk(chosen.map((a) => a.id), (a) => ({ ...a, collections: [...new Set([...a.collections, bulkText.trim()])] }))}>Add to collection</button>
              <button type="button" className="sc-btn sc-btn--small" disabled={!bulkText.trim()} title="Use {name}, {n} and {category}" onClick={() => void lib.bulkRename(chosen.map((a) => a.id), bulkText.trim())}>Rename with pattern</button>
              <button type="button" className="sc-btn sc-btn--small" onClick={() => void lib.bulk(chosen.map((a) => a.id), (a) => ({ ...a, favorite: true }))}>Favorite</button>
              {(['overlay', 'atmosphere', 'background'] as Role[]).map((role) => <button key={role} type="button" className="sc-btn sc-btn--small" onClick={() => { void (async () => { let ok = 0; for (const a of chosen) if ((await lib.useAs(a.id, role, { place: false })).ok) ok += 1; say(`${ok} of ${chosen.length} made available as ${ROLE_LABELS[role].toLowerCase()} artwork.`); })(); }}>{ROLE_ACTIONS[role]} (all)</button>)}
              <button type="button" className="sc-btn sc-btn--small" onClick={() => setSelected(new Set())}>Clear selection</button>
            </div>
          )}
          {message && <p className="sc-hint" role="status" data-testid="ual-message">{message}</p>}

          <div className="sc-ual__layout">
            <ul className="sc-ual__grid" aria-label="Visual assets" data-testid="ual-grid">
              {shown.slice(0, limit).map((a) => {
                const used = [...(facts.get(a.id)?.roles ?? [])];
                return (
                  <li key={a.id} className={`sc-ual__card${focus === a.id ? ' is-on' : ''}`} data-testid={`ual-${a.id}`}>
                    <input type="checkbox" className="sc-ual__check" aria-label={`Select ${a.name}`} checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
                    <button type="button" className="sc-ual__pick" aria-label={`Open ${a.name}`} onClick={() => setFocus(a.id)}>
                      <span className="sc-ual__pic">{state.thumbs[a.id] ? <img src={state.thumbs[a.id]} alt="" width={160} height={90} loading="lazy" /> : <span className="sc-fxb__wait">{KIND_LABEL[a.mediaKind]}</span>}</span>
                      <strong>{a.name}</strong>
                      <small>{KIND_LABEL[a.mediaKind]}{a.hasAlpha ? ' · transparent' : ''} · {a.width}×{a.height}{a.durationSec ? ` · ${seconds(a.durationSec)}` : ''}{used.length ? ` · in use` : ''}</small>
                    </button>
                    <button type="button" className="sc-btn sc-btn--icon sc-ual__star" aria-pressed={a.favorite} aria-label={`${a.favorite ? 'Unfavorite' : 'Favorite'} ${a.name}`} onClick={() => void lib.toggleFavorite(a.id)}>{a.favorite ? '★' : '☆'}</button>
                  </li>
                );
              })}
              {!shown.length && <li className="sc-hint">{state.assets.length ? 'Nothing matches the search or filter.' : 'Nothing here yet. Import files, or open the library again after adding cinematics or overlay artwork: they are listed automatically.'}</li>}
              {shown.length > limit && <li><button type="button" className="sc-btn sc-btn--small" data-testid="ual-more" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more of {shown.length - limit}</button></li>}
            </ul>

            <aside className="sc-ual__inspector" aria-label="Asset details" data-testid="ual-inspector">
              {!asset ? <p className="sc-hint">Choose an asset to see where it is used, preview it and use it somewhere new.</p> : (
                <>
                  <h3 className="sc-view__sub">{asset.name}</h3>
                  <Preview asset={asset} />
                  <dl className="sc-perf">
                    <dt>Format</dt><dd>{asset.mime} · {KIND_LABEL[asset.mediaKind]}{asset.hasAlpha ? ' · transparent' : ''}</dd>
                    <dt>Size</dt><dd>{asset.width}×{asset.height} · {megabytes(asset.bytes)}{asset.durationSec ? ` · ${seconds(asset.durationSec)}` : ''}{asset.frames > 1 && asset.durationSec ? ` · ${Math.round(asset.frames / asset.durationSec)} frames/s` : ''}</dd>
                    <dt>Stored</dt><dd data-testid="ual-source">{lib.locateSource(asset)}</dd>
                    <dt>Optimized</dt><dd>{asset.mediaKind === 'animation' || asset.mediaKind === 'still' ? 'The original is kept as it is. A playable video is made on this Mac the first time it is used as a cinematic, and reused after that.' : 'Used as it is: no conversion is needed.'}</dd>
                    {asset.license.source || asset.license.licence ? <><dt>Source</dt><dd>{[asset.license.source, asset.license.licence].filter(Boolean).join(' · ')}</dd></> : null}
                    <dt>Used in</dt><dd data-testid="ual-usage">{lib.usage(asset).map((u) => u.label).join(' · ') || 'Nothing yet'}</dd>
                  </dl>
                  {/* Individual roles: each can be switched on or off for this asset on its own, with Select all and Clear all. */}
                  <fieldset className="sc-ovgroup sc-ual__roles" data-testid="ual-roles">
                    <legend>Roles this asset is registered for</legend>
                    <div className="sc-row">
                      {(ROLES.filter((r) => r !== 'variation') as Role[]).map((role) => {
                        const support = roleSupport(asset, role);
                        const has = lib.rolesFor(asset).has(role);
                        const stored = asset.roles.includes(role);
                        return (
                          <label key={role} className="sc-field" title={support.ok ? (has && !stored ? 'In use right now; it stays listed while something uses it' : undefined) : support.why}>
                            <span>{ROLE_LABELS[role]}</span>
                            <input type="checkbox" className="sc-switch" aria-label={`Role: ${ROLE_LABELS[role]}`} data-testid={`ual-role-${role}`} disabled={!support.ok} checked={has} onChange={(e) => { void (e.target.checked ? (role === 'cinematic' ? lib.useAs(asset.id, 'cinematic') : lib.enableRoles([asset.id], [role])) : lib.removeRole(asset.id, role)); }} />
                          </label>
                        );
                      })}
                      <button type="button" className="sc-btn sc-btn--small" data-testid="ual-roles-all" onClick={() => void lib.enableRoles([asset.id], (ROLES.filter((r) => r !== 'variation' && r !== 'cinematic' && roleSupport(asset, r).ok)) as Role[]).then((out) => say(`${out.registered} role${out.registered === 1 ? '' : 's'} added${out.failed.length ? `; ${out.failed[0]}` : ''}. (A cinematic preset is made with “Use as cinematic”.)`))}>Select all</button>
                      <button type="button" className="sc-btn sc-btn--small" data-testid="ual-roles-none" onClick={() => void lib.removeRoles([asset.id], ROLES.filter((r) => r !== 'variation') as Role[]).then(() => say('Roles cleared. Anything placed or made from this asset keeps working and still shows as in use.'))}>Clear all</button>
                    </div>
                  </fieldset>
                  <div className="sc-row sc-ual__use" role="group" aria-label="Use this asset">
                    {actionsFor(asset).map(({ role, support }) => (
                      <button key={role} type="button" className="sc-btn sc-btn--small" disabled={!support.ok || (role === 'variation' && !presetFor)} title={support.ok ? (role === 'variation' && !presetFor ? 'Choose a preset first' : ROLE_ACTIONS[role]) : support.why} data-testid={`ual-use-${role}`} onClick={() => void run(asset, role)}>{ROLE_ACTIONS[role]}</button>
                    ))}
                    <label className="sc-field"><span>Variation of</span><select className="sc-select" aria-label="Preset that gets the variation" value={presetFor} onChange={(e) => setPresetFor(e.target.value)}><option value="">Choose a preset…</option>{presets.map((p) => <option key={p.id} value={p.id}>{p.id} {p.name}</option>)}</select></label>
                  </div>
                  <div className="sc-row">
                    <label className="sc-field"><span>Name</span><input className="sc-input" aria-label="Asset name" key={`n-${asset.id}-${asset.name}`} defaultValue={asset.name} maxLength={80} onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== asset.name) void lib.rename(asset.id, e.target.value); }} /></label>
                    <label className="sc-field"><span>Category</span><input className="sc-input" aria-label="Asset category" list="ual-cats" key={`c-${asset.id}-${asset.category}`} defaultValue={asset.category} maxLength={40} onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== asset.category) void lib.setCategory(asset.id, e.target.value.trim()); }} /></label>
                    <label className="sc-field"><span>Tags</span><input className="sc-input" aria-label="Asset tags" key={`t-${asset.id}-${asset.tags.join()}`} defaultValue={asset.tags.join(', ')} onBlur={(e) => void lib.setTags(asset.id, e.target.value.split(',').map((t) => t.trim()).filter(Boolean))} /></label>
                  </div>
                  <div className="sc-row">
                    <label className="sc-field"><span>Source / author</span><input className="sc-input" aria-label="Asset source" key={`s-${asset.id}`} defaultValue={asset.license.source} maxLength={200} onBlur={(e) => void lib.setLicense(asset.id, { ...asset.license, source: e.target.value })} /></label>
                    <label className="sc-field"><span>Licence</span><input className="sc-input" aria-label="Asset licence" key={`l-${asset.id}`} defaultValue={asset.license.licence} maxLength={120} onBlur={(e) => void lib.setLicense(asset.id, { ...asset.license, licence: e.target.value })} /></label>
                  </div>
                  <div className="sc-row">
                    <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid="ual-remove" onClick={() => {
                      void (async () => {
                        const adopted = asset.source.origin === 'preset' || asset.source.origin === 'overlay';
                        if (!(await confirmAction(adopted ? `Remove “${asset.name}” from this list? The cinematic or overlay it belongs to, and its media, are not touched.` : `Remove “${asset.name}” from the library? Its shared file is deleted only if nothing else uses it.`, 'Remove'))) return;
                        const out = await lib.remove(asset.id);
                        say(out.ok ? `Removed “${asset.name}”.` : out.reason);
                        if (out.ok) setFocus(null);
                      })();
                    }}>Remove from library</button>
                    <button type="button" className="sc-btn sc-btn--small" data-testid="ual-replace" onClick={() => replaceInput.current?.click()}>Replace media…</button>
                    <input ref={replaceInput} type="file" hidden accept={ARTWORK_ACCEPT} data-testid="ual-replace-input" onChange={(e) => { const f = e.target.files?.[0]; if (f) void lib.replaceMedia(asset.id, f).then((out) => say(out.ok ? `The media behind “${asset.name}” was replaced.` : out.reason)); e.target.value = ''; }} />
                    <button type="button" className="sc-btn sc-btn--small" data-testid="ual-diagnostics" onClick={() => { void lib.diagnostics().then(setDiag); }}>Storage report</button>
                  </div>
                </>
              )}
              {diag && (
                <div className="sc-ual__diag" data-testid="ual-diag">
                  <h4 className="sc-view__sub">Storage</h4>
                  <dl className="sc-perf">
                    <dt>Assets</dt><dd>{diag.report.assets} records · {megabytes(diag.report.distinctBytes)} of distinct media</dd>
                    <dt>Shared pool</dt><dd>{diag.poolFiles} file{diag.poolFiles === 1 ? '' : 's'} · {megabytes(diag.poolBytes)}</dd>
                    <dt>Linked folder</dt><dd>{diag.report.byOrigin.folder.count} asset{diag.report.byOrigin.folder.count === 1 ? '' : 's'} · {megabytes(diag.report.byOrigin.folder.bytes)} (not copied)</dd>
                    <dt>Already imported elsewhere</dt><dd>{diag.report.byOrigin.preset.count + diag.report.byOrigin.overlay.count} indexed (not copied)</dd>
                    <dt>Thumbnails</dt><dd>{megabytes(diag.thumbBytes)}</dd>
                    <dt>Duplicate storage</dt><dd>{diag.report.duplicateBytes ? `${megabytes(diag.report.duplicateBytes)} stored more than once (${diag.duplicates.filter((g) => !g.sharedStorage).length} group${diag.duplicates.filter((g) => !g.sharedStorage).length === 1 ? '' : 's'})` : 'none'}</dd>
                    <dt>Browser storage</dt><dd>{diag.browser ? `${megabytes(diag.browser.usedBytes)} used of about ${megabytes(diag.browser.quotaBytes)}` : 'not reported'}</dd>
                  </dl>
                  {diag.unusedPoolFiles.length > 0 && (
                    <div className="sc-row">
                      <span className="sc-hint">{diag.unusedPoolFiles.length} shared file{diag.unusedPoolFiles.length === 1 ? ' is' : 's are'} not used by anything.</span>
                      <button type="button" className="sc-btn sc-btn--small" data-testid="ual-sweep" onClick={() => { void confirmAction(`Delete ${diag.unusedPoolFiles.length} shared file(s) that nothing uses? Your original files are never touched.`, 'Delete').then(async (ok) => { if (!ok) return; const n = await lib.sweepPool(diag.unusedPoolFiles); say(`Deleted ${n} unused shared file${n === 1 ? '' : 's'}.`); setDiag(await lib.diagnostics()); }); }}>Tidy unused files</button>
                    </div>
                  )}
                </div>
              )}
            </aside>
          </div>
        </div>
      )}
    </section>
  );
}
