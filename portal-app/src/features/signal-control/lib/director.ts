// The Intelligent Visual Director (Stage I), pure core. It watches a few slow numbers derived from the audio analysis and says what
// part of a track this PROBABLY is (steady, build, drop, breakdown) with a confidence, and, from the operator's own preferences,
// what it would do about it. Nothing here changes the show: it returns a section estimate, a suggested intensity and at most one
// suggested action at a time; the caller decides whether to show it ("suggest") or perform it ("assist").
//
// It is an ESTIMATE from loudness, bass, kick rate and spectral change. It does not know the music: a long quiet intro can look like
// a breakdown, a track without kicks never shows a drop. Every estimate carries a confidence and the reasons, the operator can
// switch the director off or pause it at any moment, and any manual action pauses it for a while.
import { clamp01 } from './analysis.ts';

export type Section = 'unknown' | 'steady' | 'build' | 'drop' | 'breakdown';
export const SECTIONS: readonly Section[] = ['steady', 'build', 'drop', 'breakdown'];

export type DirectorInput = { nowMs: number; loudness: number; bass: number; kickPerSec: number; flux: number; hasInput: boolean };
type Sample = { t: number; loud: number; bass: number; kicks: number; flux: number };

export type DirectorState = {
  history: Sample[];
  section: Section; since: number; confidence: number; reasons: string[];
  dropUntil: number; lastKickAt: number; kickCarry: number;
  /** Nothing is decided before this time (after a manual action or a switch). */
  pausedUntil: number;
  lastActionAt: number;
  recent: string[];
  /** When the scene (cinematic, variation or whole look) last changed by the Director: a scene is left alone for `minSceneSeconds`. */
  lastSceneAt: number;
  /** What the Director itself last put on air, by kind: its own overlays are replaced, never piled up, and coherence is judged against it. */
  onAir: Partial<Record<ActionKind, string>>;
};
export const newDirector = (): DirectorState => ({ history: [], section: 'unknown', since: 0, confidence: 0, reasons: [], dropUntil: 0, lastKickAt: -1e9, kickCarry: 0, pausedUntil: 0, lastActionAt: -1e9, recent: [], lastSceneAt: -1e9, onAir: {} });

const HISTORY_MS = 40_000;
const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const within = (h: readonly Sample[], now: number, fromMs: number, toMs: number): Sample[] => h.filter((s) => now - s.t <= fromMs && now - s.t >= toMs);
/** Least-squares slope of a series, per second. */
function slope(points: readonly { t: number; v: number }[]): number {
  if (points.length < 4) return 0;
  const t0 = points[0].t; const n = points.length;
  let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
  for (const p of points) { const x = (p.t - t0) / 1000; sx += x; sy += p.v; sxx += x * x; sxy += x * p.v; }
  const d = n * sxx - sx * sx;
  return d === 0 ? 0 : (n * sxy - sx * sy) / d;
}

