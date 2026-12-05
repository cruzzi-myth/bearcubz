// The show timeline model (Stage J), pure: a Show is an ordered list of Cues; each Cue has a duration, one of three ways of getting its look
// (inherit the cinematic's own settings, apply a saved look, or a custom scene) and a list of timed Events inside it (an overlay enters, an
// effect changes strength, a blackout, the Director switches on…). Nothing here plays anything: it is the data, the editing operations, the
// "what happens between these two moments" query a transport needs, and the pre-flight check a rehearsal runs. It never touches media.
import { clamp01 } from './analysis.ts';

export const SHOW_FILE_KIND = 'signal-control.show';
export const SHOW_FILE_VERSION = 1;
export const MAX_CUES = 500;
export const MAX_EVENTS_PER_CUE = 200;
export const MAX_SHOW_SECONDS = 6 * 3600;

export const EVENT_KINDS = ['variation', 'overlay', 'atmosphere', 'fx', 'branding', 'look', 'profile', 'transition', 'blackout', 'director', 'background', 'foreground', 'param', 'speed'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
/** How an event is timed: seconds into the cue, or on the musical grid (needs a verified timing source; otherwise it falls back to `atSec`). */
export type EventTime = { atSec: number; grid?: { unit: 'beat' | 'bar' | 'phrase'; count: number } };
export type ShowEvent = {
  id: string; kind: EventKind; time: EventTime;
  /** What it does: 'enter', 'exit', 'fade', 'set' (a value), 'on', 'off'. */
  action: 'enter' | 'exit' | 'fade' | 'set' | 'on' | 'off';
  /** The thing it acts on: an overlay, effect, atmosphere, look or profile id, as text. */
  target: string;
  /** For fade and set: the value 0..1 and how long it takes. */
  value?: number; fadeSec?: number;
  /** An event may be switched off without being deleted. */
  enabled: boolean;
};
export type CueConfig =
  | { mode: 'inherit' }
  | { mode: 'look'; lookId: string }
  | { mode: 'custom'; scene: CustomScene };
/** A custom scene: every layer is optional and independent. Ids are the app's own (preset, variation, overlay, atmosphere, effect, profile). */
export type CustomScene = { cinematicId?: string; variationId?: string; background?: string; foreground?: string; branding?: string; overlays: string[]; atmospheres: string[]; effects: string[]; externalEffects: string[]; profileId?: string; /** Media playback speed 0.25 to 2 and the crossfade into this cue, in seconds. */ rate?: number; crossfadeSec?: number };
/** `presetId` and `variationId` choose the cinematic (and which of its variations) the cue plays; `config` says how its look is arranged on top. */
export type Cue = { id: string; name: string; durationSec: number; presetId?: string; variationId?: string; config: CueConfig; events: ShowEvent[]; loop: boolean; notes: string };
export type Show = { id: string; name: string; loop: boolean; cues: Cue[]; createdAt: string; updatedAt: string };

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const TEXT = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').slice(0, max) : fallback);
const NUM = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
let counter = 0;
export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}${(counter += 1).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 40);

export const emptyScene = (): CustomScene => ({ overlays: [], atmospheres: [], effects: [], externalEffects: [] });
export function newCue(name = 'New cue', durationSec = 60): Cue { return { id: newId('cue'), name, durationSec, config: { mode: 'inherit' }, events: [], loop: false, notes: '' }; }
export function newShow(name = 'New show'): Show { const now = new Date().toISOString(); return { id: newId('show'), name, loop: false, cues: [], createdAt: now, updatedAt: now }; }

