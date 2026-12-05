// The five-layer compositor model. Pure — unit-tested in tests/security/signalControlSequence.test.mjs.
export type LayerId = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';
export const BLEND_MODES = ['normal', 'screen', 'add', 'overlay', 'lighten', 'multiply'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

export type LayerConfig = {
  /** L1: 'black' | 'midnight' | 'violet' | 'still:NNN' (a preset's artwork as a still backdrop) */ backdrop?: string;
  /** L2: 'contain' shows the whole frame, uncropped and unstretched; 'cover' fills 16:9 by cropping a few pixels */ fit?: 'cover' | 'contain';
  /** L3 */ reactiveStyle?: 'spectrum' | 'waveform' | 'ring' | 'particles';
  /** L4 */ beatPulse?: boolean;
  /** L4 */ bassGlow?: boolean;
  /** L4 */ scanlines?: boolean;
  /** L5 */ text?: string;
  /** L5: draw the operator's imported logo image */ logo?: boolean;
  /** L5 */ position?: 'bottom-left' | 'bottom-center' | 'bottom-right' | 'top-right';
};

export type Layer = { id: LayerId; name: string; visible: boolean; opacity: number; blend: BlendMode; config: LayerConfig };

export const BLEND_CSS: Record<BlendMode, string> = {
  normal: 'normal', screen: 'screen', add: 'plus-lighter', overlay: 'overlay', lighten: 'lighten', multiply: 'multiply',
};

/** Listed top (L5) to bottom (L1), the order the compositor panel shows them. L5 starts hidden so the original animation is untouched until asked. */
export function defaultLayers(): Layer[] {
  return [
    { id: 'L5', name: 'Branding', visible: false, opacity: 0.8, blend: 'screen', config: { text: 'BEλR CUBZ // THE COLLECTIVE', position: 'bottom-right', logo: false } },
    { id: 'L4', name: 'Effects', visible: true, opacity: 0.75, blend: 'add', config: { beatPulse: true, bassGlow: true, scanlines: false } },
    { id: 'L3', name: 'Reactive', visible: true, opacity: 0.8, blend: 'screen', config: { reactiveStyle: 'spectrum' } },
    { id: 'L2', name: 'Cinematics', visible: true, opacity: 1, blend: 'normal', config: { fit: 'contain' } },
    { id: 'L1', name: 'Background', visible: true, opacity: 1, blend: 'normal', config: { backdrop: 'black' } },
  ];
}

const unit = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);

/** Rebuilds a safe layer list from persisted/untrusted data: always exactly the five known layers, in order. */
export function normalizeLayers(raw: unknown): Layer[] {
  const list = Array.isArray(raw) ? (raw as Partial<Layer>[]) : [];
  return defaultLayers().map((base) => {
    const found = list.find((l) => l && l.id === base.id);
    if (!found) return base;
    const config = { ...base.config, ...(typeof found.config === 'object' && found.config ? found.config : {}) };
    if (typeof config.text === 'string') config.text = config.text.slice(0, 80);
    if (config.backdrop !== undefined && !/^(black|midnight|violet|still:\d{3})$/.test(config.backdrop)) config.backdrop = base.config.backdrop;
    return {
      ...base,
      visible: typeof found.visible === 'boolean' ? found.visible : base.visible,
      opacity: unit(found.opacity, base.opacity),
      blend: (BLEND_MODES as readonly string[]).includes(found.blend as string) ? (found.blend as BlendMode) : base.blend,
      config,
    };
  });
}
