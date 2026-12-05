// Compact overlay access beside the transport: bypass, intensity, quick overlays and each overlay's switch, without
// leaving Performance.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useShow } from './shared';

export function OverlayQuick() {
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
  const control = s.program.overlayControl;
  const items = c.liveOverlays();
  const on = s.program.overlays.filter((o) => o.visible).length;
  const configs = [...s.overlayLibrary.configs].sort((a, b) => (a.quickSlot ?? 99) - (b.quickSlot ?? 99) || a.name.localeCompare(b.name));
  return (
    <div className="sc-fxquick sc-ovquick" ref={box}>
      <button type="button" className="sc-btn sc-fxquick__open" aria-expanded={open} data-testid="overlay-quick" onClick={() => setOpen(!open)} title="Quick overlay controls">OVL {on}</button>
      <button type="button" className="sc-btn sc-fxquick__bypass" aria-pressed={control.bypass} data-testid="overlay-quick-bypass" onClick={() => c.toggleOverlayBypass()} title="Bypass all overlays (O)">{control.bypass ? 'OVL OFF' : 'HIDE'}</button>
      {open && (
        <div className="sc-fxquick__pop" role="group" aria-label="Quick overlay controls" data-testid="overlay-quick-panel">
          <label className="sc-fx__range"><span>Overlay intensity</span><input type="range" min={0} max={1} step={0.01} value={control.intensity} aria-label="Quick overlay intensity" style={{ '--fill': `${control.intensity * 100}%` } as React.CSSProperties} onChange={(e) => c.setOverlayControl({ intensity: Number(e.target.value) })} /><output>{Math.round(control.intensity * 100)}%</output></label>
          <label className="sc-fx__range"><span>Manual control</span><input type="range" min={0} max={1} step={0.01} value={s.overlayManual} aria-label="Quick manual control" style={{ '--fill': `${s.overlayManual * 100}%` } as React.CSSProperties} onChange={(e) => c.setOverlayManual(Number(e.target.value))} /><output>{Math.round(s.overlayManual * 100)}%</output></label>
          {configs.length > 0 && (
            <ul aria-label="Quick overlays">
              {configs.map((config) => <li key={config.id}><button type="button" aria-pressed={s.quickActive.includes(config.id)} aria-label={`Quick overlay ${config.name}`} onClick={() => c.toggleQuick(config.id)}>{config.quickSlot ? <kbd>{config.quickSlot}</kbd> : null} {config.name}</button></li>)}
            </ul>
          )}
          {items.length > 0 && (
            <ul aria-label="Overlays on the picture">
              {items.map((item) => <li key={item.id}><button type="button" aria-pressed={item.visible} aria-label={`Quick toggle overlay ${item.name}`} onClick={() => c.updateOverlay(item.id, { visible: !item.visible })}>{item.name}</button></li>)}
            </ul>
          )}
          <p>Build, import and assign in <Link to="/signal-control/engine" onClick={() => { try { window.sessionStorage.setItem('sc5.engine-tab', 'overlays'); } catch { /* a convenience only */ } setOpen(false); }}>Engine → Overlays</Link>.</p>
        </div>
      )}
    </div>
  );
}