/** Names the operator typed (a saved atmosphere or FX chain) may contain spaces; ids may not. */
const names = (v: unknown, max = 40): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => TEXT(x, 64)).filter(Boolean).slice(0, max) : []);
const ids = (v: unknown, max = 40): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ID.test(x)).slice(0, max) : []);
export function normalizeEvent(raw: unknown, cueDuration = MAX_SHOW_SECONDS): ShowEvent | null {
  const e = raw as Partial<ShowEvent> | null;
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !ID.test(e.id) || !(EVENT_KINDS as readonly string[]).includes(e.kind as string) || typeof e.target !== 'string') return null;
  const action = (['enter', 'exit', 'fade', 'set', 'on', 'off'] as const).find((a) => a === e.action);
  if (!action) return null;
  const t = (e.time ?? {}) as Partial<EventTime>;
  const grid = t.grid && ['beat', 'bar', 'phrase'].includes(String(t.grid.unit)) ? { unit: t.grid.unit, count: Math.round(NUM(t.grid.count, 0, 4096, 0)) } : undefined;
  return { id: e.id, kind: e.kind as EventKind, time: { atSec: NUM(t.atSec, 0, cueDuration, 0), ...(grid ? { grid } : {}) }, action, target: TEXT(e.target, 64), ...(e.value !== undefined ? { value: clamp01(NUM(e.value, 0, 1, 0)) } : {}), ...(e.fadeSec !== undefined ? { fadeSec: NUM(e.fadeSec, 0, 600, 0) } : {}), enabled: e.enabled !== false };
}
export function normalizeConfig(raw: unknown): CueConfig {
  const c = raw as { mode?: unknown; lookId?: unknown; scene?: Record<string, unknown> } | null;
  if (c?.mode === 'look' && typeof c.lookId === 'string' && ID.test(c.lookId)) return { mode: 'look', lookId: c.lookId };
  if (c?.mode === 'custom' && c.scene && typeof c.scene === 'object') {
    const s = c.scene; const one = (v: unknown) => (typeof v === 'string' && ID.test(v) ? v : undefined);
    return { mode: 'custom', scene: { ...(one(s.cinematicId) ? { cinematicId: one(s.cinematicId) } : {}), ...(one(s.variationId) ? { variationId: one(s.variationId) } : {}), ...(one(s.background) ? { background: one(s.background) } : {}), ...(one(s.foreground) ? { foreground: one(s.foreground) } : {}), ...(one(s.branding) ? { branding: one(s.branding) } : {}), overlays: ids(s.overlays), atmospheres: names(s.atmospheres), effects: names(s.effects), externalEffects: ids(s.externalEffects), ...(one(s.profileId) ? { profileId: one(s.profileId) } : {}),
      ...(typeof s.rate === 'number' && Number.isFinite(s.rate) ? { rate: NUM(s.rate, 0.25, 2, 1) } : {}), ...(typeof s.crossfadeSec === 'number' && Number.isFinite(s.crossfadeSec) ? { crossfadeSec: NUM(s.crossfadeSec, 0, 20, 2) } : {}) } };
  }
  return { mode: 'inherit' };
}
export function normalizeCue(raw: unknown): Cue | null {
  const c = raw as Partial<Cue> | null;
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !ID.test(c.id)) return null;
  const durationSec = NUM(c.durationSec, 1, MAX_SHOW_SECONDS, 60);
  const seen = new Set<string>();
  const events = (Array.isArray(c.events) ? c.events : []).slice(0, MAX_EVENTS_PER_CUE).map((e) => normalizeEvent(e, durationSec)).filter((e): e is ShowEvent => e !== null && !seen.has(e.id) && (seen.add(e.id), true));
  const one = (v: unknown) => (typeof v === 'string' && ID.test(v) ? v : undefined);
  return { id: c.id, name: TEXT(c.name, 80, 'Cue') || 'Cue', durationSec, ...(one(c.presetId) ? { presetId: one(c.presetId) } : {}), ...(one(c.variationId) ? { variationId: one(c.variationId) } : {}), config: normalizeConfig(c.config), events, loop: c.loop === true, notes: TEXT(c.notes, 400) };
}
/** After a restore the cinematics and variations have NEW ids; a show that named the old ones is pointed at the restored ones (an id that was not restored is left as it was, and pre-flight names it). */
export type RestoredIds = { presets: ReadonlyMap<string, string>; variations: ReadonlyMap<string, string> };
export function remapShow(show: Show, restored: RestoredIds): Show {
  const preset = (id: string | undefined) => (id ? restored.presets.get(id) ?? id : id);
  const variation = (id: string | undefined) => (id ? restored.variations.get(id) ?? id : id);
  const set = <T extends object>(o: T, key: string, value: string | undefined): T => (value === undefined ? o : { ...o, [key]: value });
  return {
    ...show,
    cues: show.cues.map((cue) => {
      let next: Cue = set(set(cue, 'presetId', preset(cue.presetId)), 'variationId', variation(cue.variationId));
      if (next.config.mode === 'custom') next = { ...next, config: { ...next.config, scene: set(set(next.config.scene, 'cinematicId', preset(next.config.scene.cinematicId)), 'variationId', variation(next.config.scene.variationId)) } };
      return { ...next, events: next.events.map((e) => { if (e.kind !== 'variation') return e; const [a, b] = e.target.includes('/') ? e.target.split('/') : [undefined, e.target]; return { ...e, target: a !== undefined ? `${preset(a)}/${variation(b)}` : `${variation(b)}` }; }) };
    }),
  };
}
export function normalizeShow(raw: unknown): Show | null {
  const s = raw as Partial<Show> | null;
  if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !ID.test(s.id)) return null;
  const seen = new Set<string>();
  const cues = (Array.isArray(s.cues) ? s.cues : []).slice(0, MAX_CUES).map(normalizeCue).filter((c): c is Cue => c !== null && !seen.has(c.id) && (seen.add(c.id), true));
  const now = new Date().toISOString();
  return { id: s.id, name: TEXT(s.name, 80, 'Show') || 'Show', loop: s.loop === true, cues, createdAt: TEXT(s.createdAt, 40, now), updatedAt: TEXT(s.updatedAt, 40, now) };
}

