// The official cinematic preset catalogue: names and order are fixed by the owner. Pure data (no bundler features),
// so tests can import it. To add a preset: append an entry here, then run scripts/signal-control/import-visual.mjs
// with its id — the thumbnail and manifest are picked up automatically by registry.ts.
export type Energy = 'low' | 'medium' | 'high' | 'peak' | 'unclassified';

export type CatalogEntry = {
  id: string;
  name: string;
  /** Compact label for narrow cards. */
  shortName?: string;
  /** Mood line taken from the approved reference artwork; empty where the artwork gives none. */
  mood: string;
  energy: Energy;
  palette: string[];
  /** The owner's name for variation 001: the approved master itself, recorded in manifests/<id>.json. */
  masterLabel?: string;
  /** That master's content fingerprint (the same value as in its manifest; a test checks they agree). */
  masterFingerprint?: string;
};

export const CATALOG: readonly CatalogEntry[] = [
  { id: '001', name: 'Liquid Motion', mood: '', energy: 'unclassified', palette: ['#7928FF', '#D946EF', '#00BFFF', '#C9CCE8'] },
  { id: '002', name: 'Submerged', mood: '', energy: 'unclassified', palette: ['#04324F', '#00BFFF', '#8FF3FF'] },
  { id: '003', name: 'Hyperdrive', mood: 'High-energy performances', energy: 'high', palette: ['#1B0A5C', '#7928FF', '#00BFFF', '#FF3D81'] },
  { id: '004', name: 'Liquid Chrome', mood: '', energy: 'unclassified', palette: ['#0B0D19', '#8E8FC0', '#D946EF'] },
  { id: '005', name: 'Signal Corrupted', mood: 'Experimental bass environments', energy: 'unclassified', palette: ['#12063A', '#7928FF', '#E6D8FF'] },
  { id: '006', name: 'Celestial Frequency', mood: 'Atmospheric and melodic sets', energy: 'low', palette: ['#160B35', '#7C5CC4', '#F0E4FF'] },
  { id: '007', name: 'Peak Frequency', mood: 'Festival-level energy', energy: 'peak', palette: ['#0A0420', '#00BFFF', '#FF2BD6'] },
  { id: '008', name: 'End Transmission', mood: '', energy: 'unclassified', palette: ['#120204', '#B3101B', '#FF3B30'] },
  { id: '009', name: 'The Core', mood: 'Cyberpunk environments', energy: 'unclassified', palette: ['#140A3C', '#7928FF', '#D946EF', '#00BFFF'] },
  { id: '010', name: 'Black Signal', mood: 'Dark industrial environments', energy: 'unclassified', palette: ['#050505', '#7A0B10', '#FF2D2D'] },
  { id: '011', name: 'Machine Language', mood: 'Techno and mechanical rhythms', energy: 'unclassified', palette: ['#0A0A12', '#FF7A00', '#3257FF'] },
  { id: '012', name: 'Altered State', mood: 'Hypnotic visual environments', energy: 'unclassified', palette: ['#10043A', '#C026D3', '#2563EB'] },
  { id: '013', name: 'Moon Racers', mood: 'Futuristic racing environments', energy: 'unclassified', palette: ['#0B0830', '#6D28D9', '#EC4899', '#00BFFF'] },
  { id: '014', name: 'Liquid Hour Signature I', shortName: 'Liquid Hour Sig I', mood: 'Liquid and experimental bass', energy: 'unclassified', palette: ['#14083A', '#7928FF', '#D946EF', '#BFD7FF'] },
  { id: '015', name: 'Liquid Hour Signature II', shortName: 'Liquid Hour Sig II', mood: 'Liquid and experimental bass', energy: 'unclassified', palette: ['#14083A', '#4F46E5', '#D946EF'] },
  { id: '016', name: 'Neo Tokyo', mood: '', energy: 'unclassified', palette: ['#0B0D19', '#00BFFF', '#D946EF'], masterLabel: 'SQUADRON', masterFingerprint: 'd53b9f09b82b184e1b9c61c96291d6a50a565330b545647e5878cdaef4281046' },
];

export type OfficialRecord = { name: string; master: { label: string; fingerprint: string } | null };

/** What is official about a preset number, or null for a number that is free for added presets. */
export const officialRecord = (id: string): OfficialRecord | null => {
  const e = CATALOG.find((entry) => entry.id === id);
  return e ? { name: e.name, master: e.masterLabel && e.masterFingerprint ? { label: e.masterLabel, fingerprint: e.masterFingerprint } : null } : null;
};
