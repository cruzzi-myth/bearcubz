import { createContext, memo, useContext, useEffect, useRef, useSyncExternalStore, type MutableRefObject } from 'react';
import type { ShowController, ShowSnapshot } from '../engine/showController';
import type { AudioLevels } from '../lib/analysis';

export type ShowContextValue = { controller: ShowController; stageBoxRef: MutableRefObject<HTMLDivElement | null> };
export const ShowContext = createContext<ShowContextValue | null>(null);

export function useShow() {
  const context = useContext(ShowContext);
  if (!context) throw new Error('useShow needs the Signal Control shell');
  const snapshot = useSyncExternalStore(context.controller.subscribe, context.controller.getSnapshot);
  return { c: context.controller, s: snapshot, stageBoxRef: context.stageBoxRef };
}

/**
 * One slice of the show state. The component redraws only when that value changes, not on every playhead update,
 * which matters for lists that can hold hundreds of presets. The selector must return an existing value.
 */
export function useShowSelector<T>(select: (snapshot: ShowSnapshot) => T): T {
  const context = useContext(ShowContext);
  if (!context) throw new Error('useShow needs the Signal Control shell');
  return useSyncExternalStore(context.controller.subscribe, () => select(context.controller.getSnapshot()));
}

export function useController(): ShowController {
  const context = useContext(ShowContext);
  if (!context) throw new Error('useShow needs the Signal Control shell');
  return context.controller;
}

export const pad2 = (id: string) => String(Number(id)).padStart(2, '0');

export function toggleFullscreenOf(element: HTMLElement | null): void {
  if (!element) return;
  if (document.fullscreenElement) void document.exitFullscreen();
  else void element.requestFullscreen().catch(() => undefined);
}

const PATHS = {
  prev: 'M6 5v14M19 5l-10 7 10 7V5z',
  next: 'M18 5v14M5 5l10 7-10 7V5z',
  play: 'M7 4l13 8-13 8V4z',
  pause: 'M8 5v14M16 5v14',
  restart: 'M4 4v6h6M5 10a8 8 0 1 1-1 5',
  loop: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
  shuffle: 'M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5',
  full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  projector: 'M3 5h18v12H3zM8 21h8M12 17v4',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  link: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  portal: 'M12 3l9 17H3L12 3zM12 11l3.5 6.5h-7L12 11z',
  gear: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1',
  eye: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  eyeOff: 'M3 3l18 18M10 5.7A10 10 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17 17 0 0 1-3.2 3.8M6.4 7.4A17 17 0 0 0 2 12s3.500 6.500 10 6.500c1.6 0 3-.4 4.200-1',
  plus: 'M12 5v14M5 12h14',
  load: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  save: 'M12 16V5M7 10l5-5 5 5M5 20h14',
  drag: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  close: 'M6 6l12 12M18 6L6 18',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
};
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'drag' ? 2.6 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** A live view of the real audio input. With no input it draws a flat baseline: nothing here is simulated. */
export function Scope({ levelsRef, kind, label, className }: { levelsRef: MutableRefObject<AudioLevels | null>; kind: 'spectrum' | 'waveform'; label: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const canvas = ref.current;
      if (!canvas || !canvas.clientWidth) return;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);
      const levels = levelsRef.current;
      const gradient = ctx.createLinearGradient(0, 0, width, 0);
      gradient.addColorStop(0, '#00BFFF');
      gradient.addColorStop(0.5, '#7928FF');
      gradient.addColorStop(1, '#D946EF');
      ctx.fillStyle = gradient;
      ctx.strokeStyle = gradient;
      if (!levels) { ctx.globalAlpha = 0.45; ctx.fillRect(0, height / 2 - scale / 2, width, scale); ctx.globalAlpha = 1; return; }
      if (kind === 'waveform') {
        ctx.lineWidth = 1.4 * scale;
        ctx.beginPath();
        levels.waveform.forEach((v, i) => { const x = (i / (levels.waveform.length - 1)) * width; const y = height / 2 + v * height * 0.48; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
        ctx.stroke();
      } else {
        const slot = width / levels.spectrum.length;
        levels.spectrum.forEach((v, i) => { const h = Math.max(scale, v * height); ctx.fillRect(i * slot, (height - h) / 2, Math.max(1, slot * 0.6), h); });
      }
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [levelsRef, kind]);
  return <canvas ref={ref} className={className ?? 'sc-scope'} role="img" aria-label={label} />;
}

export function Slider({ label, value, min, max, step, onChange, format }: { label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void; format: (value: number) => string }) {
  return (
    <label className="sc-slider">
      <span className="sc-slider__row"><span>{label}</span><output>{format(value)}</output></span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

/** `stayOpen`: Escape asks instead of closing (the caller decides, and removes the dialog to close it). */
export function Dialog({ title, onClose, children, wide, stayOpen }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; stayOpen?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    // Chrome may close a dialog even when Escape's default is prevented, so one that must stay is reopened at once,
    // before the caller opens its question on top of it.
    <dialog ref={ref} className={`sc-dialog${wide ? ' sc-dialog--wide' : ''}`} onClose={() => { if (stayOpen && ref.current?.isConnected && !ref.current.open) ref.current.showModal(); onClose(); }} aria-label={title}>
      <header className="sc-dialog__head">
        <h2>{title}</h2>
        <button type="button" className="sc-btn sc-btn--icon" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      </header>
      <div className="sc-dialog__body">{children}</div>
    </dialog>
  );
}

/** The preset's artwork from this machine, or a plain tile in the preset's own colours when none is loaded. */
export const PresetArt = memo(function PresetArt({ presetId, className }: { presetId: string; className?: string }) {
  const url = useShowSelector((s) => s.library.thumbnails[presetId] ?? null);
  const palette = useShowSelector((s) => s.presets.find((p) => p.id === presetId)?.palette);
  if (url) return <img src={url} alt="" loading="lazy" className={className} />;
  const colours = palette ?? ['#0b0d19', '#7928ff'];
  return <span className={`sc-noart ${className ?? ''}`} style={{ background: `linear-gradient(135deg, ${colours.join(', ')})` }}><span>{pad2(presetId)}</span></span>;
});
