import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { addCue, addEvent, duplicateCue, moveCue, newCue, newShow, removeCue, removeEvent, setCueDuration, updateCue, cueStarts, showDuration, EVENT_KINDS, type Cue, type CustomScene, type EventKind, type Show, type ShowEvent } from '../lib/showTimeline';
import type { RunMode } from '../lib/showRunner';
import { useShow } from './shared';
import { download } from './FxRack';

const clock = (sec: number): string => { const s = Math.max(0, Math.round(sec)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`; };
const MODES: readonly [RunMode, string][] = [['manual', 'Manual: the clock never moves on to the next cue by itself'], ['automatic', 'Automatic: runs the whole show by itself'], ['hybrid', 'Hybrid: runs by itself, steps back for 20 seconds when you move a control']];
const ACTIONS: readonly ShowEvent['action'][] = ['enter', 'exit', 'fade', 'set', 'on', 'off'];
const KIND_HELP: Record<EventKind, string> = {
  look: 'a saved look', atmosphere: 'a saved atmosphere', fx: 'a saved FX chain or one effect (by its id)', overlay: 'a saved overlay configuration (exit with “all” removes everything the show added)', branding: 'the branding layer (set = opacity)',
  background: 'background: black, midnight or violet (set = opacity)', foreground: 'foreground style: spectrum, waveform, ring or particles (exit hides it)', profile: 'a performance profile', variation: 'a variation: “variation id” of the playing cinematic, or “cinematic/variation”',
  transition: 'the crossfade between cinematics (set: 0 to 20 s)', blackout: 'blackout (the show can only lift a blackout it put on itself)', director: 'the Director: manual, assisted, hybrid or automatic', param: 'an effect parameter, “effect.parameter” (set: 0 to 100% of its range)', speed: 'media playback speed (set: 25% = 0.25×, 100% = 2×)',
};
const REHEARSAL_URL = `${import.meta.env.BASE_URL}signal-control/rehearsal`;
const BACKDROPS = ['black', 'midnight', 'violet'] as const; const STYLES = ['spectrum', 'waveform', 'ring', 'particles'] as const;
const NEEDS_VALUE: readonly EventKind[] = ['param', 'speed', 'transition'];

/** The Show Builder (Engine → Shows): a timeline of cues, each with a cinematic, a look and timed events, and a transport that plays it. The Cue Manager is untouched. */
export function ShowBuilderPanel() {
  const { c, s } = useShow();
  const sh = s.shows; const show = sh.library.find((x) => x.id === sh.activeId) ?? null; const r = sh.runner; const sum = sh.summary;
  const looks = useSyncExternalStore(c.looks.subscribe, c.looks.getSnapshot).configs;
  const customs = useSyncExternalStore(c.customEffects.subscribe, c.customEffects.getSnapshot);
  const [cueId, setCueId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rehearsal, setRehearsal] = useState<{ atSec: number; text: string }[] | null>(null);
  const [message, setMessage] = useState('');
  const [zoom, setZoom] = useState(8); // pixels per second
  const [snap, setSnap] = useState<'off' | 'second' | 'beat'>('second');
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [locked, setLocked] = useState(false); // true while an edge or a marker is being dragged: the block must not start a native drag of its own
  const [live, setLive] = useState<{ cue: string; dur: number } | null>(null); // a duration being dragged
  const [asLook, setAsLook] = useState('');
  const history = useRef<{ past: Show[]; future: Show[]; id: string | null }>({ past: [], future: [], id: null });
  const [, bump] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { c.loadShows(); }, [c]);
  if (history.current.id !== (show?.id ?? null)) history.current = { past: [], future: [], id: show?.id ?? null };
  const cue: Cue | null = show?.cues.find((x) => x.id === cueId) ?? show?.cues[0] ?? null;
  const cueIndex = show && cue ? show.cues.findIndex((x) => x.id === cue.id) : -1;
  const edit = (fn: (x: Show) => Show) => { if (!show) return; const next = fn(show); if (next === show) return; history.current.past = [...history.current.past.slice(-60), show]; history.current.future = []; c.saveShow(next); bump((n) => n + 1); };
  const undo = () => { const h = history.current; const prev = h.past.at(-1); if (!prev || !show) return; h.past = h.past.slice(0, -1); h.future = [show, ...h.future]; c.saveShow(prev); bump((n) => n + 1); };
  const redo = () => { const h = history.current; const nxt = h.future[0]; if (!nxt || !show) return; h.future = h.future.slice(1); h.past = [...h.past, show]; c.saveShow(nxt); bump((n) => n + 1); };
  const total = show ? showDuration(show) : 0; const starts = show ? cueStarts(show) : [];
  const playing = r.state === 'playing'; const paused = r.state === 'paused'; const isLive = r.showId === show?.id && r.state !== 'stopped';
  const bpm = s.program.bpm;
  const snapSec = (x: number): number => (snap === 'beat' && bpm > 0 ? Math.round(x / (60 / bpm)) * (60 / bpm) : snap === 'second' ? Math.round(x) : Math.round(x * 10) / 10);

  const importFile = async (file: File | undefined) => { if (!file) return; const res = c.importShowFile(await file.text()); setMessage(res.ok ? `Imported “${file.name}”.` : `Not imported: ${res.error}`); if (fileRef.current) fileRef.current.value = ''; };
  const addEv = (kind: EventKind) => { if (cue) edit((x) => addEvent(x, cue.id, { kind, time: { atSec: Math.min(Math.max(0, cue.durationSec - 1), 5) }, action: kind === 'blackout' ? 'on' : NEEDS_VALUE.includes(kind) ? 'set' : 'enter', target: kind === 'blackout' ? 'blackout' : kind === 'speed' ? 'rate' : kind === 'transition' ? 'crossfade' : '', ...(NEEDS_VALUE.includes(kind) ? { value: 0.5 } : {}), enabled: true })); };
  const patchEvent = (ev: ShowEvent, patch: Partial<ShowEvent>) => { if (cue) edit((x) => updateCue(x, cue.id, { events: cue.events.map((e) => (e.id === ev.id ? { ...e, ...patch } : e)) })); };
  const overlayConfigs = s.overlayLibrary.configs;
  const targetControl = (ev: ShowEvent, i: number) => {
    const set = (v: string) => patchEvent(ev, { target: v });
    const sel = (label: string, options: readonly { id: string; name: string }[]) => <select aria-label={`Event ${i + 1} ${label}`} value={ev.target} onChange={(e) => set(e.target.value)}><option value="">(choose)</option>{options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>;
    switch (ev.kind) {
      case 'look': return sel('look', looks.map((l) => ({ id: l.id, name: l.name })));
      case 'atmosphere': return sel('atmosphere', c.atmosphereNames().map((n) => ({ id: n, name: n })));
      case 'fx': return <input type="text" list="show-fx-options" aria-label={`Event ${i + 1} FX`} value={ev.target} maxLength={64} onChange={(e) => set(e.target.value)} />;
      case 'overlay': return <input type="text" list="show-overlay-options" aria-label={`Event ${i + 1} overlay configuration`} value={ev.target} maxLength={64} onChange={(e) => set(e.target.value)} />;
      case 'profile': return sel('profile', s.modulation.profiles.map((p) => ({ id: p.id, name: p.name })));
      case 'background': return sel('background', BACKDROPS.map((b) => ({ id: b, name: b })));
      case 'foreground': return sel('foreground', STYLES.map((b) => ({ id: b, name: b })));
      case 'director': return sel('director mode', ['manual', 'assisted', 'hybrid', 'automatic'].map((b) => ({ id: b, name: b })));
      case 'variation': return <input type="text" aria-label={`Event ${i + 1} variation`} value={ev.target} maxLength={64} placeholder="variation id or cinematic/variation" onChange={(e) => set(e.target.value)} />;
      default: return <input type="text" aria-label={`Event ${i + 1} target`} value={ev.target} maxLength={64} onChange={(e) => set(e.target.value)} />;
    }
  };

  return (
    <div data-testid="show-builder">
      <p className="sc-hint" data-testid="show-promise">Build a show as a row of cues. Each cue plays a cinematic (and one of its variations), optionally a saved look or a custom scene, and carries timed events. <strong>Rehearse</strong> lists what would happen without touching the picture. Nothing here plays until you press Start, and the Cue Manager and Sets are separate and unchanged. Blackout and the safety controls always come first: a show can switch blackout on, but it cannot switch off a blackout you set, and it has no control over flash safety or the emergency bypass.</p>

      {sh.recovery && show && sh.recovery.showId === show.id && !isLive && (
        <div className="sc-callout" role="status" data-testid="show-recovery">
          <strong>This show was running when the page closed</strong> (at {clock(sh.recovery.t)}). <button type="button" className="sc-btn sc-btn--small" data-testid="show-recover" onClick={() => c.showTransport('recover')}>Resume from there (paused)</button>{' '}
          <button type="button" className="sc-btn sc-btn--small" data-testid="show-recover-dismiss" onClick={() => c.selectShow(show.id)}>Start over instead</button>
        </div>
      )}

      <datalist id="show-fx-options">{s.savedRacks.map((n) => <option key={n} value={n} />)}</datalist>
      <datalist id="show-overlay-options">{overlayConfigs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</datalist>

      <div className="sc-row" data-testid="show-library">
        <label className="sc-field"><span>Show</span>
          <select aria-label="Show" data-testid="show-select" value={sh.activeId ?? ''} onChange={(e) => { c.selectShow(e.target.value || null); setCueId(null); setRehearsal(null); setConfirmDelete(false); }}>
            <option value="">(none)</option>{sh.library.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>
        <button type="button" className="sc-btn sc-btn--small" data-testid="show-new" onClick={() => { const x = newShow(`Show ${sh.library.length + 1}`); c.saveShow(addCue(x, newCue('Cue 1', 60))); c.selectShow(x.id); setCueId(null); }}>New show</button>
        {show && <>
          <button type="button" className="sc-btn sc-btn--small" data-testid="show-export" onClick={() => { const t = c.exportShowFile(show.id); if (t) download(`signal-control-show-${show.name.replace(/[^\w-]+/g, '-')}.json`, `${t}\n`); }}>Export</button>
          {!confirmDelete ? <button type="button" className="sc-btn sc-btn--small" data-testid="show-delete" onClick={() => setConfirmDelete(true)}>Delete…</button>
            : <><button type="button" className="sc-btn sc-btn--small sc-btn--danger" data-testid="show-delete-confirm" onClick={() => { c.deleteShow(show.id); setConfirmDelete(false); }}>Really delete “{show.name}”</button><button type="button" className="sc-btn sc-btn--small" onClick={() => setConfirmDelete(false)}>Keep it</button></>}
        </>}
        <button type="button" className="sc-btn sc-btn--small" onClick={() => fileRef.current?.click()}>Import…</button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden data-testid="show-import" onChange={(e) => void importFile(e.target.files?.[0])} />
      </div>
      {message && <p className="sc-hint" role="status" data-testid="show-message">{message}</p>}

      {!show && <p className="sc-hint" data-testid="show-empty">No show yet. Press New show to start one.</p>}
      {show && (<>
        <label className="sc-field"><span>Name</span><input type="text" aria-label="Show name" data-testid="show-name" value={show.name} maxLength={80} onChange={(e) => edit((x) => ({ ...x, name: e.target.value }))} /></label>

        <section aria-label="Transport" data-testid="show-transport">
          <div className="sc-row">
            <button type="button" className="sc-btn" data-testid="show-start" disabled={!show.cues.length || playing} onClick={() => (paused ? c.showTransport('resume') : c.showTransport('start'))}>{paused ? 'Resume' : 'Start'}</button>
            <button type="button" className="sc-btn" data-testid="show-pause" disabled={!playing} onClick={() => c.showTransport('pause')}>Pause</button>
            <button type="button" className="sc-btn" data-testid="show-stop" disabled={!isLive} onClick={() => c.showTransport('stop')}>Stop</button>
            <button type="button" className="sc-btn" data-testid="show-restart" disabled={!show.cues.length} onClick={() => c.showTransport('restart')}>Restart</button>
            <button type="button" className="sc-btn" data-testid="show-prev" disabled={!isLive} onClick={() => c.showTransport('previous')}>Previous cue</button>
            <button type="button" className="sc-btn" data-testid="show-next" disabled={!isLive} onClick={() => c.showTransport('next')}>Next cue</button>
            <label className="sc-field"><span>Jump to</span>
              <select aria-label="Jump to cue" data-testid="show-jump" value="" onChange={(e) => { if (e.target.value !== '') c.showTransport({ jump: Number(e.target.value) }); }}>
                <option value="">cue…</option>{show.cues.map((x, i) => <option key={x.id} value={i}>{i + 1}. {x.name}</option>)}
              </select></label>
          </div>
          <fieldset className="sc-ovgroup" aria-label="Show mode"><legend>Mode</legend>
            {MODES.map(([m, label]) => <label key={m} className="sc-field"><span>{label}</span><input type="radio" name="show-mode" aria-label={label} data-testid={`show-mode-${m}`} checked={r.mode === m} onChange={() => c.showTransport({ mode: m })} /></label>)}
          </fieldset>
          <div className="sc-row">
            <label className="sc-field"><span>Loop this cue</span><input type="checkbox" aria-label="Loop cue" data-testid="show-loop-cue" checked={r.loopCue} onChange={(e) => c.showTransport({ loopCue: e.target.checked })} /></label>
            <label className="sc-field"><span>Loop the show</span><input type="checkbox" aria-label="Loop show" data-testid="show-loop-show" checked={r.loopShow} onChange={(e) => c.showTransport({ loopShow: e.target.checked })} /></label>
          </div>
          <dl className="sc-syncfeed" aria-label="Show clock" data-testid="show-clock">
            <div><dt>State</dt><dd data-testid="show-state">{isLive ? r.state : 'stopped'}{sh.deferred ? ` · ${sh.deferred} held back while you work the controls` : ''}</dd></div>
            <div><dt>Cue</dt><dd data-testid="show-cue">{isLive && sum ? `${sum.cueIndex + 1} of ${show.cues.length}: ${sum.cueName}` : '–'}</dd></div>
            <div><dt>Elapsed / remaining</dt><dd data-testid="show-elapsed">{isLive && sum ? `${clock(sum.elapsedSec)} / ${clock(sum.remainingSec)} of ${clock(sum.totalSec)}` : `0:00 / ${clock(total)}`}</dd></div>
            <div><dt>Next</dt><dd data-testid="show-next-event">{isLive && sum && sum.nextEventInSec !== null ? `in ${clock(sum.nextEventInSec)}: ${sum.nextEventLabel}` : '–'}</dd></div>
          </dl>
        </section>

        <section aria-label="Timeline" data-testid="show-timeline">
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" data-testid="show-undo" disabled={!history.current.past.length} onClick={undo}>Undo</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="show-redo" disabled={!history.current.future.length} onClick={redo}>Redo</button>
            <label className="sc-field"><span>Zoom</span><input type="range" aria-label="Timeline zoom" data-testid="show-zoom" min={2} max={40} step={1} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} /></label>
            <label className="sc-field"><span>Snap</span>
              <select aria-label="Timeline snap" data-testid="show-snap" value={snap} onChange={(e) => setSnap(e.target.value as 'off' | 'second' | 'beat')}><option value="off">off (0.1 s)</option><option value="second">to the second</option><option value="beat">to the beat grid ({Math.round(bpm * 10) / 10} BPM)</option></select></label>
          </div>
          <div data-testid="show-scroll" style={{ overflowX: 'auto', position: 'relative', paddingBottom: 8 }}>
            <div style={{ display: 'flex', gap: 2, position: 'relative', width: Math.max(1, total) * zoom + show.cues.length * 2, minHeight: 56 }}>
              {show.cues.map((x, i) => {
                const dur = live?.cue === x.id ? live.dur : x.durationSec; const current = isLive && sum?.cueIndex === i; const upcoming = isLive && sum?.cueIndex === i - 1;
                return (
                  <div key={x.id} data-testid={`show-block-${i}`} data-current={current ? 'true' : undefined} data-upcoming={upcoming ? 'true' : undefined} draggable={!locked} aria-pressed={cue?.id === x.id} role="button" tabIndex={0}
                    aria-label={`Cue ${i + 1}: ${x.name}, ${clock(x.durationSec)} starting at ${clock(starts[i])}${current ? ', playing now' : upcoming ? ', up next' : ''}`}
                    className="sc-btn sc-btn--small" style={{ width: dur * zoom, flex: 'none', position: 'relative', outline: current ? '2px solid currentColor' : upcoming ? '2px dashed currentColor' : cue?.id === x.id ? '1px solid currentColor' : undefined, overflow: 'hidden' }}
                    onClick={() => setCueId(x.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setCueId(x.id); }}
                    onDragStart={(e) => { setDragFrom(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', x.id); }} onDragOver={(e) => { if (dragFrom !== null) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); if (dragFrom !== null && dragFrom !== i) edit((sx) => moveCue(sx, sx.cues[dragFrom].id, i)); setDragFrom(null); }} onDragEnd={() => setDragFrom(null)}>
                    <span style={{ whiteSpace: 'nowrap' }}>{i + 1}. {x.name}</span><br /><small>{clock(dur)}{x.events.length ? ` · ${x.events.length} ev` : ''}</small>
                    {x.events.map((ev) => <span key={ev.id} data-testid="show-marker" title={`${ev.kind} ${ev.action} ${ev.target} at ${ev.time.atSec} s`} style={{ position: 'absolute', bottom: 2, left: `${Math.min(99, (ev.time.atSec / Math.max(1, dur)) * 100)}%`, width: 6, height: 10, zIndex: 2, background: ev.enabled ? 'currentColor' : 'transparent', border: '1px solid currentColor', cursor: 'ew-resize' }}
                      onPointerDown={(pe) => {
                        setLocked(true); pe.stopPropagation(); pe.preventDefault(); (pe.target as HTMLElement).setPointerCapture(pe.pointerId); /* preventDefault above: the block is draggable, and a native drag would swallow this one */ const box = (pe.currentTarget.parentElement as HTMLElement).getBoundingClientRect(); const marker = pe.currentTarget as HTMLElement;
                        const move = (me: PointerEvent) => { const at = Math.max(0, Math.min(dur, snapSec(((me.clientX - box.left) / box.width) * dur))); marker.style.left = `${Math.min(99, (at / Math.max(1, dur)) * 100)}%`; marker.dataset.at = String(at); };
                        const up = (ue: PointerEvent) => { marker.removeEventListener('pointermove', move); marker.removeEventListener('pointerup', up); setLocked(false); move(ue); /* the release position is the final word */ const at = Number(marker.dataset.at); if (Number.isFinite(at)) patchEvent(ev, { time: { ...ev.time, atSec: at } }); };
                        marker.addEventListener('pointermove', move); marker.addEventListener('pointerup', up);
                      }} />)}
                    <span data-testid={`show-resize-${i}`} aria-hidden style={{ position: 'absolute', top: 0, right: 0, width: 8, height: '100%', zIndex: 1, cursor: 'ew-resize', background: 'currentColor', opacity: 0.35 }}
                      onPointerDown={(pe) => {
                        setLocked(true); pe.stopPropagation(); pe.preventDefault(); const handle = pe.currentTarget as HTMLElement; handle.setPointerCapture(pe.pointerId); const x0 = pe.clientX; const d0 = x.durationSec; let last = d0;
                        const move = (me: PointerEvent) => { last = Math.max(1, snapSec(d0 + (me.clientX - x0) / zoom)); setLive({ cue: x.id, dur: last }); };
                        const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); setLocked(false); setLive(null); if (last !== d0) edit((sx) => setCueDuration(sx, x.id, last)); };
                        handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
                      }} />
                  </div>
                );
              })}
              {isLive && total > 0 && <div data-testid="show-playhead" aria-label="Playhead" style={{ position: 'absolute', top: 0, bottom: 0, left: r.t * zoom + Math.floor(sum?.cueIndex ?? 0) * 2, width: 2, background: 'currentColor', pointerEvents: 'none' }} />}
            </div>
          </div>
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" data-testid="cue-add" onClick={() => { const n = newCue(`Cue ${show.cues.length + 1}`, 60); edit((x) => addCue(x, n)); setCueId(n.id); }}>Add cue</button>
            <small>Drag a cue to reorder; drag its right edge to change its length; drag a marker to move an event. The exact numbers are below.</small>
          </div>
        </section>

        {cue && (
          <section aria-label="Cue editor" data-testid="cue-editor">
            <h3>Cue {cueIndex + 1}</h3>
            <div className="sc-row">
              <label className="sc-field"><span>Name</span><input type="text" aria-label="Cue name" data-testid="cue-name" value={cue.name} maxLength={80} onChange={(e) => edit((x) => updateCue(x, cue.id, { name: e.target.value }))} /></label>
              <label className="sc-field"><span>Length (seconds)</span><input type="number" aria-label="Cue length in seconds" data-testid="cue-duration" min={1} max={21600} value={cue.durationSec} onChange={(e) => edit((x) => setCueDuration(x, cue.id, Number(e.target.value) || 1))} /></label>
              <label className="sc-field"><span>Loop this cue</span><input type="checkbox" aria-label="Cue loops" data-testid="cue-loop" checked={cue.loop} onChange={(e) => edit((x) => updateCue(x, cue.id, { loop: e.target.checked }))} /></label>
            </div>
            <div className="sc-row">
              <label className="sc-field"><span>Cinematic</span>
                <select aria-label="Cue cinematic" data-testid="cue-preset" value={cue.presetId ?? ''} onChange={(e) => edit((x) => updateCue(x, cue.id, { presetId: e.target.value || undefined, variationId: undefined }))}>
                  <option value="">(keep what is playing)</option>{s.presets.map((p) => <option key={p.id} value={p.id}>{p.id} {p.shortName ?? p.name}</option>)}
                </select></label>
              <label className="sc-field"><span>Variation</span>
                <select aria-label="Cue variation" data-testid="cue-variation" value={cue.variationId ?? ''} disabled={!cue.presetId} onChange={(e) => edit((x) => updateCue(x, cue.id, { variationId: e.target.value || undefined }))}>
                  <option value="">(its active variation)</option>{(cue.presetId ? c.variationsOf(cue.presetId) : []).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select></label>
            </div>
            <fieldset className="sc-ovgroup" aria-label="Cue arrangement"><legend>What goes on top of the cinematic</legend>
              {(['inherit', 'look', 'custom'] as const).map((m) => <label key={m} className="sc-field"><span>{m === 'inherit' ? 'Leave the cinematic’s own configuration as it is' : m === 'look' ? 'A saved look' : 'A custom scene for this cue'}</span>
                <input type="radio" name="cue-config" aria-label={m} data-testid={`cue-config-${m}`} checked={cue.config.mode === m} onChange={() => edit((x) => updateCue(x, cue.id, { config: m === 'inherit' ? { mode: 'inherit' } : m === 'look' ? { mode: 'look', lookId: looks[0]?.id ?? '' } : { mode: 'custom', scene: { overlays: [], atmospheres: [], effects: [], externalEffects: [] } } }))} /></label>)}
              {cue.config.mode === 'look' && <label className="sc-field"><span>Look</span><select aria-label="Cue look" data-testid="cue-look" value={cue.config.lookId} onChange={(e) => edit((x) => updateCue(x, cue.id, { config: { mode: 'look', lookId: e.target.value } }))}>
                <option value="">(choose)</option>{looks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
              {cue.config.mode === 'custom' && (() => {
                const sc = cue.config.scene; const set = (patch: Partial<CustomScene>) => edit((x) => updateCue(x, cue.id, { config: { mode: 'custom', scene: { ...sc, ...patch } } }));
                const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((y) => y !== id));
                return (<div data-testid="cue-scene">
                  <p className="sc-hint">Everything here belongs to this cue only. It never changes the cinematic’s own settings or a saved look; the previous cue’s overlays are taken away when this cue starts.</p>
                  <div className="sc-row">
                    <label className="sc-field"><span>Background</span><select aria-label="Scene background" data-testid="scene-background" value={sc.background ?? ''} onChange={(e) => set({ background: e.target.value || undefined })}><option value="">(unchanged)</option>{BACKDROPS.map((b) => <option key={b} value={b}>{b}</option>)}</select></label>
                    <label className="sc-field"><span>Foreground</span><select aria-label="Scene foreground" data-testid="scene-foreground" value={sc.foreground ?? ''} onChange={(e) => set({ foreground: e.target.value || undefined })}><option value="">(unchanged)</option>{STYLES.map((b) => <option key={b} value={b}>{b}</option>)}</select></label>
                    <label className="sc-field"><span>Branding</span><select aria-label="Scene branding" data-testid="scene-branding" value={sc.branding ?? ''} onChange={(e) => set({ branding: e.target.value || undefined })}><option value="">(unchanged)</option><option value="on">on</option><option value="off">off</option></select></label>
                  </div>
                  <div className="sc-row">
                    <label className="sc-field"><span>Atmosphere</span><select aria-label="Scene atmosphere" data-testid="cue-atmosphere" value={sc.atmospheres[0] ?? ''} onChange={(e) => set({ atmospheres: e.target.value ? [e.target.value] : [] })}><option value="">(none)</option>{c.atmosphereNames().map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
                    <label className="sc-field"><span>FX chain</span><select aria-label="Scene FX chain" data-testid="cue-fx" value={sc.effects[0] ?? ''} onChange={(e) => set({ effects: e.target.value ? [e.target.value] : [] })}><option value="">(none)</option>{s.savedRacks.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
                    <label className="sc-field"><span>Audio-response profile</span><select aria-label="Scene profile" data-testid="scene-profile" value={sc.profileId ?? ''} onChange={(e) => set({ profileId: e.target.value || undefined })}><option value="">(none)</option>{s.modulation.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                  </div>
                  <div className="sc-row">
                    <label className="sc-field"><span>Playback speed ×{(sc.rate ?? 1).toFixed(2)}</span><input type="range" aria-label="Scene playback speed" data-testid="scene-rate" min={0.25} max={2} step={0.05} value={sc.rate ?? 1} onChange={(e) => set({ rate: Number(e.target.value) })} /></label>
                    <label className="sc-field"><span>Crossfade into this cue ({(sc.crossfadeSec ?? 2).toFixed(1)} s)</span><input type="range" aria-label="Scene crossfade" data-testid="scene-crossfade" min={0} max={20} step={0.5} value={sc.crossfadeSec ?? 2} onChange={(e) => set({ crossfadeSec: Number(e.target.value) })} /></label>
                  </div>
                  <fieldset className="sc-ovgroup" aria-label="Scene overlays"><legend>Overlay configurations ({overlayConfigs.length ? 'saved in Overlays' : 'none saved yet'})</legend>
                    {overlayConfigs.map((o) => <label key={o.id} className="sc-field"><span>{o.name}</span><input type="checkbox" aria-label={`Scene overlay ${o.name}`} checked={sc.overlays.includes(o.id)} onChange={(e) => set({ overlays: toggle(sc.overlays, o.id, e.target.checked) })} /></label>)}
                  </fieldset>
                  <fieldset className="sc-ovgroup" aria-label="Scene external effects"><legend>Imported (GLSL) effects</legend>
                    {customs.length === 0 && <small>No imported effects.</small>}
                    {customs.filter((fx) => fx.status === 'tested').map((fx) => <label key={fx.id} className="sc-field"><span>{fx.name}</span><input type="checkbox" aria-label={`Scene external effect ${fx.name}`} checked={sc.externalEffects.includes(fx.id)} onChange={(e) => set({ externalEffects: toggle(sc.externalEffects, fx.id, e.target.checked) })} /></label>)}
                  </fieldset>
                  <div className="sc-row">
                    <label className="sc-field"><span>Name for a new look</span><input type="text" aria-label="New look name" data-testid="scene-look-name" value={asLook} maxLength={60} onChange={(e) => setAsLook(e.target.value)} /></label>
                    <button type="button" className="sc-btn sc-btn--small" data-testid="scene-save-look" disabled={!asLook.trim()} onClick={() => { void c.saveCueSceneAsLook(show.id, cue.id, asLook.trim()).then((res) => setMessage(res.ok ? `Saved the look “${asLook.trim()}”. (This put the scene on air for a moment to capture it; the cue itself is unchanged.)` : `Not saved: ${res.error}`)); }}>Save this scene as a look (puts it on air to capture it)</button>
                  </div>
                </div>);
              })()}
            </fieldset>
            <label className="sc-field"><span>Notes</span><input type="text" aria-label="Cue notes" data-testid="cue-notes" value={cue.notes} maxLength={400} onChange={(e) => edit((x) => updateCue(x, cue.id, { notes: e.target.value }))} /></label>
            <div className="sc-row">
              <button type="button" className="sc-btn sc-btn--small" data-testid="cue-up" onClick={() => edit((x) => moveCue(x, cue.id, Math.max(0, x.cues.findIndex((y) => y.id === cue.id) - 1)))}>Move earlier</button>
              <button type="button" className="sc-btn sc-btn--small" data-testid="cue-down" onClick={() => edit((x) => moveCue(x, cue.id, Math.min(x.cues.length - 1, x.cues.findIndex((y) => y.id === cue.id) + 1)))}>Move later</button>
              <button type="button" className="sc-btn sc-btn--small" data-testid="cue-duplicate" onClick={() => edit((x) => duplicateCue(x, cue.id))}>Duplicate</button>
              <button type="button" className="sc-btn sc-btn--small" data-testid="cue-remove" onClick={() => { edit((x) => removeCue(x, cue.id)); setCueId(null); }}>Remove cue</button>
            </div>

            <h4>Timed events in this cue</h4>
            <ul className="sc-list" data-testid="event-list">
              {cue.events.map((ev, i) => (
                <li key={ev.id} data-testid={`event-${i}`} className="sc-row">
                  <label className="sc-field"><span>On</span><input type="checkbox" aria-label={`Event ${i + 1} enabled`} checked={ev.enabled} onChange={(e) => patchEvent(ev, { enabled: e.target.checked })} /></label>
                  <span title={KIND_HELP[ev.kind]}>{ev.kind}</span>
                  <select aria-label={`Event ${i + 1} action`} value={ev.action} onChange={(e) => patchEvent(ev, { action: e.target.value as ShowEvent['action'] })}>{ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}</select>
                  {targetControl(ev, i)}
                  {(NEEDS_VALUE.includes(ev.kind) || ev.action === 'set' || ev.action === 'fade') && <label className="sc-field"><span>value %</span><input type="number" aria-label={`Event ${i + 1} value`} min={0} max={100} value={Math.round((ev.value ?? 0) * 100)} onChange={(e) => patchEvent(ev, { value: Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)) })} /></label>}
                  <label className="sc-field"><span>at (s)</span><input type="number" aria-label={`Event ${i + 1} time in seconds`} min={0} max={cue.durationSec} step={0.1} value={ev.time.atSec} onChange={(e) => patchEvent(ev, { time: { ...ev.time, atSec: Number(e.target.value) || 0 } })} /></label>
                  <label className="sc-field"><span>on the</span><select aria-label={`Event ${i + 1} grid`} value={ev.time.grid?.unit ?? ''} onChange={(e) => patchEvent(ev, { time: e.target.value ? { atSec: ev.time.atSec, grid: { unit: e.target.value as 'beat' | 'bar' | 'phrase', count: ev.time.grid?.count ?? 1 } } : { atSec: ev.time.atSec } })}><option value="">clock (immediately)</option><option value="beat">next beat</option><option value="bar">next bar</option><option value="phrase">next phrase (16 beats)</option></select></label>
                  <button type="button" className="sc-btn sc-btn--small" aria-label={`Remove event ${i + 1}`} onClick={() => edit((x) => removeEvent(x, cue.id, ev.id))}>Remove</button>
                </li>
              ))}
            </ul>
            <p className="sc-hint">An event waits for the next beat, bar or phrase line only when the tempo is known; otherwise it happens on the clock and the log says so. A phrase is counted from the tempo anchor, not from the music itself. Hover a kind for what its target is.</p>
            <div className="sc-row">{EVENT_KINDS.map((k) => <button key={k} type="button" className="sc-btn sc-btn--small" data-testid={`event-add-${k}`} title={KIND_HELP[k]} onClick={() => addEv(k)}>+ {k}</button>)}</div>
          </section>
        )}

        <section aria-label="Visual rehearsal" data-testid="show-visual-rehearsal">
          <h3>Visual rehearsal (off air)</h3>
          <p className="sc-hint">Plays this show, or one cue, in its OWN window with its own picture. It starts from a copy of what is on air now, never touches the projector, and has its own flash-safety limits. It previews cinematics, variations, saved looks, overlays, branding, background and foreground, atmospheres, effects and parameters, transitions, playback speed and blackout. It does not preview the audio modulation or the Director.</p>
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-open" onClick={() => c.openRehearsalWindow(REHEARSAL_URL)}>Open the rehearsal window</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-play" disabled={!show.cues.length} onClick={() => c.rehearse('play')}>Rehearse the whole show</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-play-cue" disabled={!cue} onClick={() => { c.rehearsalCue = Math.max(0, cueIndex); c.rehearse('play-cue'); }}>Rehearse this cue (loops)</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-pause" disabled={s.rehearsal.state !== 'playing'} onClick={() => c.rehearse('pause')}>Pause</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-resume" disabled={s.rehearsal.state !== 'paused'} onClick={() => c.rehearse('resume')}>Resume</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-prev" disabled={s.rehearsal.state === 'off'} onClick={() => c.rehearse('previous')}>Previous</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-next" disabled={s.rehearsal.state === 'off'} onClick={() => c.rehearse('next')}>Next</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-stop" disabled={s.rehearsal.state === 'off'} onClick={() => c.rehearse('stop')}>Stop</button>
            <button type="button" className="sc-btn sc-btn--small" data-testid="rehearsal-close" disabled={s.rehearsal.state === 'off'} onClick={() => c.rehearse('close')}>Close rehearsal</button>
            <label className="sc-field"><span>Speed</span>
              <select aria-label="Rehearsal speed" data-testid="rehearsal-speed" value={s.rehearsal.speed} onChange={(e) => c.rehearse({ speed: Number(e.target.value) })}><option value={0.5}>½×</option><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label>
          </div>
          <dl className="sc-syncfeed" aria-label="Rehearsal status" data-testid="rehearsal-status">
            <div><dt>State</dt><dd data-testid="rehearsal-state">{s.rehearsal.state}{s.rehearsal.state !== 'off' ? (s.rehearsal.windowSeen ? ' · window open' : ' · no rehearsal window yet (press Open)') : ''}</dd></div>
            <div><dt>Cue</dt><dd data-testid="rehearsal-cue">{s.rehearsal.summary ? `${s.rehearsal.summary.cueIndex + 1}: ${s.rehearsal.summary.cueName} · ${clock(s.rehearsal.summary.elapsedSec)} of ${clock(s.rehearsal.summary.totalSec)}` : '–'}</dd></div>
          </dl>
          {s.rehearsal.log.length > 0 && <ol className="sc-list" data-testid="rehearsal-log" aria-label="Rehearsal log" reversed>{s.rehearsal.log.slice(0, 12).map((l, i) => <li key={i}>{l}</li>)}</ol>}
        </section>

        <section aria-label="Checks and rehearsal" data-testid="show-checks">
          <h3>Before you go on air</h3>
          {sh.problems.length === 0 ? <p className="sc-hint" data-testid="show-valid">Nothing missing or out of place.</p> : (
            <ul className="sc-list" data-testid="show-problems">{sh.problems.map((p, i) => <li key={i}><strong>{p.severity}</strong>: {p.message}</li>)}</ul>
          )}
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" data-testid="show-rehearse" onClick={() => setRehearsal(c.rehearseShow())}>Rehearse (list only, nothing plays)</button>
            {rehearsal && <button type="button" className="sc-btn sc-btn--small" onClick={() => setRehearsal(null)}>Close rehearsal</button>}
          </div>
          {rehearsal && <ol className="sc-list" data-testid="show-rehearsal" aria-label="Rehearsal">{rehearsal.map((x, i) => <li key={i}>{clock(x.atSec)}: {x.text}</li>)}</ol>}
          <h4>What the show has done</h4>
          <ol className="sc-list" data-testid="show-log" aria-label="Show log" reversed>{sh.log.slice(0, 24).map((l, i) => <li key={i}>{l}</li>)}</ol>
        </section>
      </>)}
    </div>
  );
}