/** One reading in, the current estimate out. Call a few times a second. */
export function stepDirector(s: DirectorState, input: DirectorInput): { section: Section; confidence: number; reasons: string[]; changed: boolean; sinceMs: number } {
  const now = input.nowMs;
  if (!input.hasInput) {
    const changed = s.section !== 'unknown';
    s.section = 'unknown'; s.since = now; s.confidence = 0; s.reasons = ['no audio input'];
    s.history.length = 0;
    return { section: 'unknown', confidence: 0, reasons: s.reasons, changed, sinceMs: 0 };
  }
  s.history.push({ t: now, loud: input.loudness, bass: input.bass, kicks: input.kickPerSec, flux: input.flux });
  while (s.history.length && now - s.history[0].t > HISTORY_MS) s.history.shift();
  const h = s.history;
  if (h.length < 20 || now - h[0].t < 6000) return { section: s.section, confidence: 0, reasons: ['listening: not enough music heard yet'], changed: false, sinceMs: now - s.since };

  const last2 = within(h, now, 2000, 0); const last8 = within(h, now, 8000, 0); const before = within(h, now, 14000, 4000); const last30 = within(h, now, 30000, 0);
  const loudNow = mean(last2.map((x) => x.loud)); const bassNow = mean(last2.map((x) => x.bass)); const kicksNow = mean(last2.map((x) => x.kicks));
  const loudBefore = mean(before.map((x) => x.loud)); const bassBefore = mean(before.map((x) => x.bass)); const kicksBefore = mean(before.map((x) => x.kicks));
  const loudLong = mean(last30.map((x) => x.loud));
  const loudSlope = slope(last8.map((x) => ({ t: x.t, v: x.loud })));
  const fluxSlope = slope(last8.map((x) => ({ t: x.t, v: x.flux })));

  let section: Section = 'steady'; let confidence = 0.4; const reasons: string[] = [];
  const dropping = now < s.dropUntil;
  const quietLike = kicksNow < 0.25 && bassNow < Math.max(0.2, bassBefore * 0.6);
  // A drop is SUDDEN: compare the last two seconds with the two seconds before them, so a long climb never counts as a jump.
  const fast = within(h, now, 4000, 2000); const loudFast = mean(fast.map((x) => x.loud)); const bassFast = mean(fast.map((x) => x.bass));
  const jumped = loudNow - loudFast > 0.2 || bassNow - bassFast > 0.25;

  if (dropping) {
    section = 'drop'; confidence = Math.max(0.6, s.confidence); reasons.push('the drop is still playing');
  } else if ((s.section === 'build' || s.section === 'breakdown' || loudBefore < loudLong * 0.8) && jumped && kicksNow > 0.8) {
    section = 'drop'; s.dropUntil = now + 8000;
    confidence = clamp01(0.5 + (loudNow - loudFast) + (bassNow - bassFast) * 0.5);
    reasons.push(`loudness rose ${(loudNow - loudFast).toFixed(2)} and bass ${(bassNow - bassFast).toFixed(2)} within two seconds, with the kick at ${kicksNow.toFixed(1)} a second`);
  } else if (quietLike && kicksBefore > 0.8 && loudLong > 0.15) {
    section = 'breakdown'; confidence = clamp01(0.55 + (kicksBefore - kicksNow) * 0.2 + (bassBefore - bassNow));
    reasons.push(`the kick stopped (${kicksBefore.toFixed(1)} → ${kicksNow.toFixed(1)} a second) and the bass fell`);
  } else if (loudSlope > 0.012 && fluxSlope >= -0.005 && loudNow > 0.1 && kicksNow < 3.5) {
    section = 'build'; confidence = clamp01(0.45 + loudSlope * 12 + Math.max(0, fluxSlope) * 8);
    reasons.push(`loudness has been climbing ${(loudSlope * 8).toFixed(2)} over the last 8 seconds`);
  } else if (kicksNow > 0.8) {
    section = 'steady'; confidence = clamp01(0.5 + Math.min(0.4, kicksNow * 0.1));
    reasons.push(`a steady kick at about ${kicksNow.toFixed(1)} a second`);
  } else { section = 'steady'; confidence = 0.3; reasons.push('no clear kick, nothing changing: reading it as steady'); }

  const changed = section !== s.section;
  if (changed) { s.section = section; s.since = now; }
  s.confidence = confidence; s.reasons = reasons;
  return { section: s.section, confidence, reasons, changed, sinceMs: now - s.since };
}

