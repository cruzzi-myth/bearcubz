// Saved complete looks and performance banks: save, rename, duplicate, delete, recall, export and import. Stored in the
// universal library's own database (never in an existing one). Nothing here is ever overwritten without the caller saying so.
import {
  EXAMPLE_BANKS, MAX_BANKS, MAX_CONFIGS, assignSlot, capture, moveSlot, newBank, newBankId, newConfigId, normalizeBank, normalizeConfig, parseFile, planRecall, pruneBank, serialize, uniqueName,
  type Bank, type CaptureInput, type RecallPlan, type Scope, type VisualConfig,
} from '../lib/visualConfig';
import { getDoc, putDoc } from '../media/universalStore';

const CONFIGS = 'visual-configs';
const BANKS = 'performance-banks';
const now = () => new Date().toISOString();

export type RecallHow = { when: 'now' | 'beat' | 'bar'; crossfadeSec: number };
export type ConfigsSnapshot = { loaded: boolean; configs: VisualConfig[]; banks: Bank[]; queued: string | null; lastRecall: { id: string; missing: string[]; cinematicMissing: boolean } | null };

export type ConfigsHost = {
  capture(): CaptureInput;
  current(): { fx: CaptureInput['fx']; overlays: CaptureInput['overlays'] };
  findOverlayByFingerprint(fingerprint: string): string | undefined;
  localPresetFor(c: NonNullable<VisualConfig['cinematic']>): string | null;
  /** Applies a plan to the program. `crossfadeSec` > 0 makes the cinematic and the overlays arrive gradually. */
  apply(plan: RecallPlan, how: RecallHow): void;
  cueNext(presetId: string | null): void;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
};

export class VisualConfigs {
  snapshot: ConfigsSnapshot = { loaded: false, configs: [], banks: [], queued: null, lastRecall: null };
  private readonly host: ConfigsHost;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(host: ConfigsHost) { this.host = host; }
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = (): ConfigsSnapshot => this.snapshot;
  private set(patch: Partial<ConfigsSnapshot>): void { this.snapshot = { ...this.snapshot, ...patch }; for (const l of this.listeners) l(); }
  private edit<T>(work: () => Promise<T>): Promise<T> { const run = this.queue.then(work, work); this.queue = run.catch(() => undefined); return run; }

  async load(): Promise<void> {
    const [rawConfigs, rawBanks] = await Promise.all([getDoc<unknown[]>(CONFIGS), getDoc<unknown[]>(BANKS)]);
    const configs = (Array.isArray(rawConfigs) ? rawConfigs : []).flatMap((c) => { const n = normalizeConfig(c); return n ? [n] : []; });
    const banks = (Array.isArray(rawBanks) ? rawBanks : []).flatMap((b) => { const n = normalizeBank(b); return n ? [n] : []; });
    this.set({ loaded: true, configs, banks });
  }

  private async persist(configs: VisualConfig[], banks: Bank[]): Promise<void> {
    // Banks never point at a configuration that is gone.
    const ids = new Set(configs.map((c) => c.id));
    const kept = banks.map((b) => pruneBank(b, (id) => ids.has(id)));
    await Promise.all([putDoc(CONFIGS, configs), putDoc(BANKS, kept)]);
    this.set({ configs, banks: kept });
  }

