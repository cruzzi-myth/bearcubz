// Canvas drawing for L3 (Reactive) and L4 (Effects). Every brightness envelope goes through the flash-safety limiter.
import { clamp01, flashAlphaCap, slewLimit, type AudioLevels, type Modulation } from '../lib/analysis';
import type { Layer } from '../lib/layers';
import type { ProgramState } from '../lib/syncProtocol';

type Particle = { x: number; y: number; vx: number; vy: number; size: number; hue: number };
export type OverlayMemory = { glow: number; pulse: number; atMs: number; particles: Particle[]; particlesAt: number };
export const newOverlayMemory = (): OverlayMemory => ({ glow: 0, pulse: 0, atMs: 0, particles: [], particlesAt: 0 });

const PARTICLES = 140;
/** Deterministic scatter so the field looks the same in both windows. */
const scatter = (i: number, salt: number) => { const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453; return v - Math.floor(v); };

function drawParticles(ctx: CanvasRenderingContext2D, width: number, height: number, memory: OverlayMemory, drive: number, energy: number, nowMs: number): void {
  if (!memory.particles.length) {
    memory.particles = Array.from({ length: PARTICLES }, (_, i) => ({ x: scatter(i, 1), y: scatter(i, 2), vx: scatter(i, 3) - 0.5, vy: -(0.2 + scatter(i, 4) * 0.8), size: 1 + scatter(i, 5) * 2.6, hue: 190 + scatter(i, 6) * 110 }));
  }
  const dt = Math.min(0.1, memory.particlesAt ? (nowMs - memory.particlesAt) / 1000 : 0.016);
  memory.particlesAt = nowMs;
  const speed = (0.01 + drive * 0.35) * dt;
  for (const p of memory.particles) {
    p.x = (p.x + p.vx * speed + 1) % 1;
    p.y = (p.y + p.vy * speed + 1) % 1;
    ctx.fillStyle = `hsla(${p.hue.toFixed(0)},100%,68%,${(0.25 + 0.65 * clamp01(energy)).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, (p.size * height) / 720 * (1 + drive), 0, Math.PI * 2);
    ctx.fill();
  }
}

const layerOf = (program: ProgramState, id: Layer['id']) => program.layers.find((l) => l.id === id);

export function drawReactive(ctx: CanvasRenderingContext2D, width: number, height: number, program: ProgramState, levels: AudioLevels | null, modulation: Modulation, memory: OverlayMemory, nowMs: number): void {
  ctx.clearRect(0, 0, width, height);
  const layer = layerOf(program, 'L3');
  if (!layer?.visible || !levels) return; // no input, nothing drawn: there is no fake animation
  const amount = clamp01(program.reactive.intensity * program.intensity * 2);
  if (amount <= 0) return;
  const style = layer.config.reactiveStyle ?? 'spectrum';
  const gradient = ctx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, '#00BFFF');
  gradient.addColorStop(0.5, '#7928FF');
  gradient.addColorStop(1, '#D946EF');
  ctx.fillStyle = gradient;
  ctx.strokeStyle = gradient;
  ctx.globalAlpha = 0.85;
  if (style === 'particles') {
    drawParticles(ctx, width, height, memory, modulation.particles, levels.level * amount, nowMs);
  } else if (style === 'waveform') {
    ctx.lineWidth = Math.max(1.5, height / 270);
    ctx.beginPath();
    levels.waveform.forEach((v, i) => {
      const x = (i / (levels.waveform.length - 1)) * width;
      const y = height / 2 + v * height * 0.3 * amount;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  } else if (style === 'ring') {
    const radius = height * (0.2 + 0.06 * levels.bass * amount);
    ctx.lineWidth = Math.max(1.5, height / 300);
    const bars = levels.spectrum.length;
    for (let i = 0; i < bars * 2; i += 1) {
      const v = levels.spectrum[i < bars ? i : bars * 2 - 1 - i] * amount;
      const angle = (i / (bars * 2)) * Math.PI * 2 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(width / 2 + Math.cos(angle) * radius, height / 2 + Math.sin(angle) * radius);
      ctx.lineTo(width / 2 + Math.cos(angle) * (radius + v * height * 0.18 + 1), height / 2 + Math.sin(angle) * (radius + v * height * 0.18 + 1));
      ctx.stroke();
    }
  } else {
    const slot = width / levels.spectrum.length;
    levels.spectrum.forEach((v, i) => {
      const bar = v * height * 0.32 * amount;
      ctx.fillRect(i * slot + slot * 0.18, height - bar, slot * 0.64, bar);
    });
  }
  ctx.globalAlpha = 1;
}

/** `wanted` carries the bass glow and beat pulse after the shared flash governor (fx/resolve.ts). */
export function drawEffects(ctx: CanvasRenderingContext2D, width: number, height: number, program: ProgramState, wanted: { glow: number; pulse: number }, memory: OverlayMemory, nowMs: number): void {
  ctx.clearRect(0, 0, width, height);
  const layer = layerOf(program, 'L4');
  const dt = memory.atMs ? nowMs - memory.atMs : 16;
  memory.atMs = nowMs;
  const safety = program.reactive.flashSafety;
  memory.glow = slewLimit(memory.glow, clamp01(wanted.glow), dt, safety);
  memory.pulse = slewLimit(memory.pulse, clamp01(wanted.pulse), dt, safety);
  if (!layer?.visible || program.fxBypass) return;
  const cap = flashAlphaCap(safety) * clamp01(program.intensity);
  if (memory.glow > 0.005) {
    const glow = ctx.createRadialGradient(width / 2, height / 2, height * 0.25, width / 2, height / 2, width * 0.62);
    glow.addColorStop(0, 'rgba(121,40,255,0)');
    glow.addColorStop(1, `rgba(217,70,239,${(memory.glow * cap * 2).toFixed(3)})`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  }
  if (memory.pulse > 0.005) {
    ctx.fillStyle = `rgba(121,40,255,${(memory.pulse * cap).toFixed(3)})`;
    ctx.fillRect(0, 0, width, height);
  }
  if (layer.config.scanlines) {
    ctx.fillStyle = `rgba(0,191,255,${(0.24 * clamp01(program.intensity)).toFixed(3)})`;
    const step = Math.max(3, Math.round(height / 180));
    for (let y = 0; y < height; y += step) ctx.fillRect(0, y, width, 1);
  }
}