// ---------------------------------------------------------------- what the operator wants, and what it suggests
/** What the Director may choose. `effects` is a saved FX chain; `external` an imported (GLSL) effect; `overlay` a saved overlay configuration; `transition` how fast the next change fades. */
export type ActionKind = 'look' | 'cinematic' | 'variation' | 'background' | 'foreground' | 'overlay' | 'atmosphere' | 'effects' | 'external' | 'transition';
export type Preferences = {
  /** Per section, the things the operator allows (ids of saved looks, cinematics, atmospheres, effect chains). Empty means "do nothing for this". */
  allowed: Record<Exclude<Section, 'unknown'>, Partial<Record<ActionKind, string[]>>>;
  /** The most intense it may take the picture (0..1), and the least. */
  intensityMax: number; intensityMin: number;
  /** It will not make a choice more often than this (seconds), except for a drop. */
  minSecondsBetween: number;
  /** Below this confidence it only watches. */
  minConfidence: number;
  /** Only act on a bar line when a downbeat is known; otherwise on a beat. */
  onBar: boolean;
  /** Kinds of thing the director may NOT change at all (a manual lock): it cannot touch what you hold. */
  locked: ActionKind[];
  /** Things it may never choose, as "kind:id", even when they are ticked for a section. */
  excluded: string[];
  /** How many of its most recent choices it will not repeat while another is allowed (0 to 8). */
  repeatWindow: number;
  /** A scene (cinematic, variation or whole look) is not changed more often than this (seconds), whatever the music does. */
  minSceneSeconds: number;
  /**
   * Visual families: named groups of things that belong to one creative direction, as "kind:id". The Director only puts things together that share a
   * family with what is on air (or that belong to no family at all, which it treats as neutral). Nothing is combined just because it is available.
   */
  families: Record<string, string[]>;
};
/** Scene-level choices: they change what the picture IS, so they obey the scene gap. */
export const SCENE_KINDS: readonly ActionKind[] = ['cinematic', 'variation', 'look'];
export const DEFAULT_PREFERENCES: Preferences = { allowed: { steady: {}, build: {}, drop: {}, breakdown: {} }, intensityMax: 0.9, intensityMin: 0.3, minSecondsBetween: 24, minConfidence: 0.55, onBar: true, locked: [], excluded: [], repeatWindow: 4, minSceneSeconds: 60, families: {} };
export const ACTION_KINDS: readonly ActionKind[] = ['look', 'cinematic', 'variation', 'background', 'foreground', 'overlay', 'atmosphere', 'effects', 'external', 'transition'];
/** What the Director considers first in each part of a track: a drop is a scene or strong layer; a breakdown is atmosphere and a slow fade. */
export function kindOrderFor(section: Section): readonly ActionKind[] {
  switch (section) {
    case 'drop': return ['look', 'cinematic', 'variation', 'effects', 'external', 'overlay', 'foreground', 'transition', 'background', 'atmosphere'];
    case 'build': return ['effects', 'external', 'overlay', 'foreground', 'transition', 'look', 'atmosphere', 'variation', 'cinematic', 'background'];
    case 'breakdown': return ['atmosphere', 'background', 'transition', 'overlay', 'look', 'variation', 'cinematic', 'foreground', 'effects', 'external'];
    default: return ['look', 'variation', 'cinematic', 'overlay', 'atmosphere', 'effects', 'external', 'background', 'foreground', 'transition'];
  }
}

export function normalizePreferences(raw: unknown): Preferences {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Preferences>;
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[^<>\u0000-\u001f]{1,64}$/.test(x)).slice(0, 24) : []);
  const allowed = { steady: {}, build: {}, drop: {}, breakdown: {} } as Preferences['allowed'];
  for (const sec of SECTIONS as readonly Exclude<Section, 'unknown'>[]) {
    const a = (r.allowed?.[sec] ?? {}) as Partial<Record<ActionKind, unknown>>;
    allowed[sec] = Object.fromEntries(ACTION_KINDS.map((k) => [k, ids(a[k])])) as Partial<Record<ActionKind, string[]>>;
  }
  // Families: up to 12 named groups of up to 60 "kind:id" members each.
  const families: Record<string, string[]> = {};
  if (r.families && typeof r.families === 'object') for (const [name, members] of Object.entries(r.families).slice(0, 12)) {
    const clean = String(name).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40); if (!clean) continue;
    const list = (Array.isArray(members) ? members : []).filter((x): x is string => typeof x === 'string' && new RegExp(`^(${ACTION_KINDS.join('|')}):[^<>\\u0000-\\u001f]{1,64}$`).test(x)).slice(0, 60);
    families[clean] = [...new Set(list)];
  }
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const max = num(r.intensityMax, 0.2, 1, DEFAULT_PREFERENCES.intensityMax);
  return { allowed, intensityMax: max, intensityMin: Math.min(max, num(r.intensityMin, 0, 1, DEFAULT_PREFERENCES.intensityMin)), minSecondsBetween: num(r.minSecondsBetween, 4, 600, DEFAULT_PREFERENCES.minSecondsBetween), minConfidence: num(r.minConfidence, 0.3, 0.95, DEFAULT_PREFERENCES.minConfidence), onBar: r.onBar !== false,
    locked: Array.isArray(r.locked) ? ACTION_KINDS.filter((k) => (r.locked as unknown[]).includes(k)) : [],
    excluded: ids(r.excluded).filter((x) => new RegExp(`^(${ACTION_KINDS.join('|')}):`).test(x)),
    repeatWindow: Math.round(num(r.repeatWindow, 0, 8, DEFAULT_PREFERENCES.repeatWindow)),
    minSceneSeconds: num(r.minSceneSeconds, 0, 900, DEFAULT_PREFERENCES.minSceneSeconds), families };
}

/** How intense the picture should be for a section: a drop is at the top, a breakdown low, a build climbing with how long it has run. */
export function suggestedIntensity(section: Section, sinceMs: number, p: Preferences): number {
  const span = p.intensityMax - p.intensityMin;
  const level = section === 'drop' ? 1 : section === 'build' ? 0.45 + Math.min(0.4, sinceMs / 30_000 * 0.4) : section === 'breakdown' ? 0.1 : section === 'steady' ? 0.6 : 0.5;
  return Math.round((p.intensityMin + span * level) * 100) / 100;
}