  // ---------------------------------------------------------------- configurations
  /** Saves what is on air now. A name that is already saved is refused unless `overwrite` is set (after the operator confirmed). */
  save(name: string, scope: Scope, options: { overwrite?: boolean; category?: string } = {}): Promise<{ ok: true; id: string } | { ok: false; error: string; exists?: boolean }> {
    return this.edit(async () => {
      const clean = name.trim().slice(0, 60);
      if (!clean) return { ok: false as const, error: 'Give the look a name.' };
      const same = this.snapshot.configs.find((c) => c.name.toLowerCase() === clean.toLowerCase());
      if (same && !options.overwrite) return { ok: false as const, error: `“${same.name}” is already saved. Nothing was changed.`, exists: true };
      if (!same && this.snapshot.configs.length >= MAX_CONFIGS) return { ok: false as const, error: `Up to ${MAX_CONFIGS} looks can be saved.` };
      const made = capture(this.host.capture(), scope, clean, same?.id ?? newConfigId(), now(), options.category ?? same?.category ?? 'Uncategorized');
      const next = { ...made, favorite: same?.favorite ?? false, createdAt: same?.createdAt ?? made.createdAt };
      await this.persist(same ? this.snapshot.configs.map((c) => (c.id === same.id ? next : c)) : [...this.snapshot.configs, next], this.snapshot.banks);
      return { ok: true as const, id: next.id };
    });
  }
  /** Save As: always a new look with its own id, under a name that does not clash. */
  saveAs(name: string, scope: Scope, category?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    return this.edit(async () => {
      if (this.snapshot.configs.length >= MAX_CONFIGS) return { ok: false as const, error: `Up to ${MAX_CONFIGS} looks can be saved.` };
      const final = uniqueName(name, this.snapshot.configs.map((c) => c.name));
      const made = capture(this.host.capture(), scope, final, newConfigId(), now(), category);
      await this.persist([...this.snapshot.configs, made], this.snapshot.banks);
      return { ok: true as const, id: made.id };
    });
  }
  private change(id: string, fn: (c: VisualConfig) => VisualConfig): Promise<void> {
    return this.edit(async () => { await this.persist(this.snapshot.configs.map((c) => (c.id === id ? { ...fn(c), updatedAt: now() } : c)), this.snapshot.banks); });
  }
  rename(id: string, name: string): Promise<void> { const taken = this.snapshot.configs.filter((c) => c.id !== id).map((c) => c.name); return name.trim() ? this.change(id, (c) => ({ ...c, name: uniqueName(name, taken) })) : Promise.resolve(); }
  setCategory(id: string, category: string): Promise<void> { return this.change(id, (c) => ({ ...c, category: category.trim().slice(0, 40) || 'Uncategorized' })); }
  toggleFavorite(id: string): Promise<void> { return this.change(id, (c) => ({ ...c, favorite: !c.favorite })); }
  duplicate(id: string): Promise<string | null> {
    return this.edit(async () => {
      const source = this.snapshot.configs.find((c) => c.id === id);
      if (!source || this.snapshot.configs.length >= MAX_CONFIGS) return null;
      const copy: VisualConfig = { ...structuredClone(source), id: newConfigId(), name: uniqueName(`${source.name} copy`, this.snapshot.configs.map((c) => c.name)), favorite: false, createdAt: now(), updatedAt: now() };
      await this.persist([...this.snapshot.configs, copy], this.snapshot.banks);
      return copy.id;
    });
  }
  /** Removes a look. Bank slots that held it become empty; nothing else changes. */
  remove(id: string): Promise<void> { return this.edit(async () => { await this.persist(this.snapshot.configs.filter((c) => c.id !== id), this.snapshot.banks); }); }

  // ---------------------------------------------------------------- recall
  plan(id: string): RecallPlan | null {
    const config = this.snapshot.configs.find((c) => c.id === id);
    return config ? planRecall(config, this.host.current(), (fp) => this.host.findOverlayByFingerprint(fp), (c) => this.host.localPresetFor(c)) : null;
  }
  /** Puts a saved look on air (or, with `queue`, prepares its cinematic and holds it for "Take live"). */
  recall(id: string, how: RecallHow): { ok: boolean; missing: string[] } {
    const plan = this.plan(id);
    if (!plan) return { ok: false, missing: [] };
    this.set({ lastRecall: { id, missing: plan.missing, cinematicMissing: plan.cinematicMissing } });
    if (plan.cinematicMissing) this.host.notify('This look’s cinematic is not in this library, so it was left as it is; the rest was applied.', 'warn');
    if (plan.missing.length) this.host.notify(`Missing artwork, left out: ${plan.missing.slice(0, 4).join(', ')}${plan.missing.length > 4 ? ', …' : ''}.`, 'warn');
    this.host.apply(plan, how);
    return { ok: true, missing: plan.missing };
  }
  queue_(id: string | null): void {
    this.set({ queued: id });
    const plan = id ? this.plan(id) : null;
    const cinematic = plan?.steps.find((s) => s.kind === 'cinematic');
    this.host.cueNext(cinematic && cinematic.kind === 'cinematic' ? cinematic.presetId : null);
  }

