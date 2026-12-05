// GLSL for D.3 Signal Corruption. Each body is the inside of `vec4 effect(vec2 uv)`; `top` holds uniforms and helpers.
// Available from the shared header: uTex, src(), guarded(), edgeGuard(), noise(), hash(), luma(), straight(), premul(),
// keepLuma(), uAspect, uSize, uIntensity, uPhase. Effects with memory also get uHistory, uPrevious, uMotion, uFrames,
// uFresh, uNewFrame, and the ring of past frames (uRing0..7, uRingNewest, ringFrame()).
// Rules these follow: nothing here lifts brightness beyond the picture's own, and structure (not exposure) is what changes
// from one moment to the next. Words reserved by GLSL (half, input, output, active, fixed, …) are never used as names.
import type { EffectSource } from './source.ts';

export const CORRUPTION_SOURCES: Record<string, EffectSource> = {
  // Rows slide sideways inside moving bands, colour ghosts to the side, a faint weave crosses everything and the
  // bands carry snow. Nothing is blocky: this is a continuous, analogue kind of damage.
  'cr-interference': {
    top: `uniform float p_bands; uniform float p_tear; uniform float p_snow; uniform float p_ghost; uniform float p_slip;`,
    body: `
  vec4 base = src(uv);
  float t = uPhase;
  float lvl = uIntensity;
  float rowPx = max(1.0, uSize.y / 540.0);
  float row = floor(uv.y * uSize.y / (2.0 * rowPx));
  float k = floor(t * 18.0);
  float mask = 0.0; float push = 0.0; float slipV = 0.0;
  int n = int(clamp(p_bands, 1.0, 12.0) + 0.5);
  for (int i = 0; i < 12; i += 1) {
    if (i >= n) break;
    float fi = float(i);
    float dirn = hash(vec2(fi, 1.3)) > 0.5 ? 1.0 : -1.0;
    float centre = fract(hash(vec2(fi, 3.7)) + t * (0.02 + 0.06 * hash(vec2(fi, 9.1))) * dirn);
    float width = 0.015 + 0.05 * hash(vec2(fi, 5.5));
    float m = 1.0 - smoothstep(width * 0.6, width, abs(uv.y - centre));
    float strength = 0.4 + 0.6 * hash(vec2(fi, 2.2));
    float jitter = hash(vec2(row, k + fi * 31.0)) - 0.5;
    push += m * strength * (jitter * 1.4 + 0.6 * sin(uv.y * 180.0 + t * 25.0 + fi));
    slipV += m * strength * sin(t * 2.1 + fi * 1.9);
    mask = max(mask, m * strength);
  }
  vec2 at = guarded(uv, vec2(push * 0.10 * p_tear * lvl, slipV * 0.03 * p_slip * lvl));
  vec4 c = src(at);
  float gh = 0.012 * p_ghost * lvl * (0.7 + 0.6 * mask);
  c.r = src(guarded(at, vec2(-gh, 0.0))).r;
  c.b = src(guarded(at, vec2(gh * 1.4, 0.0))).b;
  vec3 col = straight(c);
  float weave = sin((uv.x * uAspect * 0.8 + uv.y) * 420.0 + t * 38.0);
  col *= 1.0 - 0.03 * p_snow * lvl * (0.5 + 0.5 * weave);
  float grain = hash(floor(uv * uSize / 2.0) + vec2(k * 7.0, k * 3.0));
  col += (grain - 0.5) * 0.35 * p_snow * lvl * (mask + 0.04);
  return premul(col, c.a);`,
  },

  // Rigid rectangles knocked sideways, columns that repeat their neighbour, tone crushed into bands and a coarse
  // ordered dither. Hard edges everywhere: this is machine damage, not signal damage.
  'cr-industrial': {
    top: `uniform float p_block; uniform float p_shift; uniform float p_levels; uniform float p_dither; uniform float p_dead; uniform float p_rate;
const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);`,
    body: `
  vec2 px = uv * uSize;
  float bs = max(4.0, p_block * uSize.y / 1080.0);
  vec2 cell = floor(px / bs);
  float k = floor(uPhase * p_rate);
  float r = hash(cell + vec2(k * 17.31, k * 3.17));
  float moved = step(1.0 - (0.12 + 0.4 * p_shift) * uIntensity, r);
  vec2 jump = (vec2(hash(cell * 1.7 + k), hash(cell.yx * 2.3 + k + 5.0)) - 0.5) * 2.0;
  jump.y *= 0.35;
  vec2 at = guarded(uv, jump * bs * (1.0 + 6.0 * p_shift) * moved / uSize);
  float colId = floor(px.x / max(2.0, bs * 0.25));
  float stuck = step(hash(vec2(colId, floor(uPhase * 0.8))), p_dead * 0.09 * uIntensity);
  at.x -= stuck * bs * 1.5 * (0.5 + hash(vec2(colId, 2.0))) / uSize.x;
  vec4 c = src(at);
  vec3 rgb = straight(c);
  float levels = mix(256.0, max(2.0, p_levels), clamp(uIntensity * 1.4, 0.0, 1.0));
  float bay = BAYER[int(mod(px.y, 4.0)) * 4 + int(mod(px.x, 4.0))] / 16.0 - 0.5;
  rgb += bay * (2.0 / levels) * p_dither * uIntensity;
  rgb = mix(rgb, floor(rgb * levels + 0.5) / levels, clamp(uIntensity * 1.6, 0.0, 1.0));
  return premul(rgb, c.a);`,
  },

  // Each colour channel follows its own slowly curving current, and the push is strongest on edges, so outlines fray
  // into colour instead of the whole picture splitting the same way (which RGB separation already does).
  'cr-chromatic': {
    top: `uniform float p_distance; uniform float p_flow; uniform float p_edges; uniform float p_spin;`,
    body: `
  vec2 p = uv * vec2(uAspect, 1.0) * p_flow * 2.4;
  float a = uPhase * 0.4 * p_spin;
  float t = uPhase * 0.11;
  float aR = 6.2832 * noise(p + vec2(t, 0.0)) + a;
  float aG = 6.2832 * noise(p * 0.8 + vec2(9.3, t * 1.2)) + a * 1.3 + 2.1;
  float aB = 6.2832 * noise(p * 1.15 + vec2(-t, 17.2)) + a * 0.7 + 4.2;
  vec2 tx = 1.0 / uSize;
  float gx = luma(src(uv + vec2(tx.x * 1.5, 0.0)).rgb) - luma(src(uv - vec2(tx.x * 1.5, 0.0)).rgb);
  float gy = luma(src(uv + vec2(0.0, tx.y * 1.5)).rgb) - luma(src(uv - vec2(0.0, tx.y * 1.5)).rgb);
  float edge = smoothstep(0.02, 0.28, length(vec2(gx, gy)));
  float w = mix(1.0, 0.12 + 0.88 * edge, p_edges);
  float amt = 0.035 * p_distance * uIntensity * w;
  vec2 asp = vec2(1.0 / uAspect, 1.0);
  vec4 base = src(uv);
  float r = src(guarded(uv, vec2(cos(aR), sin(aR)) * asp * amt)).r;
  float g = src(guarded(uv, vec2(cos(aG), sin(aG)) * asp * amt * 0.7)).g;
  float b = src(guarded(uv, vec2(cos(aB), sin(aB)) * asp * amt * 1.15)).b;
  return vec4(r, g, b, base.a);`,
  },

  // Voronoi shards, each sliding and turning on its own, with dark cracks along the seams.
  'cr-fragment': {
    top: `uniform float p_shards; uniform float p_spread; uniform float p_cracks; uniform float p_shuffle; uniform float p_spin; uniform float p_share;`,
    body: `
  vec2 asp = vec2(uAspect, 1.0);
  float cells = p_shards * 0.5;
  vec2 q = uv * asp * cells;
  vec2 g = floor(q);
  float k = floor(uPhase * p_shuffle);
  float best = 9.0; float second = 9.0; vec2 bestId = vec2(0.0); vec2 bestC = vec2(0.0);
  for (int j = -1; j <= 1; j += 1) {
    for (int i = -1; i <= 1; i += 1) {
      vec2 id = g + vec2(float(i), float(j));
      vec2 c = id + 0.15 + 0.7 * vec2(hash(id), hash(id + 7.7));
      float d = length(c - q);
      if (d < best) { second = best; best = d; bestId = id; bestC = c; }
      else if (d < second) { second = d; }
    }
  }
  float moves = step(hash(bestId + k * 1.37 + 2.0), p_share);
  vec2 slide = (vec2(hash(bestId + k * 3.1), hash(bestId + k * 1.7 + 9.2)) - 0.5) * 0.22 * p_spread * uIntensity * moves;
  float ang = (hash(bestId + k * 2.3 + 4.4) - 0.5) * p_spin * uIntensity * moves;
  vec2 centreUv = bestC / (asp * cells);
  vec2 rel = (uv - centreUv) * asp;
  float ca = cos(ang); float sa = sin(ang);
  rel = vec2(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);
  vec2 from = centreUv + rel / asp + slide;
  vec4 c = src(guarded(uv, from - uv));
  float crack = (1.0 - smoothstep(0.0, 0.02 + 0.08 * p_cracks, second - best)) * p_cracks * uIntensity;
  return premul(straight(c) * (1.0 - 0.85 * crack), c.a);`,
  },

  // Each pixel shows a different moment from a short ring of past frames. The shape of the time field decides whether
  // the past moves through the picture as waves, blobs, rings or bands.
  'cr-temporal': {
    // `span` (video frames between stored frames) is used by the pipeline, which fills the ring, not by this shader.
    top: `uniform float p_smear; uniform float p_shape; uniform float p_scale; uniform float p_stutter;`,
    body: `
  vec2 a2 = vec2(uAspect, 1.0);
  float f;
  if (p_shape < 0.5) f = 0.5 + 0.5 * sin((uv.x * uAspect * 1.9 + uv.y * 1.1) * p_scale * 3.1416 + uPhase * 0.8);
  else if (p_shape < 1.5) f = noise(uv * a2 * 2.6 * p_scale + vec2(uPhase * 0.13, uPhase * 0.09));
  else if (p_shape < 2.5) f = 0.5 + 0.5 * sin(length((uv - 0.5) * a2) * 9.0 * p_scale - uPhase * 1.1);
  else f = 0.5 + 0.5 * sin(uv.y * 14.0 * p_scale + uPhase * 0.6);
  f = mix(f, floor(f * 6.0) / 6.0, p_stutter);
  float age = clamp(f, 0.0, 1.0) * 7.0 * p_smear * uIntensity;
  int a0 = int(floor(age));
  float fa = age - floor(age);
  vec4 x = a0 <= 0 ? src(uv) : ringFrame(a0 - 1, uv);
  vec4 y = ringFrame(a0, uv);
  return mix(x, y, fa);`,
  },

  // Blocks of the picture are taken over by a mosaic: cell colour, a grid, readout lines, channels partly swapped and an
  // echo of the last frame. The areas that are taken over swell, spread and let go over each cycle.
  'cr-possession': {
    top: `uniform float p_spread; uniform float p_cell; uniform float p_hold; uniform float p_echo; uniform float p_scan;`,
    body: `
  vec4 base = src(uv);
  vec2 px = uv * uSize;
  float bs = max(6.0, p_cell * uSize.y / 1080.0);
  vec2 cell = floor(px / bs);
  vec2 cuv = (cell + 0.5) * bs / uSize;
  float life = floor(uPhase / p_hold);
  float fr = fract(uPhase / p_hold);
  float field = noise(cell * 0.11 + vec2(life * 3.7, life * 1.9));
  // The swell never falls to nothing: a quarter of the spread is always there, so something is always possessed.
  float taken = step(field, p_spread * uIntensity * (0.3 + 0.7 * sin(fr * 3.1416)) * 1.4);
  float bar = 1.0 - smoothstep(0.0, 0.05, abs(uv.y - fract(uPhase * 0.17)));
  taken = max(taken, step(0.5, bar) * step(0.35, hash(cell + life)) * p_scan * uIntensity);
  if (taken < 0.5) return base;
  vec2 bp = vec2(bs * 0.3) / uSize;
  vec3 avg = (straight(src(cuv)) + straight(src(cuv + vec2(bp.x, 0.0))) + straight(src(cuv - vec2(bp.x, 0.0))) + straight(src(cuv + vec2(0.0, bp.y))) + straight(src(cuv - vec2(0.0, bp.y)))) / 5.0;
  vec3 post = floor(avg * 4.0 + 0.5) / 4.0;
  float jump = floor((hash(cell + life + 3.0) - 0.5) * 6.0);
  vec3 echo = straight(texture(uPrevious, clamp(uv + vec2(jump * bs / uSize.x, 0.0), vec2(0.0005), vec2(0.9995))));
  vec3 col = mix(post, echo, p_echo * 0.55);
  vec2 inCell = fract(px / bs);
  float grid = 1.0 - smoothstep(0.0, 0.09, min(min(inCell.x, 1.0 - inCell.x), min(inCell.y, 1.0 - inCell.y)));
  float readout = 1.0 - smoothstep(0.0, 0.06, abs(inCell.y - 0.5));
  col = keepLuma(col, luma(avg)) * (1.0 - 0.45 * grid) * (1.0 - 0.18 * readout);
  col = mix(col, col.bgr, 0.6);
  return premul(mix(straight(base), col, clamp(uIntensity * 1.2, 0.0, 1.0)), base.a);`,
  },

  // A look-alike of datamoshing: where the picture moves, the old picture is dragged along in whole blocks instead of
  // being replaced, then slowly gives way. It trusts the movement estimate only where the estimate is confident and the
  // movement is within what it can follow; elsewhere, and at cuts, it lets the new picture through.
  'cr-datamosh': {
    top: `uniform float p_hold; uniform float p_push; uniform float p_blocks; uniform float p_refresh; uniform float p_bleed;`,
    body: `
  vec4 now = src(uv);
  if (uFresh > 0.5) return now;
  float bs = max(4.0, p_blocks * uSize.y / 1080.0);
  vec2 bc = (floor(uv * uSize / bs) + 0.5) * bs / uSize;
  vec3 flow = texture(uMotion, bc).xyz;
  float trust = smoothstep(0.3, 0.7, flow.z);
  vec2 motion = (flow.xy - 0.5) * MOTION_RANGE * trust;
  float fast = length(motion * vec2(uAspect, 1.0));
  // Beyond about a twentieth of the height per frame the estimate is no longer reliable: let go, do not guess.
  float safe = 1.0 - smoothstep(0.045, 0.075, fast);
  float moving = smoothstep(0.004, 0.02, fast) * safe;
  // A cut: the picture as a whole has changed, so there is nothing sensible to drag.
  float change = 0.0;
  for (int i = 0; i < 5; i += 1) {
    vec2 s = vec2(0.17 + 0.16 * float(i), 0.2 + 0.15 * float((i * 3) % 5));
    change += distance(texture(uPrevious, s).rgb, src(s).rgb);
  }
  float cut = smoothstep(0.9, 1.6, change);
  float stamp = floor(uPhase * 2.0);
  vec2 creep = (vec2(hash(bc * 91.7 + stamp * 3.1), hash(bc * 37.3 + stamp * 5.3)) - 0.5) * 0.010 * p_hold;
  vec2 from = uv - motion * p_push * safe * uNewFrame + creep * (1.0 - moving);
  vec3 past = texture(uHistory, clamp(from, vec2(0.0005), vec2(0.9995))).rgb;
  float hold = p_hold * uIntensity;
  float keep = pow(mix(0.55 * hold, 0.96 * hold, moving), uFrames);
  keep *= 1.0 - p_bleed * 0.35 * (1.0 - moving);
  keep *= (1.0 - smoothstep(0.9, 1.0, fract(uPhase / p_refresh))) * (1.0 - cut);
  return vec4(mix(now.rgb, past, clamp(keep, 0.0, 0.985)), now.a);`,
  },

  // Strips of the frame rip sideways (or upward) with hard edges, and some of them show the last frame instead.
  'cr-tearing': {
    top: `uniform float p_tears; uniform float p_offset; uniform float p_vertical; uniform float p_rate; uniform float p_edge; uniform float p_lag;`,
    body: `
  float k = floor(uPhase * p_rate);
  float yv = uv.y * p_tears + (noise(vec2(uv.y * 3.1, k * 0.37)) - 0.5) * 1.4;
  float sid = floor(yv);
  float onH = step(hash(vec2(sid, k * 1.31)), 0.55 * uIntensity + 0.1 * p_offset);
  float dirH = (hash(vec2(sid + 3.0, k)) - 0.5) * 2.0;
  vec2 d = vec2(dirH * 0.22 * p_offset * onH * (1.0 - p_vertical * 0.6), 0.0);
  float xv = uv.x * p_tears * 0.6 * uAspect + (noise(vec2(uv.x * 3.7, k * 0.53 + 7.0)) - 0.5) * 1.2;
  float cid = floor(xv);
  float onV = step(hash(vec2(cid, k * 1.77 + 11.0)), 0.55 * uIntensity) * p_vertical;
  float dirV = (hash(vec2(cid + 5.0, k + 2.0)) - 0.5) * 2.0;
  d.y += dirV * 0.2 * p_offset * onV;
  vec2 at = guarded(uv, d);
  vec4 c = src(at);
  float lag = step(hash(vec2(sid + 9.0, k * 2.9)), p_lag) * max(onH, onV);
  c = mix(c, texture(uPrevious, clamp(at, vec2(0.0005), vec2(0.9995))), lag);
  float fy = fract(yv);
  float seam = (1.0 - smoothstep(0.0, 0.03, min(fy, 1.0 - fy))) * onH;
  return premul(straight(c) * (1.0 - 0.5 * p_edge * seam), c.a);`,
  },

  // The picture feeds back into itself. Blocks of the past are knocked sideways, some stay frozen, and each pass wears
  // the past down into banding.
  'cr-glitchfb': {
    top: `uniform float p_persist; uniform float p_glitch; uniform float p_stick; uniform float p_degrade; uniform float p_rate;`,
    body: `
  vec4 now = src(uv);
  if (uFresh > 0.5) return now;
  float k = floor(uPhase * p_rate);
  vec2 g = floor(uv * vec2(uAspect, 1.0) * 12.0);
  float bump = step(hash(g + vec2(k * 13.1, k * 2.7)), p_glitch * 0.3 * uIntensity);
  vec2 off = (vec2(hash(g + k + 1.7), hash(g + k * 3.0 + 9.3)) - 0.5) * vec2(0.16, 0.06) * bump;
  vec3 past = straight(texture(uHistory, clamp(uv + off, vec2(0.0005), vec2(0.9995))));
  float levels = mix(64.0, 7.0, p_degrade);
  past = mix(past, floor(past * levels + 0.5) / levels, p_degrade);
  past = mix(past, past.gbr, clamp(p_degrade * 0.03 * uFrames, 0.0, 1.0));
  float frozen = step(hash(g * 1.31 + floor(uPhase * 0.6)), p_stick * 0.25 * uIntensity);
  float keep = mix(pow(p_persist, uFrames), 0.985, frozen);
  return vec4(mix(now.rgb, past * now.a, clamp(keep * uIntensity, 0.0, 0.985)), now.a);`,
  },

  // A system giving out: smeared rows, split channels, crushed tone, noisy sync. It builds and eases back over a slow
  // cycle, and can only darken or smear: it never lifts the picture above its own brightness.
  'cr-overload': {
    top: `uniform float p_build; uniform float p_period; uniform float p_crush; uniform float p_smear; uniform float p_noise;`,
    body: `
  vec4 base = src(uv);
  float cyc = mix(1.0, 0.5 - 0.5 * cos(6.2832 * uPhase / max(1.0, p_period)), p_build);
  float lvl = clamp(uIntensity * (0.25 + 0.75 * cyc), 0.0, 1.0);
  float row = floor(uv.y * uSize.y / 2.0);
  float k = floor(uPhase * 12.0);
  float jitter = (hash(vec2(row, k)) - 0.5) * lvl * p_noise * 0.03 * step(0.6, hash(vec2(floor(row / 6.0), k * 0.5)));
  vec2 at = guarded(uv, vec2(jitter, 0.0));
  float sep = 0.012 * lvl;
  vec3 col = vec3(src(guarded(at, vec2(-sep, 0.0))).r, src(at).g, src(guarded(at, vec2(sep, 0.0))).b);
  vec3 acc = col; float wsum = 1.0;
  for (int i = 1; i <= 8; i += 1) {
    float w = exp(-float(i) * 0.35);
    acc += src(guarded(at, vec2(-float(i) * 0.006 * lvl * p_smear, 0.0))).rgb * w;
    wsum += w;
  }
  col = mix(col, acc / wsum, clamp(p_smear * lvl * 1.4, 0.0, 1.0));
  float lv = mix(256.0, 4.0, lvl * p_crush);
  col = floor(col * lv + 0.5) / lv;
  col = pow(max(col, vec3(0.0)), vec3(1.0 + lvl * p_crush * 0.8));
  col += (hash(vec2(row, k + 5.0)) - 0.5) * 0.12 * lvl * p_noise * step(0.8, hash(vec2(floor(row / 9.0), k)));
  return premul(clamp(col, 0.0, 1.0), base.a);`,
  },
};
