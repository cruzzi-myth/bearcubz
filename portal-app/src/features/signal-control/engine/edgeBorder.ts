// Draws edge blending and border styling for one animation instance, in whichever window the overlay is in (the workstation
// preview and the projector run the same code from the same settings).
//
//  EDGE BLENDING  - one SVG filter on the picture's own element: a small mask picture (made here, cached) says how much of the
//                   picture shows at each point (centre untouched, fading to the edge along the chosen curve); the optional edge
//                   blur is mixed in only inside that band. Everything is native GPU filtering; the media is never copied.
//  CANVAS BORDER  - a canvas laid over the picture's box (outside the filter, so the feather never eats the line), drawn by the
//                   fifteen styles. It follows the rectangle, the rounded rectangle, the circle or the oval.
//  SILHOUETTE     - the outline of the visible subject of a transparent picture, built from the picture's own alpha with SVG
//                   morphology filters (grow, shrink, subtract), coloured and animated per style. Measured cost is in the report.
//
// A failure here never reaches the picture: the filter and the border are dropped and the overlay carries on as it was.
import {
  BORDER_BLEND_CSS, BORDER_STYLE_INFO, buildEdgeMask, featherPixels, hslToHex, lerpColor, samplePerimeter, shiftHue,
  type BorderSettings, type BorderStyle, type EdgeBorderFx, type EdgeSettings,
} from '../lib/edgeBorder';
import type { OverlayItem } from '../lib/graphics';

const SVGNS = 'http://www.w3.org/2000/svg';
let serial = 0;
const tau = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type EdgeBorderTick = { nowMs: number; dtMs: number; alpha: number; visible: boolean; level: number; fx: EdgeBorderFx | null };

/** A deterministic pseudo-random number from an integer, so a "random" jitter is the same in both windows. */
const hash = (n: number): number => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967295; };

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: Element[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const kid of kids) el.appendChild(kid);
  return el;
}

/** The animated colour of a style at a moment (the canvas and the silhouette use the same colours). */
export function styleColour(style: BorderStyle, b: Pick<BorderSettings, 'color' | 'color2'>, phase: number, hue: number): { main: string; second: string } {
  const c1 = shiftHue(b.color, hue); const c2 = shiftHue(b.color2, hue);
  switch (style) {
    case 'chrome': { const bands = ['#f7fafd', '#8a93a0', '#dbe2ea', '#4b5360']; const f = (phase * 0.6) % bands.length; const i = Math.floor(f); return { main: lerpColor(bands[i], bands[(i + 1) % bands.length], f - i), second: '#ffffff' }; }
    case 'gradient': return { main: lerpColor(c1, c2, (Math.sin(phase * 1.4) + 1) / 2), second: lerpColor(c2, c1, (Math.sin(phase * 1.4) + 1) / 2) };
    case 'holographic': return { main: hslToHex(phase * 45, 0.9, 0.66), second: hslToHex(phase * 45 + 120, 0.9, 0.7) };
    case 'neon': return { main: lerpColor(c1, '#ffffff', 0.5), second: c1 };
    default: return { main: c1, second: c2 };
  }
}

type Rings = { morph: { el: SVGElement; k: number }[]; floods: { el: SVGElement; name: 'main' | 'second' | 'glow' | 'dark' | 'gold' }[]; offsets: { el: SVGElement; role: 'a' | 'b' | 'jitter' }[]; turbs: SVGElement[]; displace: SVGElement[]; glowBlur: SVGElement | null; glowK: SVGElement | null; ringAlphaFuncs: SVGElement[] };

export class EdgeBorderRenderer {
  private readonly uid = `eb${++serial}`;
  private svgEl: SVGSVGElement | null = null;
  private filterKey = '';
  private filterNo = 0;
  private rings: Rings | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private canvasKey = '';
  private lastDraw = -1e9;
  private phase = 0;
  private masks = new Map<string, string>();
  failed = '';

  private readonly root: HTMLElement;
  private readonly edgeEl: HTMLElement;
  constructor(root: HTMLElement, edgeEl: HTMLElement) { this.root = root; this.edgeEl = edgeEl; }

  update(item: OverlayItem, t: EdgeBorderTick): void {
    if (this.failed) return;
    try { this.run(item, t); } catch (error) {
      this.failed = error instanceof Error ? error.message : 'It could not be drawn.';
      console.warn(`[signal-control] edge/border of “${item.name}” switched off in this window: ${this.failed}`);
      this.dispose();
    }
  }

  private run(item: OverlayItem, t: EdgeBorderTick): void {
    const edge = item.edge?.on ? item.edge : null;
    const border = item.border?.on ? item.border : null;
    if (!edge && !border) { this.clear(); return; }
    const boxW = this.root.offsetWidth; const boxH = this.root.offsetHeight;
    if (boxW < 4 || boxH < 4) return;
    const stageH = this.root.parentElement?.clientHeight || 1080;
    const scale = stageH / 1080;
    const fx = t.fx ?? { thickness: 1, opacity: 1, glow: 1, glowRadius: 1, speed: 1, feather: 1, hue: 0 };
    const speed = (border?.speed ?? 1) * fx.speed;
    this.phase += (t.dtMs / 1000) * speed;
    const silhouette = border && border.geometry === 'silhouette';
    this.applyFilter(edge, silhouette ? border : null, scale, boxW, boxH, stageH, fx, t);
    if (border && !silhouette) this.drawBorder(item, border, edge, boxW, boxH, scale, fx, t);
    else this.dropCanvas();
  }