// ---------------------------------------------------------------- timing
export const showDuration = (show: Show): number => show.cues.reduce((s, c) => s + c.durationSec, 0);
/** Where each cue starts, in seconds from the start of the show. */
export const cueStarts = (show: Show): number[] => { let t = 0; return show.cues.map((c) => { const at = t; t += c.durationSec; return at; }); };
/** Which cue is playing at `tSec`, and how far into it (the last cue holds at its end). Null for an empty show. */
export function locate(show: Show, tSec: number): { index: number; cue: Cue; intoSec: number; remainingSec: number } | null {
  if (!show.cues.length) return null;
  const starts = cueStarts(show); const total = showDuration(show);
  const t = Math.min(Math.max(0, tSec), total);
  let index = show.cues.length - 1;
  for (let i = 0; i < show.cues.length; i += 1) if (t < starts[i] + show.cues[i].durationSec) { index = i; break; }
  const into = Math.min(show.cues[index].durationSec, t - starts[index]);
  return { index, cue: show.cues[index], intoSec: into, remainingSec: show.cues[index].durationSec - into };
}
export type TimedEvent = { cueIndex: number; cueId: string; event: ShowEvent; atShowSec: number };
/**
 * Every enabled event whose moment lies in [fromSec, toSec) on the show clock: what a transport must fire between two ticks, in order.
 * A moment is never fired twice by consecutive calls that share a boundary, and a jump (scrub) fires nothing: the caller asks for the
 * STATE at the new place with `stateAt`, not for the events it skipped.
 */