  // ---------------------------------------------------------------- banks
  createBank(name: string): Promise<string | null> {
    return this.edit(async () => {
      if (this.snapshot.banks.length >= MAX_BANKS) return null;
      const bank = newBank(newBankId(), uniqueName(name, this.snapshot.banks.map((b) => b.name), 40), now());
      await this.persist(this.snapshot.configs, [...this.snapshot.banks, bank]);
      return bank.id;
    });
  }
  private changeBank(id: string, fn: (b: Bank) => Bank): Promise<void> { return this.edit(async () => { await this.persist(this.snapshot.configs, this.snapshot.banks.map((b) => (b.id === id ? { ...fn(b), updatedAt: now() } : b))); }); }
  renameBank(id: string, name: string): Promise<void> { const taken = this.snapshot.banks.filter((b) => b.id !== id).map((b) => b.name); return name.trim() ? this.changeBank(id, (b) => ({ ...b, name: uniqueName(name, taken, 40) })) : Promise.resolve(); }
  toggleBankFavorite(id: string): Promise<void> { return this.changeBank(id, (b) => ({ ...b, favorite: !b.favorite })); }
  assign(id: string, slot: number, configId: string | null): Promise<void> { return this.changeBank(id, (b) => assignSlot(b, slot, configId, now())); }
  labelSlot(id: string, slot: number, label: string): Promise<void> { return this.changeBank(id, (b) => ({ ...b, labels: b.labels.map((l, i) => (i === slot ? label.trim().slice(0, 30) : l)) })); }
  move(id: string, from: number, to: number): Promise<void> { return this.changeBank(id, (b) => moveSlot(b, from, to, now())); }
  duplicateBank(id: string): Promise<string | null> {
    return this.edit(async () => {
      const source = this.snapshot.banks.find((b) => b.id === id);
      if (!source || this.snapshot.banks.length >= MAX_BANKS) return null;
      const copy = { ...structuredClone(source), id: newBankId(), name: uniqueName(`${source.name} copy`, this.snapshot.banks.map((b) => b.name), 40), favorite: false, createdAt: now(), updatedAt: now() };
      await this.persist(this.snapshot.configs, [...this.snapshot.banks, copy]);
      return copy.id;
    });
  }
  removeBank(id: string): Promise<void> { return this.edit(async () => { await this.persist(this.snapshot.configs, this.snapshot.banks.filter((b) => b.id !== id)); }); }
  /** Empty banks named for the example directions. Existing banks, looks and media are not touched; names already in use are skipped. */
  addExampleBanks(): Promise<number> {
    return this.edit(async () => {
      const have = new Set(this.snapshot.banks.map((b) => b.name.toLowerCase()));
      const add = EXAMPLE_BANKS.filter((n) => !have.has(n.toLowerCase())).slice(0, MAX_BANKS - this.snapshot.banks.length).map((n) => newBank(newBankId(), n, now()));
      if (add.length) await this.persist(this.snapshot.configs, [...this.snapshot.banks, ...add]);
      return add.length;
    });
  }
  /** Fires one slot of a bank. */
  fire(bankId: string, slot: number, how: RecallHow): boolean {
    const id = this.snapshot.banks.find((b) => b.id === bankId)?.slots[slot];
    if (!id) return false;
    return this.recall(id, how).ok;
  }

  // ---------------------------------------------------------------- files
  exportAll(configIds?: readonly string[], bankIds?: readonly string[]): string {
    const configs = configIds ? this.snapshot.configs.filter((c) => configIds.includes(c.id)) : this.snapshot.configs;
    const banks = bankIds ? this.snapshot.banks.filter((b) => bankIds.includes(b.id)) : this.snapshot.banks;
    return serialize(configs, banks);
  }
  /** Adds what a file holds. Nothing is replaced: clashing names get a number, clashing ids get new ones (and banks follow). */
  importFile(text: string): Promise<{ ok: true; configs: number; banks: number; skipped: number } | { ok: false; error: string }> {
    return this.edit(async () => {
      const parsed = parseFile(text);
      if (!parsed.ok) return parsed;
      const idMap = new Map<string, string>();
      const configs = [...this.snapshot.configs]; const banks = [...this.snapshot.banks];
      let addedConfigs = 0; let addedBanks = 0;
      for (const c of parsed.configs) {
        if (configs.length >= MAX_CONFIGS) break;
        const id = configs.some((x) => x.id === c.id) ? newConfigId() : c.id;
        idMap.set(c.id, id);
        configs.push({ ...c, id, name: uniqueName(c.name, configs.map((x) => x.name)) }); addedConfigs += 1;
      }
      for (const b of parsed.banks) {
        if (banks.length >= MAX_BANKS) break;
        const id = banks.some((x) => x.id === b.id) ? newBankId() : b.id;
        banks.push({ ...b, id, name: uniqueName(b.name, banks.map((x) => x.name), 40), slots: b.slots.map((s) => (s ? idMap.get(s) ?? s : null)) }); addedBanks += 1;
      }
      await this.persist(configs, banks);
      return { ok: true as const, configs: addedConfigs, banks: addedBanks, skipped: parsed.skipped };
    });
  }
}
