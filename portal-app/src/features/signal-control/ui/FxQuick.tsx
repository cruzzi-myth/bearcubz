// Compact FX access beside the transport: bypass, and each effect's switch and strength without leaving Performance.
import { useEffect, useRef, useState } from 'react';
import { effectById } from '../fx/registry';
import { keyOf, patchEffect } from '../fx/rack';
import { useShow } from './shared';
import { FxLiveButton } from './FxActivation';
import { effectLabel } from './fxNames';

export function FxQuick() {
  const { c, s } = useShow();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', escape); };
  }, [open]);
  const rack = c.liveRack();
  const on = rack.effects.filter((e) => e.enabled).length;
  return (
    <div className="sc-fxquick" ref={box}>
      <button type="button" className="sc-btn sc-fxquick__open" aria-expanded={open} data-testid="fx-quick" onClick={() => setOpen(!open)} title="Quick effect controls">FX {on}</button>
      <button type="button" className="sc-btn sc-fxquick__bypass" aria-pressed={s.program.fxBypass} data-testid="fx-quick-bypass" onClick={() => c.setFxBypass(!s.program.fxBypass)} title="Bypass all effects (X)">{s.program.fxBypass ? 'FX OFF' : 'BYPASS'}</button>
      {open && (
        <div className="sc-fxquick__pop" role="group" aria-label="Quick effect controls" data-testid="fx-quick-panel">
          <ul>
            {rack.effects.map((effect) => {
              const definition = effectById(effect.id)!;
              const key = keyOf(effect);
              const name = effectLabel(effect, definition);
              return (
                <li key={key} className={effect.enabled ? 'is-on' : ''}>
                  <button type="button" aria-pressed={effect.enabled} aria-label={`Quick toggle ${name}`} onClick={() => { c.editRack((r) => patchEffect(r, key, { enabled: !effect.enabled })); }}>{name}</button>
                  {definition.needsArm && effect.enabled && <button type="button" className="sc-fxquick__arm" aria-pressed={s.strobeArmed} onClick={() => c.armStrobe(!s.strobeArmed)}>{s.strobeArmed ? 'armed' : 'arm'}</button>}
                  <FxLiveButton effect={effect} name={name} />
                  {effect.enabled && <input type="range" min={0} max={1} step={0.01} value={effect.intensity} aria-label={`Quick ${name} intensity`} style={{ '--fill': `${effect.intensity * 100}%` } as React.CSSProperties} onChange={(e) => c.editRack((r) => patchEffect(r, key, { intensity: Number(e.target.value) }))} />}
                </li>
              );
            })}
          </ul>
          <p>Order, mix and audio links: Engine → FX Rack.</p>
        </div>
      )}
    </div>
  );
}
