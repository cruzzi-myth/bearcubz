// The projector output settings (Stage K) as shared state between the workstation and the projector window. Saved on this computer under the
// account's own storage name; the projector window follows changes through the browser's `storage` event, so it needs no new channel. The test
// pattern is NOT remembered: it is switched off whenever a workstation starts, so a pattern can never be left on the wall by accident.
import { scopedName } from '../lib/accountScope';
import { DEFAULT_OUTPUT, PATTERNS, normalizeOutput, type OutputSettings, type Pattern } from '../lib/displayConfig';

const KEY = 'sc5.output';
const PATTERN_KEY = 'sc5.output-pattern';
export type OutputState = { settings: OutputSettings; pattern: Pattern };

const readJson = (name: string): unknown => { try { return JSON.parse(window.localStorage.getItem(scopedName(name)) ?? 'null'); } catch { return null; } };
const writeJson = (name: string, value: unknown): boolean => { try { window.localStorage.setItem(scopedName(name), JSON.stringify(value)); return true; } catch { return false; } };
const readPattern = (): Pattern => { const v = readJson(PATTERN_KEY); return (PATTERNS as readonly unknown[]).includes(v) ? (v as Pattern) : 'off'; };

class OutputStore {
  private state: OutputState = { settings: DEFAULT_OUTPUT, pattern: 'off' };
  private listeners = new Set<() => void>();
  private started = false;
  subscribe = (l: () => void): (() => void) => {
    this.start();
    this.listeners.add(l);
    return () => { this.listeners.delete(l); };
  };
  getSnapshot = (): OutputState => { this.start(); return this.state; };
  /** Called once by a workstation: forget any test pattern left from before. */
  resetPattern(): void { writeJson(PATTERN_KEY, 'off'); this.load(); }
  private start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true; this.load();
    window.addEventListener('storage', (e) => { if (!e.key || /sc5\.output/.test(e.key)) { this.load(); } });
  }
  private load(): void {
    const settings = normalizeOutput(readJson(KEY)); const pattern = readPattern();
    const same = JSON.stringify(settings) === JSON.stringify(this.state.settings) && pattern === this.state.pattern;
    if (same) return;
    this.state = { settings, pattern }; this.listeners.forEach((l) => l());
  }
  set(patch: Partial<OutputSettings>): void { const settings = normalizeOutput({ ...this.state.settings, ...patch }); writeJson(KEY, settings); this.load(); }
  reset(): void { writeJson(KEY, DEFAULT_OUTPUT); this.load(); }
  setPattern(pattern: Pattern): void { writeJson(PATTERN_KEY, pattern); this.load(); }
}
export const outputStore = new OutputStore();
