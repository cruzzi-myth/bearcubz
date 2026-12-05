// The MIDI mapping core (MIDI foundation): what a controller message means for Signal Control. Pure: it is handed raw MIDI bytes and a
// mapping table and answers with actions; it opens no port. A Web MIDI service would feed it (Chrome asks the operator's permission
// for MIDI access; nothing here asks or opens anything).
//
// Principles, from the owner's instructions:
//  - djay Pro keeps its own controllers. Signal Control only ever LISTENS on the input ports the operator chooses (never sends,
//    never claims a port exclusively), and a mapping is bound to one named port, so a message from a port that was not chosen is ignored.
//  - MIDI Learn: arm one target, move one control, the next message from a chosen port is bound to it. Nothing is bound by guessing.
//  - Critical controls (blackout, emergency bypass, flash safety) need a deliberate gesture: a press held for a moment, or two presses
//    within a few seconds. A brushed fader or a stuck button cannot trigger them.
export type MidiKind = 'cc' | 'note' | 'pitch';
export type ControlMode = 'absolute' | 'relative-twos' | 'relative-offset' | 'relative-sign' | 'toggle' | 'momentary' | 'trigger';
export const CONTROL_MODES: readonly ControlMode[] = ['absolute', 'relative-twos', 'relative-offset', 'relative-sign', 'toggle', 'momentary', 'trigger'];
export const CONTROL_MODE_LABELS: Record<ControlMode, string> = {
  absolute: 'Fader or knob (absolute)', 'relative-twos': 'Endless encoder (two’s complement)', 'relative-offset': 'Endless encoder (offset 64)', 'relative-sign': 'Endless encoder (sign bit)',
  toggle: 'Button, toggles', momentary: 'Button, held', trigger: 'Button, fires once',
};

/** What a binding drives. A target is named in the same text form as modulation targets ("overlay:<id>:opacity", "action:blackout"). */
export type Binding = {
  id: string;
  label: string;
  /** The input port it belongs to, by the name the system gives it. Messages from other ports are ignored. */
  port: string;
  channel: number; // 0..15
  kind: MidiKind;
  number: number; // controller or note number; 0 for pitch
  mode: ControlMode;
  target: string;
  /** For continuous targets: the range the control maps onto (fractions of the target's own range). */
  min: number; max: number;
  /** Encoders: how much one tick moves (fraction of the range). */
  step: number;
  invert: boolean;
  /** Ignore the control until it crosses the current value (stops a jump when a fader is out of step with the screen). */
  pickup: boolean;
  enabled: boolean;
};
export const MAX_BINDINGS = 256;
const BIND_ID = /^mb-[a-z0-9-]{4,40}$/;
const TARGET = /^(action|fx|overlay|look|bank|sync|atmos)(:[A-Za-z0-9._~-]{1,48}){1,2}$/;
const int = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
const frac = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);