export function eventsBetween(show: Show, fromSec: number, toSec: number): TimedEvent[] {
  if (toSec <= fromSec) return [];
  const starts = cueStarts(show); const out: TimedEvent[] = [];
  show.cues.forEach((cue, cueIndex) => {
    if (starts[cueIndex] >= toSec || starts[cueIndex] + cue.durationSec < fromSec) return;
    for (const event of cue.events) { if (!event.enabled) continue; const at = starts[cueIndex] + event.time.atSec; if (at >= fromSec && at < toSec) out.push({ cueIndex, cueId: cue.id, event, atShowSec: at }); }
  });
  return out.sort((a, b) => a.atShowSec - b.atShowSec);
}
/** Which targets are "on" at a moment, from the events up to it (enter/on turn one on, exit/off turn it off): what a scrub or a jump must put on screen. */
export function stateAt(show: Show, tSec: number): { cueIndex: number; active: Record<string, number> } | null {
  const here = locate(show, tSec); if (!here) return null;
  const active: Record<string, number> = {};
  const starts = cueStarts(show);
  for (const { event } of eventsBetween(show, starts[here.index], tSec + 1e-6)) {
    const key = `${event.kind}:${event.target}`;
    if (event.action === 'enter' || event.action === 'on') active[key] = event.value ?? 1;
    else if (event.action === 'exit' || event.action === 'off') delete active[key];
    else if (event.action === 'set' || event.action === 'fade') active[key] = event.value ?? 0;
  }
  return { cueIndex: here.index, active };
}

// ---------------------------------------------------------------- editing (each returns a new Show)
const touch = (s: Show): Show => ({ ...s, updatedAt: new Date().toISOString() });
export const addCue = (s: Show, cue: Cue, at = s.cues.length): Show => (s.cues.length >= MAX_CUES ? s : touch({ ...s, cues: [...s.cues.slice(0, at), cue, ...s.cues.slice(at)] }));
export const removeCue = (s: Show, id: string): Show => touch({ ...s, cues: s.cues.filter((c) => c.id !== id) });
export function moveCue(s: Show, id: string, to: number): Show {
  const from = s.cues.findIndex((c) => c.id === id); if (from < 0) return s;
  const cues = [...s.cues]; const [c] = cues.splice(from, 1); cues.splice(Math.min(Math.max(0, to), cues.length), 0, c);
  return touch({ ...s, cues });
}
export function duplicateCue(s: Show, id: string): Show {
  const i = s.cues.findIndex((c) => c.id === id); if (i < 0 || s.cues.length >= MAX_CUES) return s;
  const src = s.cues[i]; const copy: Cue = { ...structuredClone(src), id: newId('cue'), name: `${src.name} copy`, events: src.events.map((e) => ({ ...structuredClone(e), id: newId('evt') })) };
  return addCue(s, copy, i + 1);
}
export const setCueDuration = (s: Show, id: string, durationSec: number): Show => touch({ ...s, cues: s.cues.map((c) => (c.id === id ? normalizeCue({ ...c, durationSec }) ?? c : c)) }); // events past the new end are clamped to it
export const updateCue = (s: Show, id: string, patch: Partial<Omit<Cue, 'id'>>): Show => touch({ ...s, cues: s.cues.map((c) => (c.id === id ? (normalizeCue({ ...c, ...patch }) ?? c) : c)) });
export function addEvent(s: Show, cueId: string, event: Omit<ShowEvent, 'id'>): Show {
  return touch({ ...s, cues: s.cues.map((c) => (c.id === cueId && c.events.length < MAX_EVENTS_PER_CUE ? (normalizeCue({ ...c, events: [...c.events, { ...event, id: newId('evt') }] }) ?? c) : c)) });
}
export const removeEvent = (s: Show, cueId: string, eventId: string): Show => touch({ ...s, cues: s.cues.map((c) => (c.id === cueId ? { ...c, events: c.events.filter((e) => e.id !== eventId) } : c)) });

// ---------------------------------------------------------------- files
export function serializeShow(s: Show): string { return JSON.stringify({ kind: SHOW_FILE_KIND, version: SHOW_FILE_VERSION, show: s }, null, 1); }
export function parseShowFile(text: string): { ok: true; show: Show } | { ok: false; error: string } {
  if (text.length > 4_000_000) return { ok: false, error: 'That file is too large to be a show.' };
  let data: unknown; try { data = JSON.parse(text); } catch { return { ok: false, error: 'That is not a show file.' }; }
  const d = data as { kind?: unknown; version?: unknown; show?: unknown };
  if (d?.kind !== SHOW_FILE_KIND || typeof d.version !== 'number') return { ok: false, error: 'That is not a Signal Control show.' };
  if (d.version > SHOW_FILE_VERSION) return { ok: false, error: 'This show was saved by a newer version.' };
  const show = normalizeShow(d.show);
  return show ? { ok: true, show } : { ok: false, error: 'That show could not be read.' };
}

