// Web MIDI, listen-only. Signal Control only ever READS from the input ports the operator switches on: it never sends a message,
// never asks for system-exclusive access and never takes a port away from djay Pro or any other application (Web MIDI inputs are
// shared: each application receives its own copy of every message). The browser asks the operator's permission once.

export type MidiPort = { id: string; name: string; manufacturer: string; connected: boolean; enabled: boolean };
export type MidiState = 'off' | 'requesting' | 'on' | 'denied' | 'unsupported' | 'error';

export class MidiService {
  private access: MIDIAccess | null = null;
  private enabled = new Set<string>();
  private attached = new Map<string, MIDIInput>();
  /** Called for every message from an enabled port: the port's name, the raw bytes and the browser's timestamp. */
  onMessage: ((port: string, data: readonly number[], at: number) => void) | null = null;
  /** Called when the port list or a port's state changes. */
  onChange: (() => void) | null = null;

  get supported(): boolean { return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function'; }

  /** Must be called from a user gesture. Resolves to the state reached. */
  async connect(enabledNames: readonly string[]): Promise<{ state: MidiState; error: string | null }> {
    if (!this.supported) return { state: 'unsupported', error: 'This browser has no MIDI support. Use Google Chrome.' };
    this.enabled = new Set(enabledNames);
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name ?? '';
      if (name === 'SecurityError' || name === 'NotAllowedError') return { state: 'denied', error: 'MIDI access was not allowed. Allow MIDI for this site in the browser, then connect again.' };
      return { state: 'error', error: 'MIDI could not be started.' };
    }
    this.access.onstatechange = () => { this.attachAll(); this.onChange?.(); };
    this.attachAll();
    return { state: 'on', error: null };
  }

  /** The inputs the system lists now. */
  ports(): MidiPort[] {
    if (!this.access) return [];
    const out: MidiPort[] = [];
    this.access.inputs.forEach((input) => { out.push({ id: input.id, name: input.name ?? 'MIDI input', manufacturer: input.manufacturer ?? '', connected: input.state === 'connected', enabled: this.enabled.has(input.name ?? '') }); });
    return out;
  }

  setEnabled(name: string, on: boolean): void {
    if (on) this.enabled.add(name); else this.enabled.delete(name);
    this.attachAll();
  }

  enabledNames(): string[] { return [...this.enabled]; }

  private attachAll(): void {
    if (!this.access) return;
    const present = new Set<string>();
    this.access.inputs.forEach((input) => {
      const name = input.name ?? 'MIDI input';
      present.add(input.id);
      const want = this.enabled.has(name) && input.state === 'connected';
      const have = this.attached.get(input.id) === input;
      if (want && !have) {
        input.onmidimessage = (event) => { if (event.data) this.onMessage?.(name, Array.from(event.data), event.timeStamp); };
        this.attached.set(input.id, input);
      } else if (!want && have) {
        input.onmidimessage = null;
        this.attached.delete(input.id);
      }
    });
    for (const [id, input] of this.attached) if (!present.has(id)) { input.onmidimessage = null; this.attached.delete(id); }
  }

  disconnect(): void {
    for (const input of this.attached.values()) input.onmidimessage = null;
    this.attached.clear();
    if (this.access) this.access.onstatechange = null;
    this.access = null;
  }
}
