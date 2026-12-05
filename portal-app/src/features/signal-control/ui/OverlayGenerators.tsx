// The built-in generators: each card shows one still frame drawn with a made-up signal.
import { useEffect, useRef } from 'react';
import { GENERATORS, normalizeGeneratorValues, type GeneratorDefinition } from '../lib/generators';
import { newOverlay, type OverlayItem } from '../lib/graphics';
import { drawGenerator, testSignal } from '../engine/generatorDraw';
import { useShow } from './shared';

const SHAPE_SIZE = { frame: [320, 180], square: [180, 180], strip: [320, 71] } as const;

function Still({ definition }: { definition: GeneratorDefinition }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const signal = testSignal(1.25);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawGenerator(definition.id, ctx, { w: canvas.width, h: canvas.height, phase: 7.4, energy: 0.6, beat: 0, spectrum: signal.spectrum, waveform: signal.waveform, values: normalizeGeneratorValues(definition, {}), detail: 1 });
  }, [definition]);
  const [width, height] = SHAPE_SIZE[definition.shape];
  return <span className="sc-ovgen__art"><canvas ref={ref} width={width} height={height} aria-hidden="true" /></span>;
}

export function OverlayGenerators({ onTry, onAdded }: { onTry: (items: OverlayItem[]) => void; onAdded: (id: string) => void }) {
  const { c } = useShow();
  return (
    <div className="sc-fx" data-testid="overlay-generators">
      <p className="sc-hint">Drawn live by Signal Control itself: no files, no downloads and no third-party code. Add one to the picture, or try it off air first.</p>
      <ul className="sc-ovgrid">
        {GENERATORS.map((definition) => (
          <li key={definition.id} className="sc-ovcard" data-testid={`generator-${definition.id}`}>
            <Still definition={definition} />
            <span className="sc-ovcard__name">{definition.name}</span>
            <small>{definition.hint}</small>
            <div className="sc-ovcard__quick">
              <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-label={`Add ${definition.name} to the picture`} onClick={() => { const id = c.addOverlay('generator', { generator: definition.id }); if (id) onAdded(id); }}>Add</button>
              <button type="button" className="sc-btn sc-btn--small" aria-label={`Try ${definition.name} off air`} onClick={() => onTry([newOverlay('generator', `ov-${crypto.randomUUID().slice(0, 12)}`, { generator: definition.id })])}>Try off air</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
