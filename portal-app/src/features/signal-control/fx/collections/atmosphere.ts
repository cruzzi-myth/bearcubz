// D.5 Atmosphere Studio: the twelve signature filters. What each one is and what the operator can set; the shaders are in
// atmosphere.glsl.ts. Every filter has ONE signature mechanism that no other filter uses (see the design document, §5);
// none is a recolour, a zoom or a rotation of another. Intensity 0 is always the clean picture.
import { choice, color, define, float, type EffectDefinition } from '../define.ts';

/** The studio's browsing categories (one primary per filter). */
export const ATMOSPHERE_CATEGORIES = ['Liquid and psychedelic', 'Cyberpunk and digital', 'Cinematic and surreal', 'Cosmic and environmental', 'Gothic and dark fantasy', 'Experimental optical', 'Mythraxian and alien'] as const;

const atmos = (d: Parameters<typeof define>[0] & { category: (typeof ATMOSPHERE_CATEGORIES)[number] }): EffectDefinition => {
  // The category belongs to the studio's browsing (ATMOSPHERE_META below), not to the effect's definition.
  const { category: _category, ...rest } = d;
  return define({ ...rest, collection: 'atmosphere' });
};

export const ATMOSPHERE_EFFECTS: readonly EffectDefinition[] = [
  atmos({ id: 'at-liquid', name: 'Liquid Reality', category: 'Liquid and psychedelic', group: 'distortion', cost: 3, memory: ['surface'], usesSpeed: true, intensity: 0.8,
    hint: 'The whole scene becomes thick, glassy liquid: shapes bend in slow swells, light pools in the troughs and highlights slide across the surface. Suggested links: bass to Swell, treble to Ripple.',
    params: [float('depth', 'Depth', 0, 1, 0.7), float('layers', 'Complexity (wave layers)', 1, 4, 2, 1), float('scale', 'Scale', 0.4, 2.5, 1), float('swell', 'Swell', 0, 1, 0.5), float('ripple', 'Ripple', 0, 1, 0.2), float('viscosity', 'Viscosity', 0, 1, 0.7), color('tint', 'Highlight tint', '#9fd8ff')] }),
  atmos({ id: 'at-chrome', name: 'Chrome Universe', category: 'Cinematic and surreal', group: 'light', cost: 4, brightens: true, memory: ['relief'], usesSpeed: true, intensity: 0.8,
    hint: 'The footage turns into flowing mirror metal in a vast reflective space, still readable by its shapes. Suggested links: mids to Rotation, bass to Melt.',
    params: [float('melt', 'Melt (surface depth)', 0, 1, 0.55), float('detail', 'Complexity (surface detail)', 0, 1, 0.5), float('bands', 'Density (reflection bands)', 2, 14, 6, 1), float('keep', 'Retained picture', 0, 1, 0.3), float('rotation', 'Environment rotation', 0, 1, 0.35), color('metal', 'Metal tint', '#cfd8e8')] }),
  atmos({ id: 'at-acid', name: 'Acid Trip', category: 'Liquid and psychedelic', group: 'colour', cost: 4, optional: true, memory: ['output'], usesSpeed: true, intensity: 0.75,
    hint: 'Contours breathe outward in repeating coloured echoes that fold into one another. Suggested links: level to Persistence, mids to Warp.',
    params: [float('folds', 'Complexity (folds)', 1, 6, 3, 1), float('warp', 'Warp', 0, 1, 0.45), float('spacing', 'Density (contour spacing)', 0.5, 4, 1.5), float('persist', 'Persistence', 0, 0.92, 0.7), float('cycle', 'Palette cycle', 0, 1, 0.35), float('edge', 'Contour strength', 0, 1, 0.6)] }),
  atmos({ id: 'at-underwater', name: 'Underwater Reality', category: 'Cosmic and environmental', group: 'light', cost: 3, brightens: true, usesSpeed: true, intensity: 0.75,
    hint: 'The scene is submerged: swaying layers, a moving net of caustic light, colour fading with depth and drifting bubbles. Suggested links: bass to Current, treble to Bubbles.',
    params: [float('depth', 'Depth', 0, 1, 0.55), float('layers', 'Complexity (layers)', 1, 3, 2, 1), float('current', 'Current', 0, 1, 0.5), float('caustics', 'Caustics', 0, 1, 0.5), float('bubbles', 'Density (bubbles)', 0, 1, 0.35), float('clarity', 'Clarity', 0, 1, 0.55), color('water', 'Water colour', '#1f8fa8')] }),
  atmos({ id: 'at-overloaded', name: 'System Overloaded', category: 'Cyberpunk and digital', group: 'texture', cost: 3, usesSpeed: true, intensity: 0.65,
    hint: 'The display runs out of resources: tiles are fetched from the wrong addresses in a stride pattern, colour depth collapses into dither, bright rows smear and the scan tears. Suggested link: level to Stress.',
    params: [float('stress', 'Stress', 0, 1, 0.5), float('tile', 'Tile size', 8, 80, 28, 1), float('stride', 'Complexity (address stride)', 1, 9, 3, 1), float('damage', 'Density (damaged area)', 0, 1, 0.4), float('bits', 'Colour depth (levels)', 2, 16, 5, 1), float('smear', 'Row smear', 0, 1, 0.35), float('rate', 'Changes per second', 0.25, 3, 1.5, 0.25)] }),
  atmos({ id: 'at-possession', name: 'Digital Possession', category: 'Cyberpunk and digital', group: 'texture', cost: 4, optional: true, memory: ['input'], usesSpeed: true, intensity: 0.7,
    hint: 'A presence spreads from points in the picture, eroding it into cells with ghost outlines that lag behind movement, then withdraws. Suggested link: bass to Spread.',
    params: [float('origins', 'Density (origins)', 1, 8, 4, 1), float('spread', 'Spread', 0, 1, 0.55), float('cell', 'Cell size', 6, 70, 26, 1), float('branch', 'Complexity (branching)', 0, 1, 0.5), float('ghost', 'Ghost outlines', 0, 1, 0.55), float('cycle', 'Seconds per cycle', 3, 20, 9, 1), color('glow', 'Ghost colour', '#7affc8')] }),
  atmos({ id: 'at-neotokyo', name: 'Neo Tokyo (filter)', category: 'Cyberpunk and digital', group: 'light', cost: 4, brightens: true, optional: true, usesSpeed: true, intensity: 0.75,
    hint: 'The city seen through rain on glass at night: drops and running trails refract a picture lit by neon along its edges. Suggested links: treble to Drops, bass to Neon.',
    params: [float('wet', 'Wetness', 0, 1, 0.6), float('size', 'Drop size', 0.3, 2, 1), float('drops', 'Density (drops)', 0, 1, 0.55), float('neon', 'Edge glow', 0, 1, 0.5), float('fog', 'Fogging', 0, 1, 0.3), color('neonA', 'Neon A', '#ff2d95'), color('neonB', 'Neon B', '#27d7ff')] }),
  atmos({ id: 'at-darkfantasy', name: 'Dark Fantasy', category: 'Gothic and dark fantasy', group: 'texture', cost: 4, brightens: true, optional: true, usesSpeed: true, intensity: 0.8,
    hint: 'The footage becomes a moving dark painting: flattened brush masses, engraved strokes that follow the forms, layered mist and drifting embers. Suggested links: bass to Mist, treble to Embers.',
    params: [float('brush', 'Brush size', 0.5, 4, 1.6), float('strokes', 'Complexity (stroke detail)', 0, 1, 0.55), float('mist', 'Mist', 0, 1, 0.4), float('embers', 'Density (embers)', 0, 1, 0.3), float('dark', 'Darkness', 0, 1, 0.5), color('palette', 'Palette', '#b8a07a')] }),
  atmos({ id: 'at-thermal', name: 'Thermal Vision', category: 'Experimental optical', group: 'colour', cost: 3, optional: true, memory: ['output'], usesSpeed: true, intensity: 0.85,
    hint: 'A visual style that reads the picture as a heat image: contoured false-colour bands with trailing hot spots and heat shimmer. It does not measure temperature.',
    params: [choice('ramp', 'Colour ramp', ['iron', 'rainbow', 'arctic', 'violet'], 'iron'), float('bands', 'Density (bands)', 3, 24, 9, 1), float('contour', 'Contour strength', 0, 1, 0.5), float('trail', 'Trail', 0, 0.9, 0.55), float('shimmer', 'Heat shimmer', 0, 1, 0.35), float('range', 'Hot range', 0, 1, 0.5)] }),
  atmos({ id: 'at-prism', name: 'Prism Lens', category: 'Experimental optical', group: 'light', cost: 3, brightens: true, usesSpeed: true, intensity: 0.8,
    hint: 'The scene seen through cut glass: every facet bends the view its own way and splits light into a spectrum along its edges. Suggested links: treble to Dispersion.',
    params: [float('bend', 'Bend', 0, 1, 0.5), float('facets', 'Density (facets)', 3, 18, 8, 1), float('size', 'Complexity (facet pattern)', 0, 1, 0.5), float('dispersion', 'Dispersion', 0, 1, 0.5), float('edge', 'Edge light', 0, 1, 0.35), float('turn', 'Rotation', 0, 1, 0.3)] }),
  atmos({ id: 'at-blackhole', name: 'Black Hole', category: 'Cosmic and environmental', group: 'distortion', cost: 4, remaps: true, brightens: true, optional: true, usesSpeed: true, intensity: 0.85,
    hint: 'A dark mass drifts through the scene, bending the picture into arcs around it, with orbiting dust and a bright rim. It re-frames the picture near its centre. Suggested link: bass to Mass.',
    params: [float('mass', 'Mass', 0, 1, 0.55), float('radius', 'Radius', 0.05, 0.4, 0.16), float('path', 'Path (how far it wanders)', 0, 1, 0.4), float('dust', 'Density (dust)', 0, 1, 0.4), float('rim', 'Rim light', 0, 1, 0.45), color('rimColour', 'Rim colour', '#ffb870')] }),
  atmos({ id: 'at-mythraxian', name: 'Mythraxian Frequency', category: 'Mythraxian and alien', group: 'light', cost: 4, brightens: true, optional: true, usesSpeed: true, intensity: 0.8,
    hint: 'The footage takes on a living ivory and porcelain material crossed by thin gold seams and long luminous white strands, with amber energy travelling along them. Made from the approved Mythraxian reference material only: no symbols, lettering or faces.',
    params: [float('porcelain', 'Porcelain to ivory', 0, 1, 0.5), float('seams', 'Seam spacing', 0.4, 3, 1.2), float('strands', 'Complexity (strands)', 0, 1, 0.55), float('amber', 'Amber warmth', 0, 1, 0.5), float('travel', 'Amber travel', 0, 1, 0.45), float('keep', 'Retained picture', 0, 1, 0.45), float('flow', 'Flow bend', 0, 1, 0.4)] }),
];

/** The category of an Atmosphere filter, for the studio. */
export const categoryOf = (id: string): string | null => (ATMOSPHERE_EFFECTS.some((e) => e.id === id) ? (ATMOSPHERE_META[id] ?? null) : null);
const ATMOSPHERE_META: Record<string, string> = {
  'at-liquid': 'Liquid and psychedelic', 'at-chrome': 'Cinematic and surreal', 'at-acid': 'Liquid and psychedelic', 'at-underwater': 'Cosmic and environmental',
  'at-overloaded': 'Cyberpunk and digital', 'at-possession': 'Cyberpunk and digital', 'at-neotokyo': 'Cyberpunk and digital', 'at-darkfantasy': 'Gothic and dark fantasy',
  'at-thermal': 'Experimental optical', 'at-prism': 'Experimental optical', 'at-blackhole': 'Cosmic and environmental', 'at-mythraxian': 'Mythraxian and alien',
};