  // ---------------------------------------------------------------- the filter (edge feather, edge blur, silhouette outline)
  /** `visibility`: the edge opacity is baked in (the picture is the final alpha, for a CSS mask); otherwise it is the plain feather. */
  private maskUrl(edge: EdgeSettings, featherPx: number, boxW: number, boxH: number, visibility: boolean): string {
    // Boxes are bucketed (8 px) and feathers rounded (1 px) so audio-driven changes reuse pictures already made.
    const bw = Math.max(8, Math.round(boxW / 8) * 8); const bh = Math.max(8, Math.round(boxH / 8) * 8);
    const f = Math.round(featherPx);
    const key = `${visibility ? `v${edge.opacity}` : 'm'}|${edge.shape}|${edge.curve}|${edge.radius}|${edge.top}|${edge.bottom}|${edge.left}|${edge.right}|${f}|${bw}x${bh}`;
    const known = this.masks.get(key);
    if (known) return known;
    const mask = buildEdgeMask(bw, bh, edge, f, 384, visibility);
    const canvas = document.createElement('canvas'); canvas.width = mask.width; canvas.height = mask.height;
    canvas.getContext('2d')!.putImageData(new ImageData(mask.data as unknown as Uint8ClampedArray<ArrayBuffer>, mask.width, mask.height), 0, 0);
    const url = canvas.toDataURL('image/png');
    if (this.masks.size >= 24) this.masks.delete(this.masks.keys().next().value as string);
    this.masks.set(key, url);
    return url;
  }

  private applyFilter(edge: EdgeSettings | null, sil: BorderSettings | null, scale: number, boxW: number, boxH: number, stageH: number, fx: EdgeBorderFx, t: EdgeBorderTick): void {
    if (!edge && !sil) { this.dropFilter(); this.dropMask(); return; }
    const featherPx = edge ? featherPixels(edge.feather, fx.feather, stageH, boxW, boxH) : 0;
    const blurPx = edge ? edge.blur * scale : 0;
    // The plain feather is a CSS mask: it only changes alpha near the edge, so the centre of the picture is not resampled or
    // touched at all. A filter is added only for what a mask cannot do: edge-only blur, the picture's own alpha silhouette,
    // and an outline that must reach outside the box.
    const cssMask = !!edge && edge.shape !== 'alpha' && !sil;
    if (cssMask) {
      const url = this.maskUrl(edge, featherPx, boxW, boxH, true);
      if (url !== this.maskApplied) {
        this.maskApplied = url;
        const s = this.edgeEl.style;
        s.maskImage = `url(${url})`; s.maskSize = '100% 100%'; s.maskRepeat = 'no-repeat';
        s.webkitMaskImage = `url(${url})`; s.webkitMaskSize = '100% 100%'; s.webkitMaskRepeat = 'no-repeat';
      }
    } else this.dropMask();
    const filterEdge = !!edge && (edge.shape === 'alpha' || blurPx > 0.1 || !!sil);
    if (!filterEdge && !sil) { this.dropFilter(); return; }
    const keyParts = [
      filterEdge && edge ? `E|${edge.shape}|${edge.curve}|${edge.radius}|${edge.top}|${edge.bottom}|${edge.left}|${edge.right}|${Math.round(featherPx)}|${Math.round(blurPx * 2)}|${edge.opacity}|${Math.round(boxW / 8)}x${Math.round(boxH / 8)}|${cssMask}` : 'E-',
      sil ? `S|${sil.style}|${sil.position}|${sil.glow > 0 || sil.style === 'neon' || sil.style === 'feathered'}` : 'S-',
    ];
    const key = keyParts.join('~');
    if (key !== this.filterKey || !this.svgEl) {
      this.dropFilter();
      this.filterKey = key;
      this.filterNo += 1;
      const id = `${this.uid}-${this.filterNo}`;
      const built = this.buildFilter(id, filterEdge ? edge : null, sil, featherPx, blurPx, boxW, boxH);
      this.svgEl = built.svg; this.rings = built.rings;
      this.root.appendChild(this.svgEl);
      this.edgeEl.style.filter = `url(#${id})`;
    }
    if (sil && this.rings) this.animateRings(sil, scale, fx, t);
  }

  private maskApplied = '';
  private dropMask(): void {
    if (!this.maskApplied) return;
    this.maskApplied = '';
    const s = this.edgeEl.style;
    s.maskImage = ''; s.maskSize = ''; s.maskRepeat = ''; s.webkitMaskImage = ''; s.webkitMaskSize = ''; s.webkitMaskRepeat = '';
  }

