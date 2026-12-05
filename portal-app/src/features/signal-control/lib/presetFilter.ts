// Finding presets as the library grows: by name or number, by what its media is doing, and by the operator's own
// categories. There is no fixed number of presets. Pure — unit-tested.

export type MediaGroup = 'ready' | 'awaiting' | 'attention';
export type GridFilter = 'all' | MediaGroup | 'added';

export const GRID_FILTERS: readonly [GridFilter, string][] = [['all', 'All presets'], ['ready', 'Ready'], ['awaiting', 'Awaiting media'], ['attention', 'Needs attention'], ['added', 'Added by me']];

type Findable = { id: string; name: string; custom: boolean; category: string };

export const categoriesOf = (presets: readonly { category: string }[]): string[] => [...new Set(presets.map((p) => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));

export function filterPresets<T extends Findable>(presets: readonly T[], query: string, show: GridFilter, category: string, groupOf: (preset: T) => MediaGroup): T[] {
  const text = query.trim().toLowerCase();
  return presets.filter((p) => {
    if (show === 'added' ? !p.custom : show !== 'all' && groupOf(p) !== show) return false;
    if (category && p.category !== category) return false;
    return !text || `${p.id} sc-${p.id} ${Number(p.id)} ${p.name} ${p.category}`.toLowerCase().includes(text);
  });
}