// ---------------------------------------------------------------- pre-flight (rehearsal)
export type Inventory = { cinematics: ReadonlySet<string>; variations: ReadonlySet<string>; looks: ReadonlySet<string>; overlays: ReadonlySet<string>; atmospheres: ReadonlySet<string>; effects: ReadonlySet<string>; profiles: ReadonlySet<string>; timingVerified: boolean };
export type Problem = { severity: 'error' | 'warning'; cueId: string | null; message: string };
/** What would go wrong if this show ran now: things that are not there, events past their cue, events that need a timing source nobody verified. */
export function preflight(show: Show, have: Inventory, limits = { maxLayers: 12, maxExternalEffects: 6 }): Problem[] {
  const out: Problem[] = [];
  if (!show.cues.length) out.push({ severity: 'error', cueId: null, message: 'The show has no cues.' });
  if (showDuration(show) > MAX_SHOW_SECONDS) out.push({ severity: 'error', cueId: null, message: 'The show is longer than six hours.' });
  for (const cue of show.cues) {
    const need = (kind: string, id: string | undefined, set: ReadonlySet<string>) => { if (id && !set.has(id)) out.push({ severity: 'error', cueId: cue.id, message: `${cue.name}: the ${kind} “${id}” is not available on this computer.` }); };
    need('cinematic', cue.presetId, have.cinematics); need('variation', cue.variationId, have.variations);
    if (cue.config.mode === 'look') need('saved look', cue.config.lookId, have.looks);
    if (cue.config.mode === 'custom') {
      const s = cue.config.scene;
      need('cinematic', s.cinematicId, have.cinematics); need('variation', s.variationId, have.variations); need('background', s.background, have.overlays); need('foreground', s.foreground, have.overlays); need('branding element', s.branding, have.overlays); need('performance profile', s.profileId, have.profiles);
      for (const o of s.overlays) need('overlay', o, have.overlays);
      for (const a of s.atmospheres) need('atmosphere', a, have.atmospheres);
      for (const e of [...s.effects, ...s.externalEffects]) need('effect', e, have.effects);
      if (s.overlays.length + s.atmospheres.length + (s.background ? 1 : 0) + (s.foreground ? 1 : 0) + (s.branding ? 1 : 0) > limits.maxLayers) out.push({ severity: 'warning', cueId: cue.id, message: `${cue.name}: many layers at once; the performance budget may pause some.` });
      if (s.externalEffects.length > limits.maxExternalEffects) out.push({ severity: 'warning', cueId: cue.id, message: `${cue.name}: more than ${limits.maxExternalEffects} imported effects at once.` });
    }
    for (const e of cue.events) {
      if (e.time.atSec > cue.durationSec) out.push({ severity: 'error', cueId: cue.id, message: `${cue.name}: an event is set after the cue ends.` });
      if (e.time.grid && !have.timingVerified) out.push({ severity: 'warning', cueId: cue.id, message: `${cue.name}: an event is timed to the music, but no verified timing source is connected; it will happen at ${e.time.atSec} s instead.` });
      if (e.kind === 'look') need('saved look', e.target, have.looks);
      if (e.kind === 'overlay' && e.action !== 'exit' && e.action !== 'off' && e.target !== 'all') need('saved overlay configuration', e.target, have.overlays);
      if (e.kind === 'atmosphere') need('atmosphere', e.target, have.atmospheres);
      if (e.kind === 'profile') need('performance profile', e.target, have.profiles);
    }
    if (cue.durationSec < 2) out.push({ severity: 'warning', cueId: cue.id, message: `${cue.name}: shorter than two seconds.` });
  }
  return out;
}
