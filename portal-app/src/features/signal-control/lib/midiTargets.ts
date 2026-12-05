// What a MIDI control may operate (the owner's list: cinematic selection, FX intensity, overlay opacity, atmosphere intensity,
// animation playback speed, reactive intensity, performance banks, cue advancement, blackout, emergency bypass). Pure: a table and
// two small functions. A continuous control feeds the same path the modulation matrix uses, so flash safety, blackout and bypass
// still apply to whatever it moves.

export type MidiTarget = { id: string; label: string; group: 'Parameters' | 'Performance' | 'Cinematics' | 'Emergency'; kind: 'continuous' | 'button'; /** Suits a toggle, a one-shot button or a momentary hold. */ modes: readonly ('absolute' | 'relative' | 'toggle' | 'trigger' | 'momentary')[] };

const CONT = ['absolute', 'relative'] as const;

export const MIDI_TARGETS: readonly MidiTarget[] = [
  { id: 'fx:all-intensity', label: 'FX intensity (every effect)', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'fx:all-mix', label: 'FX wet/dry (every effect)', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'atmos:intensity', label: 'Atmosphere intensity', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'overlay:opacity', label: 'Overlay opacity (every overlay)', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'overlay:speed', label: 'Animation playback speed (every overlay)', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'sync:cinematic-speed', label: 'Cinematic playback speed (0.5× to 1.5×)', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'fx:reactive', label: 'Reactive intensity', group: 'Parameters', kind: 'continuous', modes: CONT },
  { id: 'action:next-cue', label: 'Advance to the next cue', group: 'Performance', kind: 'button', modes: ['trigger'] },
  { id: 'action:play', label: 'Play / pause', group: 'Performance', kind: 'button', modes: ['toggle', 'trigger'] },
  ...Array.from({ length: 8 }, (_, i): MidiTarget => ({ id: `bank:pad-${i + 1}`, label: `Performance bank: pad ${i + 1}`, group: 'Performance', kind: 'button', modes: ['trigger'] })),
  ...['002', '003', '004', '005', '006'].map((n): MidiTarget => ({ id: `action:take-${n}`, label: `Take cinematic ${n} live`, group: 'Cinematics', kind: 'button', modes: ['trigger'] })),
  { id: 'action:blackout', label: 'Emergency blackout (hold, or press twice)', group: 'Emergency', kind: 'button', modes: ['toggle', 'trigger'] },
  { id: 'action:bypass', label: 'Emergency effects bypass (hold, or press twice)', group: 'Emergency', kind: 'button', modes: ['toggle', 'trigger'] },
];

export const midiTarget = (id: string): MidiTarget | undefined => MIDI_TARGETS.find((t) => t.id === id);

/** The modulation-matrix target a continuous MIDI target drives; null for buttons and for targets with their own path. */
export function matrixTargetOf(id: string): string | null {
  switch (id) {
    case 'fx:all-intensity': return 'fx:all:intensity';
    case 'fx:all-mix': return 'fx:all:mix';
    case 'atmos:intensity': return 'atmos:all:intensity';
    case 'overlay:opacity': return 'overlay:all:opacity';
    case 'overlay:speed': return 'overlay:all:speed';
    case 'sync:cinematic-speed': return 'global:cinematic:speed';
    default: return null;
  }
}

/** Every port name a binding may use is the system's own text; this keeps display text short and safe. */
export const portLabel = (name: string): string => name.replace(/[\u0000-\u001f]/g, '').slice(0, 60) || 'MIDI port';