export function normalizeBinding(raw: unknown): Binding | null {
  const b = raw as Partial<Binding> | null;
  if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !BIND_ID.test(b.id) || typeof b.target !== 'string' || !TARGET.test(b.target) || typeof b.port !== 'string' || !b.port.trim()) return null;
  const kind: MidiKind = b.kind === 'note' || b.kind === 'pitch' ? b.kind : 'cc';
  const min = frac(b.min, 0); const max = frac(b.max, 1);
  return {
    id: b.id, label: typeof b.label === 'string' ? b.label.slice(0, 60) : b.target, port: b.port.slice(0, 120), channel: int(b.channel, 0, 15, 0), kind, number: kind === 'pitch' ? 0 : int(b.number, 0, 127, 0),
    mode: (CONTROL_MODES as readonly string[]).includes(b.mode as string) ? (b.mode as ControlMode) : 'absolute', target: b.target, min: Math.min(min, max), max: Math.max(min, max),
    step: typeof b.step === 'number' && b.step > 0 && b.step <= 0.5 ? b.step : 0.01, invert: b.invert === true, pickup: b.pickup !== false, enabled: b.enabled !== false,
  };
}
export function normalizeBindings(raw: unknown): Binding[] {
  const out: Binding[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) { const b = normalizeBinding(entry); if (b && out.length < MAX_BINDINGS && !out.some((o) => o.id === b.id)) out.push(b); }
  return out;
}
export const newBindingId = (): string => `mb-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

// ---------------------------------------------------------------- reading raw messages
export type MidiEvent = { port: string; channel: number; kind: MidiKind; number: number; value: number; /** For notes: true on note-on with velocity, false on note-off. */ on: boolean };
/** Parses one channel message. Returns null for anything else (system real-time such as clock is handled by lib/syncSources.ts). */
export function parseMidi(port: string, data: readonly number[]): MidiEvent | null {
  if (data.length < 2) return null;
  const status = data[0]; const type = status & 0xf0; const channel = status & 0x0f;
  if (status >= 0xf0) return null;
  if (type === 0xb0 && data.length >= 3) return { port, channel, kind: 'cc', number: data[1] & 0x7f, value: data[2] & 0x7f, on: (data[2] & 0x7f) > 0 };
  if (type === 0x90 && data.length >= 3) return { port, channel, kind: 'note', number: data[1] & 0x7f, value: data[2] & 0x7f, on: (data[2] & 0x7f) > 0 };
  if (type === 0x80 && data.length >= 3) return { port, channel, kind: 'note', number: data[1] & 0x7f, value: 0, on: false };
  if (type === 0xe0 && data.length >= 3) return { port, channel, kind: 'pitch', number: 0, value: ((data[2] & 0x7f) << 7) | (data[1] & 0x7f), on: true };
  return null;
}
const maxOf = (kind: MidiKind): number => (kind === 'pitch' ? 16383 : 127);

// ---------------------------------------------------------------- Learn
export type LearnState = { armed: { target: string; label: string; mode: ControlMode; allowedPorts: readonly string[] } | null };
export const idleLearn = (): LearnState => ({ armed: null });
export const armLearn = (target: string, label: string, mode: ControlMode, allowedPorts: readonly string[]): LearnState => ({ armed: TARGET.test(target) ? { target, label, mode, allowedPorts } : null });
/**
 * The next message from an allowed port binds. Note-offs and the release of a note are ignored (the press binds). A message from a
 * port the operator did not choose never binds: it cannot even take the learn.
 */
export function learn(state: LearnState, event: MidiEvent): { state: LearnState; binding: Binding | null } {
  const a = state.armed;
  if (!a || !a.allowedPorts.includes(event.port)) return { state, binding: null };
  if (event.kind === 'note' && !event.on) return { state, binding: null };
  const mode: ControlMode = event.kind === 'cc' || event.kind === 'pitch' ? (a.mode === 'toggle' || a.mode === 'momentary' || a.mode === 'trigger' ? a.mode : a.mode) : (a.mode === 'absolute' ? 'trigger' : a.mode);
  const binding = normalizeBinding({ id: newBindingId(), label: a.label, port: event.port, channel: event.channel, kind: event.kind, number: event.number, mode, target: a.target, min: 0, max: 1, step: 0.01 });
  return { state: idleLearn(), binding };
}

// ---------------------------------------------------------------- interpreting
export const CRITICAL_ACTIONS: ReadonlySet<string> = new Set(['action:blackout', 'action:bypass', 'action:flash-safety', 'action:panic']);
export const HOLD_MS = 700;
export const DOUBLE_PRESS_MS = 2500;
export type Gesture = { pressedAtMs: number | null; lastPressAtMs: number | null };
export const newGesture = (): Gesture => ({ pressedAtMs: null, lastPressAtMs: null });

export type Action =
  | { type: 'set'; target: string; value: number }
  | { type: 'nudge'; target: string; delta: number }
  | { type: 'toggle'; target: string }
  | { type: 'hold'; target: string; down: boolean }
  | { type: 'fire'; target: string }
  | { type: 'guarded'; target: string; need: 'hold' | 'second press' };

export type MapMemory = { gestures: Map<string, Gesture>; last: Map<string, number>; pickedUp: Map<string, boolean> };
export const newMapMemory = (): MapMemory => ({ gestures: new Map(), last: new Map(), pickedUp: new Map() });

/**
 * What one message does under the bindings. `current` is where the target is on screen now (0..1) for pickup. A critical action is
 * returned as 'guarded' until the gesture is complete, so the caller can show "hold to confirm" rather than act.
 */
export function interpret(bindings: readonly Binding[], event: MidiEvent, memory: MapMemory, nowMs: number, current: (target: string) => number | null = () => null): Action[] {
  const out: Action[] = [];
  for (const b of bindings) {
    if (!b.enabled || b.port !== event.port || b.channel !== event.channel && b.kind !== 'pitch' && event.kind !== 'pitch' || b.kind !== event.kind || (b.kind !== 'pitch' && b.number !== event.number)) continue;
    const range = maxOf(b.kind);
    switch (b.mode) {
      case 'absolute': {
        let v = event.value / range; if (b.invert) v = 1 - v;
        const value = b.min + v * (b.max - b.min);
        const cur = current(b.target);
        if (b.pickup && cur !== null && !memory.pickedUp.get(b.id)) {
          const last = memory.last.get(b.id);
          memory.last.set(b.id, value);
          // Picked up when the control crosses the screen's value, or lands within 2% of it.
          if (Math.abs(value - cur) <= 0.02 || (last !== undefined && (last - cur) * (value - cur) <= 0)) memory.pickedUp.set(b.id, true); else break;
        }
        out.push({ type: 'set', target: b.target, value });
        break;
      }
      case 'relative-twos': case 'relative-offset': case 'relative-sign': {
        const v = event.value;
        const ticks = b.mode === 'relative-twos' ? (v < 64 ? v : v - 128) : b.mode === 'relative-offset' ? v - 64 : (v & 0x40 ? -(v & 0x3f) : v & 0x3f);
        if (ticks !== 0) out.push({ type: 'nudge', target: b.target, delta: ticks * b.step * (b.invert ? -1 : 1) * (b.max - b.min || 1) });
        break;
      }
      case 'toggle': case 'trigger': case 'momentary': {
        const down = event.kind === 'note' ? event.on : event.value > 63;
        const critical = CRITICAL_ACTIONS.has(b.target);
        const g = memory.gestures.get(b.id) ?? newGesture();
        if (critical && b.mode !== 'momentary') {
          if (down) {
            // Two presses close together, or one held: the first press only arms it.
            if (g.lastPressAtMs !== null && nowMs - g.lastPressAtMs <= DOUBLE_PRESS_MS) { memory.gestures.set(b.id, { pressedAtMs: nowMs, lastPressAtMs: null }); out.push(b.mode === 'toggle' ? { type: 'toggle', target: b.target } : { type: 'fire', target: b.target }); }
            else { memory.gestures.set(b.id, { pressedAtMs: nowMs, lastPressAtMs: nowMs }); out.push({ type: 'guarded', target: b.target, need: 'second press' }); }
          } else if (g.pressedAtMs !== null && nowMs - g.pressedAtMs >= HOLD_MS) {
            memory.gestures.set(b.id, { pressedAtMs: null, lastPressAtMs: null });
            out.push(b.mode === 'toggle' ? { type: 'toggle', target: b.target } : { type: 'fire', target: b.target });
          } else if (g.pressedAtMs !== null) { memory.gestures.set(b.id, { pressedAtMs: null, lastPressAtMs: g.lastPressAtMs }); out.push({ type: 'guarded', target: b.target, need: 'hold' }); }
          break;
        }
        if (b.mode === 'momentary') out.push({ type: 'hold', target: b.target, down });
        else if (down) out.push(b.mode === 'toggle' ? { type: 'toggle', target: b.target } : { type: 'fire', target: b.target });
        break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- controller profiles
export type ControllerProfile = { id: string; name: string; description: string; bindings: Omit<Binding, 'id' | 'port'>[] };
export const PROFILE_FILE = 'signal-control-midi-profile';
export function exportProfile(name: string, bindings: readonly Binding[], port: string): string {
  const mine = bindings.filter((b) => b.port === port).map(({ id: _i, port: _p, ...rest }) => rest);
  return JSON.stringify({ kind: PROFILE_FILE, version: 1, name: name.slice(0, 60), bindings: mine }, null, 1);
}
/** Reads a profile and binds it to the port the operator chooses now (a profile does not carry a port: a controller's name differs between computers). */
export function importProfile(text: string, port: string): { ok: true; bindings: Binding[]; skipped: number } | { ok: false; error: string } {
  if (text.length > 500_000) return { ok: false, error: 'That file is too large to be a controller profile.' };
  let data: { kind?: unknown; version?: unknown; bindings?: unknown };
  try { data = JSON.parse(text); } catch { return { ok: false, error: 'That is not a controller profile.' }; }
  if (data?.kind !== PROFILE_FILE || typeof data.version !== 'number' || !Array.isArray(data.bindings)) return { ok: false, error: 'That is not a Signal Control controller profile.' };
  if (data.version > 1) return { ok: false, error: 'This profile was saved by a newer version.' };
  const out: Binding[] = []; let skipped = 0;
  for (const raw of data.bindings.slice(0, MAX_BINDINGS)) { const b = normalizeBinding({ ...(raw as object), id: newBindingId(), port }); if (b) out.push(b); else skipped += 1; }
  return { ok: true, bindings: out, skipped };
}

/** Two bindings on the same control and the same port: reported so the operator can see which one wins (the later one is used last). */
export function conflicts(bindings: readonly Binding[]): { a: string; b: string }[] {
  const seen = new Map<string, Binding>(); const out: { a: string; b: string }[] = [];
  for (const b of bindings) { if (!b.enabled) continue; const key = `${b.port}|${b.channel}|${b.kind}|${b.number}`; const prior = seen.get(key); if (prior) out.push({ a: prior.label, b: b.label }); else seen.set(key, b); }
  return out;
}