  private buildFilter(id: string, edge: EdgeSettings | null, sil: BorderSettings | null, featherPx: number, blurPx: number, boxW: number, boxH: number): { svg: SVGSVGElement; rings: Rings | null } {
    const nodes: Element[] = [];
    let last = 'SourceGraphic';
    // When the CSS mask carries the visibility (edge opacity), the filter only mixes in the blur; otherwise it applies it too.
    const applyVisibility = !(edge && edge.shape !== 'alpha' && !sil);
    if (edge) {
      // The mask M: how much of the picture shows (alpha). From a small picture for geometric shapes; from the picture's own alpha for "alpha".
      if (edge.shape === 'alpha') {
        const r = Math.max(0.01, featherPx / 2);
        nodes.push(svg('feMorphology', { in: 'SourceAlpha', operator: 'erode', radius: r.toFixed(2), result: 'er' }), svg('feGaussianBlur', { in: 'er', stdDeviation: (r * 0.6).toFixed(2), result: 'M' }));
      } else {
        nodes.push(svg('feImage', { href: this.maskUrl(edge, featherPx, boxW, boxH, false), x: 0, y: 0, width: '100%', height: '100%', preserveAspectRatio: 'none', result: 'M' }));
      }
      let body = 'SourceGraphic';
      if (blurPx > 0.1) {
        // Blur only inside the band: sharp where M is 1, blurred where it is 0 (never outside the picture's own alpha).
        nodes.push(
          svg('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: blurPx.toFixed(2), result: 'B' }),
          svg('feComposite', { in: 'SourceGraphic', in2: 'M', operator: 'in', result: 'S' }),
          svg('feComposite', { in: 'B', in2: 'M', operator: 'out', result: 'BO' }),
          svg('feComposite', { in: 'BO', in2: 'SourceAlpha', operator: 'in', result: 'BOC' }),
          svg('feMerge', { result: 'mix' }, svg('feMergeNode', { in: 'S' }), svg('feMergeNode', { in: 'BOC' })),
        );
        body = 'mix';
      }
      if (applyVisibility) {
        // How visible the very edge stays: V = opacity + (1 - opacity) * M.
        nodes.push(
          svg('feComponentTransfer', { in: 'M', result: 'V' }, svg('feFuncA', { type: 'linear', slope: (1 - edge.opacity).toFixed(3), intercept: edge.opacity.toFixed(3) })),
          svg('feComposite', { in: body, in2: 'V', operator: 'in', result: 'edgeOut' }),
        );
      } else nodes.push(svg('feOffset', { in: body, dx: 0, dy: 0, result: 'edgeOut' }));
      last = 'edgeOut';
    }
    let rings: Rings | null = null;
    if (sil) { const made = this.buildRings(sil, last); nodes.push(...made.nodes); rings = made.rings; last = 'final'; }
    const filter = svg('filter', { id, x: '-30%', y: '-30%', width: '160%', height: '160%', 'color-interpolation-filters': 'sRGB' }, ...nodes);
    // With an edge only (no outline) the filter region is the element itself, so nothing outside is drawn.
    if (!sil) { filter.setAttribute('x', '0'); filter.setAttribute('y', '0'); filter.setAttribute('width', '1'); filter.setAttribute('height', '1'); }
    const root = svg('svg', { width: 0, height: 0, 'aria-hidden': 'true', class: 'sc-ov__edgesvg' }, filter);
    root.style.position = 'absolute';
    return { svg: root, rings };
  }

  /** The silhouette outline: grow / shrink the picture's alpha, subtract, colour; style-specific movement is set each tick. */
  private buildRings(b: BorderSettings, source: string): { nodes: Element[]; rings: Rings } {
    const r: Rings = { morph: [], floods: [], offsets: [], turbs: [], displace: [], glowBlur: null, glowK: null, ringAlphaFuncs: [] };
    const nodes: Element[] = [];
    const flat = svg('feColorMatrix', { in: source, type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'A' });
    nodes.push(flat);
    const morph = (op: 'dilate' | 'erode', k: number, name: string) => { const m = svg('feMorphology', { in: 'A', operator: op, radius: 1, result: name }); r.morph.push({ el: m, k }); nodes.push(m); };
    // The ring shape R: the region between two grown/shrunk copies of the alpha, by position.
    if (b.position === 'outside') { morph('dilate', 1, 'D'); nodes.push(svg('feComposite', { in: 'D', in2: 'A', operator: 'out', result: 'R' })); }
    else if (b.position === 'inside') { morph('erode', 1, 'E'); nodes.push(svg('feComposite', { in: 'A', in2: 'E', operator: 'out', result: 'R' })); }
    else { morph('dilate', 0.5, 'D'); morph('erode', 0.5, 'E'); nodes.push(svg('feComposite', { in: 'D', in2: 'E', operator: 'out', result: 'R' })); }
    let ring = 'R';
    const style = b.style;
    // Broken outlines: a noise pattern cuts the ring into pieces that drift (dashed, dotted, glitch, HUD).
    if (style === 'dashed' || style === 'dotted' || style === 'glitch' || style === 'hud') {
      const freq = style === 'dotted' ? '0.09 0.09' : style === 'dashed' ? '0.035 0.035' : style === 'hud' ? '0.02 0.02' : '0.05 0.012';
      const th = style === 'dotted' ? 0.62 : style === 'hud' ? 0.45 : 0.5;
      const turb = svg('feTurbulence', { type: 'fractalNoise', baseFrequency: freq, numOctaves: 1, seed: 1, result: 'N' });
      r.turbs.push(turb);
      nodes.push(turb, svg('feColorMatrix', { in: 'N', type: 'matrix', values: `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  14 0 0 0 ${(-14 * th).toFixed(2)}`, result: 'cut' }), svg('feComposite', { in: ring, in2: 'cut', operator: 'in', result: 'Rb' }));
      ring = 'Rb';
    }
    // Wavering outlines: the ring is pushed about by smooth noise (liquid) or sharp noise (electric).
    if (style === 'liquid' || style === 'electric') {
      const turb = svg('feTurbulence', { type: style === 'electric' ? 'turbulence' : 'fractalNoise', baseFrequency: style === 'electric' ? '0.06' : '0.012', numOctaves: style === 'electric' ? 2 : 1, seed: 3, result: 'W' });
      const disp = svg('feDisplacementMap', { in: ring, in2: 'W', scale: 6, xChannelSelector: 'R', yChannelSelector: 'G', result: 'Rd' });
      r.turbs.push(turb); r.displace.push(disp); nodes.push(turb, disp);
      ring = 'Rd';
    }
    const colourRing = (src: string, name: string, role: 'main' | 'second' | 'glow' | 'dark' | 'gold', result: string) => {
      const flood = svg('feFlood', { 'flood-color': '#ffffff', 'flood-opacity': 1, result: name });
      r.floods.push({ el: flood, name: role });
      nodes.push(flood, svg('feComposite', { in: name, in2: src, operator: 'in', result }));
    };
    const parts: string[] = [];
    if (style === 'cyberpunk' || style === 'glitch') {
      // Two copies, one in each colour, pushed apart (steady for cyberpunk, jumping for glitch).
      const offA = svg('feOffset', { in: ring, dx: 2, dy: 0, result: 'oa' }); const offB = svg('feOffset', { in: ring, dx: -2, dy: 0, result: 'ob' });
      r.offsets.push({ el: offA, role: style === 'glitch' ? 'jitter' : 'a' }, { el: offB, role: style === 'glitch' ? 'jitter' : 'b' });
      nodes.push(offA, offB);
      colourRing('oa', 'fa', 'main', 'ca'); colourRing('ob', 'fb', 'second', 'cb');
      parts.push('ca', 'cb');
    } else if (style === 'double' || style === 'gothic') {
      // An outer band and a fine inner line, in two colours with a gap between.
      colourRing(ring, 'fo', style === 'gothic' ? 'dark' : 'main', 'co');
      const inner = svg('feMorphology', { in: 'A', operator: 'erode', radius: 1, result: 'Ei' }); r.morph.push({ el: inner, k: 0.34 });
      const inner2 = svg('feMorphology', { in: 'A', operator: 'erode', radius: 1, result: 'Ei2' }); r.morph.push({ el: inner2, k: 0.68 });
      nodes.push(inner, inner2, svg('feComposite', { in: 'Ei', in2: 'Ei2', operator: 'out', result: 'Rline' }));
      colourRing('Rline', 'fi', style === 'gothic' ? 'gold' : 'second', 'ci');
      parts.push('co', 'ci');
    } else if (style !== 'feathered') {
      colourRing(ring, 'fm', 'main', 'cm');
      parts.push('cm');
    }
    // Glow: the coloured ring blurred, under the ring. The feathered style is only this.
    const glowSource = parts[0] ?? (() => { colourRing(ring, 'fg0', 'glow', 'cg0'); return 'cg0'; })();
    const blur = svg('feGaussianBlur', { in: glowSource, stdDeviation: 4, result: 'gb' });
    const k = svg('feColorMatrix', { in: 'gb', type: 'matrix', values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'gk' });
    r.glowBlur = blur; r.glowK = k;
    nodes.push(blur, k);
    nodes.push(svg('feMerge', { result: 'final' }, svg('feMergeNode', { in: 'gk' }), svg('feMergeNode', { in: source }), ...parts.map((p) => svg('feMergeNode', { in: p }))));
    return { nodes, rings: r };
  }

  private animateRings(b: BorderSettings, scale: number, fx: EdgeBorderFx, t: EdgeBorderTick): void {
    const rings = this.rings!;
    const thick = Math.max(0.5, b.thickness * scale * fx.thickness);
    const alpha = clamp(b.opacity * fx.opacity * b.intensity, 0, 1);
    const colours = styleColour(b.style, b, this.phase, fx.hue);
    const flicker = b.style === 'neon' ? 0.85 + 0.15 * Math.sin(this.phase * 9) : 1;
    for (const m of rings.morph) m.el.setAttribute('radius', Math.max(0.01, thick * m.k).toFixed(2));
    const glowAmount = clamp((b.glow * fx.glow) + (b.style === 'neon' ? 0.7 : 0) + (b.style === 'feathered' ? 0.9 : 0), 0, 2);
    const glowColour = b.glow > 0 || b.style === 'neon' || b.style === 'feathered' ? shiftHue(b.style === 'neon' || b.style === 'feathered' ? b.color : b.glowColor, fx.hue) : colours.main;
    for (const f of rings.floods) {
      const colour = f.name === 'main' ? colours.main : f.name === 'second' ? colours.second : f.name === 'dark' ? shiftHue(lerpColor(b.color, '#000000', 0.85), 0) : f.name === 'gold' ? shiftHue(b.color, fx.hue) : glowColour;
      f.el.setAttribute('flood-color', colour);
      f.el.setAttribute('flood-opacity', (f.name === 'glow' ? 1 : alpha * flicker).toFixed(3));
    }
    if (rings.glowBlur) rings.glowBlur.setAttribute('stdDeviation', Math.max(0.01, (b.glowRadius * scale * fx.glowRadius) / 2).toFixed(2));
    if (rings.glowK) rings.glowK.setAttribute('values', `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${clamp(glowAmount * alpha, 0, 3).toFixed(3)} 0`);
    // Movement: noise seeds step (electric, glitch), noise drifts (liquid), colour offsets jump (glitch) or hold (cyberpunk).
    const step = Math.floor(this.phase * (b.style === 'electric' ? 14 : 9));
    for (const turb of rings.turbs) {
      if (b.style === 'liquid') turb.setAttribute('baseFrequency', `${(0.010 + 0.004 * Math.sin(this.phase * 0.9)).toFixed(4)} ${(0.012 + 0.004 * Math.cos(this.phase * 0.7)).toFixed(4)}`);
      else turb.setAttribute('seed', String(1 + (step % 97)));
    }
    for (const d of rings.displace) d.setAttribute('scale', (thick * (b.style === 'electric' ? 3.2 : 2.2)).toFixed(2));
    for (const o of rings.offsets) {
      const sign = o.role === 'b' ? -1 : 1;
      if (o.role === 'jitter') {
        const s = Math.floor(this.phase * 11);
        o.el.setAttribute('dx', (sign * (hash(s * 2 + 1) - 0.5) * thick * 3).toFixed(2)); o.el.setAttribute('dy', ((hash(s * 2 + 2) - 0.5) * thick * 1.2).toFixed(2));
      } else { o.el.setAttribute('dx', (sign * thick * 0.35).toFixed(2)); o.el.setAttribute('dy', '0'); }
    }
    void t;
  }

  private dropFilter(): void {
    if (this.svgEl) { this.svgEl.remove(); this.svgEl = null; }
    this.rings = null; this.filterKey = '';
    this.edgeEl.style.filter = '';
  }

  // ---------------------------------------------------------------- the canvas border
  private dropCanvas(): void { if (this.canvas) { this.canvas.remove(); this.canvas = null; this.canvasKey = ''; } }

  private drawBorder(item: OverlayItem, b: BorderSettings, edge: EdgeSettings | null, boxW: number, boxH: number, scale: number, fx: EdgeBorderFx, t: EdgeBorderTick): void {
    const thick = Math.max(0.75, b.thickness * scale * fx.thickness);
    const glowPx = b.glow * fx.glow > 0.01 || b.style === 'neon' || b.style === 'feathered' ? Math.max(0, b.glowRadius * scale * fx.glowRadius) : 0;
    const pad = Math.ceil(thick + glowPx * 1.6 + 6);
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'sc-ov__border'; this.canvas.setAttribute('aria-hidden', 'true');
      this.canvas.style.position = 'absolute'; this.canvas.style.pointerEvents = 'none';
      this.root.appendChild(this.canvas);
    }
    const canvas = this.canvas;
    const quality = [30, 24, 15, 10, 0][clamp(t.level, 0, 4)];
    const animated = BORDER_STYLE_INFO[b.style].moves && b.speed * fx.speed > 0.001;
    const frozen = quality === 0;
    // Everything that changes what is drawn but is not the animation clock.
    const key = [b.style, b.position, boxW, boxH, thick.toFixed(1), glowPx.toFixed(1), b.color, b.color2, b.glowColor, b.opacity, b.intensity, (b.glow * fx.glow).toFixed(2), b.radius, edge?.shape, edge?.radius, fx.hue, fx.opacity.toFixed(2), b.blend, pad].join('|');
    const due = t.nowMs - this.lastDraw >= 1000 / Math.max(1, quality);
    if (!t.visible) { canvas.style.visibility = 'hidden'; return; }
    canvas.style.visibility = 'visible';
    if (key === this.canvasKey && (!animated || frozen || !due)) return;
    this.canvasKey = key; this.lastDraw = t.nowMs;
    const cssW = boxW + pad * 2; const cssH = boxH + pad * 2;
    const k = Math.min(1, 1600 / Math.max(cssW, cssH));
    const pw = Math.max(2, Math.round(cssW * k)); const ph = Math.max(2, Math.round(cssH * k));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    canvas.style.left = `${-pad}px`; canvas.style.top = `${-pad}px`; canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`;
    canvas.style.mixBlendMode = BORDER_BLEND_CSS[b.blend];
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(k, 0, 0, k, pad * k, pad * k);
    ctx.clearRect(-pad, -pad, cssW, cssH);
    const round = (edge?.shape === 'circle' || edge?.shape === 'oval') ? 'ellipse' : 'rect';
    const short = Math.min(boxW, boxH);
    const radius = clamp(((b.radius > 0 ? b.radius : edge?.shape === 'rounded' ? edge.radius : 0) / 100) * short, 0, short / 2);
    const shape: Shape = { round: round === 'ellipse' ? (edge?.shape === 'circle' ? 'circle' : 'oval') : 'rect', w: boxW, h: boxH, r: radius };
    // The line is centred on the edge (centre), just inside it (inside) or just outside it (outside).
    const inset = b.position === 'center' ? 0 : b.position === 'inside' ? thick / 2 : -thick / 2;
    const colours = styleColour(b.style, b, this.phase, fx.hue);
    const glow = { px: glowPx, colour: shiftHue(b.style === 'neon' || b.style === 'feathered' ? b.color : b.glowColor, fx.hue), amount: clamp((b.glow * fx.glow) + (b.style === 'neon' ? 0.7 : 0) + (b.style === 'feathered' ? 0.9 : 0), 0, 2) };
    // Every draw starts from a clean state: nothing left over from the style drawn before (dash, caps, shadow, alpha).
    ctx.save();
    ctx.setLineDash([]); ctx.lineCap = 'butt'; ctx.shadowBlur = 0; ctx.shadowColor = 'transparent'; ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = clamp(b.opacity * fx.opacity * b.intensity, 0, 1);
    drawStyle(ctx, b.style, { shape, inset, thick, colours, glow, phase: this.phase, scale: k, b });
    ctx.restore();
    void item;
  }

  private clear(): void { this.dropFilter(); this.dropMask(); this.dropCanvas(); }

  dispose(): void { this.clear(); this.masks.clear(); }
}

// ---------------------------------------------------------------- the fifteen styles on a canvas
type Shape = { round: 'rect' | 'circle' | 'oval'; w: number; h: number; r: number };
type DrawArgs = { shape: Shape; inset: number; thick: number; colours: { main: string; second: string }; glow: { px: number; colour: string; amount: number }; phase: number; scale: number; b: BorderSettings };

function pathOf(ctx: CanvasRenderingContext2D, s: Shape, inset: number): void {
  const x = inset; const y = inset; const w = Math.max(1, s.w - inset * 2); const h = Math.max(1, s.h - inset * 2);
  ctx.beginPath();
  if (s.round === 'rect') { const r = clamp(s.r - inset, 0, Math.min(w, h) / 2); if (r > 0.5) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); }
  else if (s.round === 'circle') { const m = Math.min(w, h) / 2; ctx.ellipse(s.w / 2, s.h / 2, m, m, 0, 0, tau); }
  else ctx.ellipse(s.w / 2, s.h / 2, w / 2, h / 2, 0, 0, tau);
}
const perimeterOf = (s: Shape, inset: number, count: number) => samplePerimeter(s.w, s.h, s.round === 'rect' ? 'rect' : 'ellipse', s.round === 'circle' ? Math.min(s.w, s.h) / 2 : s.r, inset, count);
const lengthOf = (s: Shape, inset: number): number => { const pts = perimeterOf(s, inset, 64); let sum = 0; for (let i = 0; i < pts.length; i += 1) { const a = pts[i]; const b = pts[(i + 1) % pts.length]; sum += Math.hypot(b.x - a.x, b.y - a.y); } return sum; };

function glowOn(ctx: CanvasRenderingContext2D, d: DrawArgs, strength = 1): void {
  if (d.glow.px > 0 && d.glow.amount > 0) { ctx.shadowColor = d.glow.colour; ctx.shadowBlur = d.glow.px * d.scale * Math.min(1.6, 0.6 + d.glow.amount * 0.5) * strength; }
}
const glowOff = (ctx: CanvasRenderingContext2D) => { ctx.shadowBlur = 0; ctx.shadowColor = 'transparent'; };
const sweep = (ctx: CanvasRenderingContext2D, d: DrawArgs, stops: [number, string][], rotateSpeed: number) => {
  const cx = d.shape.w / 2; const cy = d.shape.h / 2; const a = d.phase * rotateSpeed;
  const g = (ctx as CanvasRenderingContext2D & { createConicGradient?: (a: number, x: number, y: number) => CanvasGradient }).createConicGradient?.(a, cx, cy);
  const grad = g ?? ctx.createLinearGradient(0, 0, d.shape.w, d.shape.h);
  for (const [at, colour] of stops) grad.addColorStop(clamp(at, 0, 1), colour);
  return grad;
};

function drawStyle(ctx: CanvasRenderingContext2D, style: BorderStyle, d: DrawArgs): void {
  const { shape, inset, thick, colours, phase } = d;
  ctx.lineWidth = thick; ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
  const stroke = (colour: string | CanvasGradient, width = thick, at = inset) => { pathOf(ctx, shape, at); ctx.lineWidth = width; ctx.strokeStyle = colour; ctx.stroke(); };
  switch (style) {
    case 'solid': glowOn(ctx, d); stroke(colours.main); break;
    case 'double': {
      const band = thick / 3;
      glowOn(ctx, d); stroke(colours.main, band, inset - thick / 3); glowOff(ctx); stroke(colours.second, band, inset + thick / 3);
      break;
    }
    case 'dashed': {
      const dash = Math.max(6, thick * 3);
      ctx.setLineDash([dash, dash * 0.7]); ctx.lineDashOffset = -phase * dash * 2.4; glowOn(ctx, d); stroke(colours.main); ctx.setLineDash([]);
      break;
    }
    case 'dotted': {
      ctx.lineCap = 'round'; const gap = Math.max(5, thick * 2.4); ctx.setLineDash([0.01, gap]); ctx.lineDashOffset = -phase * gap * 3; glowOn(ctx, d); stroke(colours.main, thick * 1.15); ctx.setLineDash([]);
      break;
    }
    case 'neon': {
      // A wide soft tube, a bright core and a hot centre line.
      const flicker = 0.88 + 0.12 * Math.sin(phase * 9) * Math.sin(phase * 2.3 + 1);
      glowOn(ctx, d, 1.2 * flicker); stroke(d.glow.colour, thick, inset); glowOff(ctx);
      stroke(colours.main, thick * 0.55, inset); stroke('#ffffff', Math.max(0.75, thick * 0.22), inset);
      // A brighter stretch of the tube runs round the frame.
      const run = lengthOf(shape, inset);
      ctx.setLineDash([run * 0.14, run * 0.86]); ctx.lineDashOffset = -phase * run * 0.18; ctx.lineCap = 'round';
      glowOn(ctx, d, 1.5); stroke('#ffffff', thick * 0.5, inset); ctx.setLineDash([]); glowOff(ctx);
      break;
    }
    case 'chrome': {
      const grad = sweep(ctx, d, [[0, '#f7fafd'], [0.14, '#7e8794'], [0.3, '#e6ecf3'], [0.46, '#3d4552'], [0.62, '#d9e0e9'], [0.8, '#6d7683'], [1, '#f7fafd']], 0.7);
      glowOn(ctx, d); stroke(grad); glowOff(ctx); stroke('rgba(255,255,255,0.55)', Math.max(0.75, thick * 0.18), inset + thick * 0.2);
      break;
    }
    case 'gradient': {
      const grad = sweep(ctx, d, [[0, d.b.color], [0.5, d.b.color2], [1, d.b.color]], 0.5);
      glowOn(ctx, d); stroke(grad);
      break;
    }
    case 'cyberpunk': {
      const off = thick * 0.45;
      ctx.save(); ctx.translate(-off, 0); ctx.globalAlpha *= 0.85; glowOn(ctx, d, 0.6); stroke(colours.main, thick * 0.6); ctx.restore();
      ctx.save(); ctx.translate(off, 0); ctx.globalAlpha *= 0.85; stroke(colours.second, thick * 0.6); ctx.restore();
      // Cut corners and data blocks that crawl along the top and bottom.
      const n = 14; const len = lengthOf(shape, inset); const blockLen = thick * 3.2;
      ctx.fillStyle = colours.second;
      for (let i = 0; i < n; i += 1) {
        const pts = perimeterOf(shape, inset, 120); const at = Math.floor((((i / n) + phase * 0.05) % 1) * pts.length);
        const p = pts[at]; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.atan2(p.nx, -p.ny)); ctx.fillRect(-blockLen / 2, -thick * 0.9, blockLen, thick * 0.5); ctx.restore();
      }
      void len;
      ctx.fillStyle = '#000'; break;
    }
    case 'glitch': {
      const pts = perimeterOf(shape, inset, 90);
      const slot = Math.floor(phase * 10);
      ctx.lineCap = 'butt'; glowOn(ctx, d, 0.6);
      for (let i = 0; i < pts.length - 1; i += 2) {
        const r = hash(slot * 131 + i); if (r < 0.14) continue;
        const jump = r > 0.82 ? (hash(slot * 17 + i) - 0.5) * thick * 4 : 0; const split = r > 0.9;
        const a = pts[i]; const b = pts[(i + 2) % pts.length];
        for (const [colour, dx] of split ? [[colours.main, -thick * 0.5], [colours.second, thick * 0.5]] as [string, number][] : [[colours.main, 0]] as [string, number][]) {
          ctx.beginPath(); ctx.moveTo(a.x + a.nx * jump + dx, a.y + a.ny * jump); ctx.lineTo(b.x + b.nx * jump + dx, b.y + b.ny * jump); ctx.strokeStyle = colour; ctx.lineWidth = thick; ctx.stroke();
        }
      }
      break;
    }
    case 'electric': {
      const pts = perimeterOf(shape, inset, 140);
      const slot = Math.floor(phase * 14);
      const line = (amp: number, seed: number, width: number, colour: string) => {
        ctx.beginPath();
        pts.forEach((p, i) => { const off = (hash(slot * 977 + seed * 131 + i) - 0.5) * 2 * amp; const x = p.x + p.nx * off; const y = p.y + p.ny * off; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
        ctx.closePath(); ctx.lineWidth = width; ctx.strokeStyle = colour; ctx.stroke();
      };
      glowOn(ctx, d, 1.1); line(thick * 1.1, 1, thick * 0.55, colours.main); glowOff(ctx);
      line(thick * 0.7, 2, Math.max(0.75, thick * 0.3), '#ffffff'); ctx.globalAlpha *= 0.5; line(thick * 1.6, 3, Math.max(0.75, thick * 0.2), colours.second);
      break;
    }
    case 'liquid': {
      const pts = perimeterOf(shape, inset, 160);
      const grad = sweep(ctx, d, [[0, d.b.color], [0.5, d.b.color2], [1, d.b.color]], 0.4);
      ctx.beginPath();
      pts.forEach((p, i) => { const off = Math.sin(p.u * tau * 6 + phase * 1.8) * thick * 0.9 + Math.sin(p.u * tau * 11 - phase * 1.1) * thick * 0.4; const x = p.x + p.nx * off; const y = p.y + p.ny * off; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.closePath(); glowOn(ctx, d); ctx.lineWidth = thick; ctx.strokeStyle = grad; ctx.stroke();
      break;
    }
    case 'holographic': {
      const stops: [number, string][] = []; for (let i = 0; i <= 8; i += 1) stops.push([i / 8, hslToHex(i * 45 + phase * 40, 0.9, 0.66)]);
      const grad = sweep(ctx, d, stops, 0.6);
      glowOn(ctx, d); stroke(grad);
      glowOff(ctx); ctx.globalAlpha *= 0.55 + 0.35 * Math.sin(phase * 2.2); stroke('rgba(255,255,255,0.8)', Math.max(0.75, thick * 0.25), inset);
      break;
    }
    case 'gothic': {
      // A heavy dark band in a deep shade of the colour, with the colour itself as the fine line on top.
      pathOf(ctx, shape, inset); ctx.lineWidth = thick; ctx.strokeStyle = lerpColor(d.b.color, '#000000', 0.85); ctx.stroke();
      glowOn(ctx, d, 0.6); stroke(colours.main, Math.max(0.75, thick * 0.3), inset); glowOff(ctx);
      // A glint travels along the fine line.
      const run = lengthOf(shape, inset);
      ctx.setLineDash([run * 0.08, run * 0.92]); ctx.lineDashOffset = -phase * run * 0.09; ctx.lineCap = 'round';
      stroke('#fff4c8', Math.max(1, thick * 0.4), inset); ctx.setLineDash([]); ctx.lineCap = 'butt';
      // Ornaments at the corners.
      const o = thick * 1.6; const w = shape.w; const h = shape.h;
      const corners: [number, number, number][] = [[0, 0, 1], [w, 0, 2], [w, h, 3], [0, h, 0]];
      ctx.fillStyle = colours.main; ctx.globalAlpha *= 0.9 + 0.1 * Math.sin(phase * 1.2);
      for (const [x, y, q] of corners) { ctx.save(); ctx.translate(x, y); ctx.rotate((q * Math.PI) / 2); ctx.beginPath(); ctx.moveTo(o * 0.2, o * 0.2); ctx.lineTo(o * 1.4, o * 0.2); ctx.lineTo(o * 0.2, o * 1.4); ctx.closePath(); ctx.fill(); ctx.restore(); }
      break;
    }
    case 'hud': {
      const w = shape.w; const h = shape.h; const arm = Math.min(w, h) * 0.16;
      glowOn(ctx, d, 0.7); ctx.lineWidth = Math.max(1, thick * 0.6); ctx.strokeStyle = colours.main; ctx.lineCap = 'square';
      const i = inset + thick * 0.3;
      ctx.beginPath();
      for (const [x, y, sx, sy] of [[i, i, 1, 1], [w - i, i, -1, 1], [w - i, h - i, -1, -1], [i, h - i, 1, -1]] as [number, number, number, number][]) { ctx.moveTo(x, y + sy * arm); ctx.lineTo(x, y); ctx.lineTo(x + sx * arm, y); }
      ctx.stroke(); glowOff(ctx);
      // Tick marks along the sides, and a bar that scans round the frame.
      ctx.lineWidth = Math.max(1, thick * 0.3); ctx.strokeStyle = colours.second; ctx.globalAlpha *= 0.7; ctx.beginPath();
      for (let n = 1; n < 12; n += 1) { const x = (w * n) / 12; ctx.moveTo(x, i); ctx.lineTo(x, i + thick * (n % 3 === 0 ? 1.1 : 0.55)); ctx.moveTo(x, h - i); ctx.lineTo(x, h - i - thick * (n % 3 === 0 ? 1.1 : 0.55)); }
      ctx.stroke(); ctx.globalAlpha *= 1 / 0.7;
      const pts = perimeterOf(shape, inset + thick * 0.3, 200); const head = Math.floor(((phase * 0.12) % 1) * pts.length); ctx.lineWidth = Math.max(1.5, thick * 0.8); ctx.strokeStyle = '#ffffff'; ctx.beginPath();
      for (let n = 0; n < 14; n += 1) { const p = pts[(head - n + pts.length) % pts.length]; if (n === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); }
      ctx.stroke();
      break;
    }
    case 'feathered': {
      // No line: a soft glow just inside the edge, drawn by stroking the edge hard with a big shadow and clipping to the inside.
      // (A blurred wide stroke on the edge, clipped to the inside: the part outside is cut away, the part inside is the glow.)
      ctx.save(); pathOf(ctx, shape, 0); ctx.clip();
      (ctx as CanvasRenderingContext2D & { filter: string }).filter = `blur(${Math.max(1, (d.glow.px * d.scale) / 2).toFixed(1)}px)`;
      pathOf(ctx, shape, 0); ctx.lineWidth = Math.max(2, thick * 0.9); ctx.strokeStyle = d.glow.colour; ctx.stroke();
      ctx.restore();
      break;
    }
  }
}