export type Suggestion = { kind: ActionKind; id: string; section: Section; confidence: number; when: 'bar' | 'beat'; why: string };

/**
 * At most one suggestion, or null: only when the director is not paused, the estimate is confident enough, the section has just
 * changed (or a drop is starting), enough time has passed since the last one, and the operator allowed something for this section.
 * Choices rotate through the allowed list so the same thing is not picked twice in a row.
 */
export function suggest(s: DirectorState, section: Section, confidence: number, changed: boolean, reasons: readonly string[], p: Preferences, nowMs: number, kindOrder: readonly ActionKind[] = kindOrderFor(section), ctx: SuggestContext = {}): Suggestion | null {
  if (section === 'unknown' || nowMs < s.pausedUntil || confidence < p.minConfidence || !changed) return null;
  const gap = section === 'drop' ? p.minSecondsBetween * 250 : p.minSecondsBetween * 1000;
  if (nowMs - s.lastActionAt < gap) return null;
  const options = p.allowed[section];
  const recent = p.repeatWindow > 0 ? s.recent.slice(-p.repeatWindow) : [];
  const sceneBusy = nowMs - s.lastSceneAt < p.minSceneSeconds * 1000;
  for (const kind of kindOrder) {
    if (p.locked.includes(kind)) continue; // a manual lock: this kind of thing is not the director's to change
    if (SCENE_KINDS.includes(kind) && sceneBusy) continue; // the scene has not been up long enough yet
    const list = (options[kind] ?? [])
      .filter((id) => !p.excluded.includes(`${kind}:${id}`))
      .filter((id) => ctx.eligible?.(kind, id) !== false) // the asset must exist and be playable here
      .filter((id) => coherent(p.families, kind, id, ctx.onAir ?? onAirKeys(s))); // and belong with what is on air
    if (!list.length) continue;
    const fresh = list.filter((id) => !recent.includes(`${kind}:${id}`));
    const id = (fresh.length ? fresh : list)[0];
    return { kind, id, section, confidence, when: p.onBar ? 'bar' : 'beat', why: reasons.join('; ') };
  }
  return null;
}
/** What is on air that the families are judged against: the scene's own keys (cinematic, variation, look) and what the Director added. */
export type SuggestContext = { eligible?: (kind: ActionKind, id: string) => boolean; onAir?: readonly string[] };
const onAirKeys = (s: DirectorState): string[] => Object.entries(s.onAir).map(([k, v]) => `${k}:${v}`);
/**
 * Two things belong together when they share a family, or when one of them is in no family (neutral). A scene-level choice (a new cinematic, variation or
 * look) starts a new picture, so it is judged against nothing: it only has to be allowed. Everything else is judged against the scene on air.
 */
export function coherent(families: Preferences['families'], kind: ActionKind, id: string, onAir: readonly string[]): boolean {
  if (SCENE_KINDS.includes(kind)) return true;
  const mine = Object.entries(families).filter(([, m]) => m.includes(`${kind}:${id}`)).map(([n]) => n);
  if (!mine.length) return true; // neutral
  const scene = onAir.filter((k) => SCENE_KINDS.some((sk) => k.startsWith(`${sk}:`)));
  if (!scene.length) return true; // nothing on air to clash with
  const theirs = new Set(Object.entries(families).filter(([, m]) => scene.some((k) => m.includes(k))).map(([n]) => n));
  if (!theirs.size) return true; // the scene on air belongs to no family: no constraint
  return mine.some((n) => theirs.has(n));
}

/** The caller says it acted on a suggestion (or the operator acted by hand). */
export function noteAction(s: DirectorState, sg: Pick<Suggestion, 'kind' | 'id'>, nowMs: number): void {
  s.lastActionAt = nowMs; s.recent.push(`${sg.kind}:${sg.id}`); while (s.recent.length > 8) s.recent.shift();
  if (SCENE_KINDS.includes(sg.kind)) { s.lastSceneAt = nowMs; s.onAir = { [sg.kind]: sg.id }; } // a new scene clears what the Director had layered on the old one
  else s.onAir = { ...s.onAir, [sg.kind]: sg.id };
}
/** A manual action by the operator pauses the director for `seconds`: it never fights a hand on the controls. */
export function pauseDirector(s: DirectorState, nowMs: number, seconds = 60): void { s.pausedUntil = Math.max(s.pausedUntil, nowMs + seconds * 1000); }
