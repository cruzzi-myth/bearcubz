// Named edge-blending and border configurations: save the ones you like, rename, duplicate, delete, and apply one to any other
// animation. Kept in this browser for the signed-in account (they are small), carried in a portable backup, and restored by
// merging (a name that clashes is numbered, nothing is replaced). The settings on an animation instance itself travel inside
// saved looks, banks and overlay looks; this is only the reusable list.
import { scopedName } from '../lib/accountScope';
import { MAX_SAVED_EDGE_BORDER, newSavedId, normalizeBorder, normalizeEdge, normalizeSavedList, type BorderSettings, type EdgeBorderKind, type EdgeSettings, type SavedEdgeBorder } from '../lib/edgeBorder';

const KEY = 'sc5.edge-border-configs';
const read = (): unknown => { try { return JSON.parse(window.localStorage.getItem(scopedName(KEY)) ?? '[]'); } catch { return []; } };
const write = (list: readonly SavedEdgeBorder[]): boolean => { try { window.localStorage.setItem(scopedName(KEY), JSON.stringify(list)); return true; } catch { return false; } };
const unique = (name: string, kind: EdgeBorderKind, list: readonly SavedEdgeBorder[]): string => {
  const taken = new Set(list.filter((s) => s.kind === kind).map((s) => s.name.toLowerCase()));
  const base = name.trim().slice(0, 56) || 'Untitled';
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) { const c = `${base} ${i}`; if (!taken.has(c.toLowerCase())) return c; }
};

export class EdgeBorderLibrary {
  private list: SavedEdgeBorder[] = normalizeSavedList(read());
  private listeners = new Set<() => void>();
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = (): readonly SavedEdgeBorder[] => this.list;
  private commit(next: SavedEdgeBorder[]): boolean { const ok = write(next); if (ok) { this.list = next; this.listeners.forEach((l) => l()); } return ok; }

  /** Saves the settings under a name (a clash is numbered, never replaced). Returns the saved record or an error. */
  save(kind: EdgeBorderKind, name: string, settings: EdgeSettings | BorderSettings): { ok: true; saved: SavedEdgeBorder } | { ok: false; error: string } {
    if (this.list.length >= MAX_SAVED_EDGE_BORDER) return { ok: false, error: `At most ${MAX_SAVED_EDGE_BORDER} saved configurations: delete one first.` };
    const edge = kind === 'edge' ? normalizeEdge(settings) : undefined; const border = kind === 'border' ? normalizeBorder(settings) : undefined;
    const saved: SavedEdgeBorder = { id: newSavedId(), kind, name: unique(name, kind, this.list), ...(kind === 'edge' ? { edge: edge ?? { ...(settings as EdgeSettings) } } : { border: border ?? { ...(settings as BorderSettings) } }), updatedAt: new Date().toISOString() };
    const clean = normalizeSavedList([...this.list, saved]);
    if (clean.length !== this.list.length + 1) return { ok: false, error: 'That configuration could not be saved.' };
    return this.commit(clean) ? { ok: true, saved: clean[clean.length - 1] } : { ok: false, error: 'This browser would not store it (storage full or blocked).' };
  }
  rename(id: string, name: string): boolean {
    const current = this.list.find((s) => s.id === id); const trimmed = name.trim();
    if (!current || !trimmed) return false;
    const others = this.list.filter((s) => s.id !== id);
    return this.commit(this.list.map((s) => (s.id === id ? { ...s, name: unique(trimmed, s.kind, others), updatedAt: new Date().toISOString() } : s)));
  }
  duplicate(id: string): SavedEdgeBorder | null {
    const current = this.list.find((s) => s.id === id);
    if (!current || this.list.length >= MAX_SAVED_EDGE_BORDER) return null;
    const copy: SavedEdgeBorder = { ...structuredClone(current), id: newSavedId(), name: unique(`${current.name} copy`, current.kind, this.list), updatedAt: new Date().toISOString() };
    return this.commit([...this.list, copy]) ? copy : null;
  }
  remove(id: string): boolean { return this.commit(this.list.filter((s) => s.id !== id)); }
  /** Adds configurations from a backup, numbering any name that is already taken. Returns how many were added. */
  merge(raw: unknown): number {
    let added = 0;
    let next = [...this.list];
    for (const incoming of normalizeSavedList(raw)) {
      if (next.length >= MAX_SAVED_EDGE_BORDER) break;
      next = [...next, { ...incoming, id: next.some((s) => s.id === incoming.id) ? newSavedId() : incoming.id, name: unique(incoming.name, incoming.kind, next) }];
      added += 1;
    }
    if (added) this.commit(next);
    return added;
  }
  /** For a backup. */
  exportAll(): SavedEdgeBorder[] { return structuredClone([...this.list]); }
}
