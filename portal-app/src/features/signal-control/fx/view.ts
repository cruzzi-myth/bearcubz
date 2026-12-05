// How the FX Rack is laid out for this operator. Only a view: nothing here is part of a chain, a saved configuration or what
// the projector draws. It is kept per account in this browser so the rack looks the same after a restart.
import { scopedName } from '../lib/accountScope.ts';

export const VIEW_KEY = 'sc5.fx-view';

export type FxView = {
  /** Enabled effects gathered at the top under "Active effects", the rest under "Inactive effects". Off shows one list in processing order. */
  grouped: boolean;
  activeOpen: boolean;
  inactiveOpen: boolean;
  /** 'all' or a collection id. */
  collection: string;
  /** The effect browser (previews) and the collection tab it was last on. */
  browserOpen: boolean;
  browserTab: string;
};

export const DEFAULT_VIEW: FxView = { grouped: true, activeOpen: true, inactiveOpen: true, collection: 'all', browserOpen: false, browserTab: 'core' };

export function parseView(raw: unknown): FxView {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const flag = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    grouped: flag(r.grouped, DEFAULT_VIEW.grouped),
    activeOpen: flag(r.activeOpen, DEFAULT_VIEW.activeOpen),
    inactiveOpen: flag(r.inactiveOpen, DEFAULT_VIEW.inactiveOpen),
    collection: typeof r.collection === 'string' && r.collection.length < 40 ? r.collection : DEFAULT_VIEW.collection,
    browserOpen: flag(r.browserOpen, DEFAULT_VIEW.browserOpen),
    browserTab: typeof r.browserTab === 'string' && r.browserTab.length < 40 ? r.browserTab : DEFAULT_VIEW.browserTab,
  };
}

export function loadView(): FxView {
  try { return parseView(JSON.parse(window.localStorage.getItem(scopedName(VIEW_KEY)) ?? 'null')); } catch { return DEFAULT_VIEW; }
}

export function saveView(view: FxView): void {
  try { window.localStorage.setItem(scopedName(VIEW_KEY), JSON.stringify(view)); } catch { /* the layout is a convenience; the chain does not depend on it */ }
}

/** Whether an effect shows under the search text and collection filter. Matches name, group, hint and collection label. */
export function matches(text: string, haystack: string[], query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [text, ...haystack].some((s) => s.toLowerCase().includes(q));
}
