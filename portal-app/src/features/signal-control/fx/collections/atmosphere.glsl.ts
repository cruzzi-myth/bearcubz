// GLSL for D.5 Atmosphere Studio. Each body is the inside of `vec4 effect(vec2 uv)`; `top` holds uniforms and helpers.
// Available from the shared header: uTex, src(), guarded(), noise(), hash(), luma(), straight(), premul(), keepLuma(),
// uAspect, uSize, uIntensity, uPhase, and (with memory) uHistory, uPrevious, uRelief, uSurface, uFrames, uFresh.
// Rules these follow: intensity 0 is the clean picture (every body ends in a mix against the untouched picture); light that
// is ADDED (rims, caustics, neon, embers, seams) is small and capped, and those effects are marked `brightens` so they
// share the flash limiter; no change of exposure is faster than the slow clocks they run on; names reserved by GLSL
// (smooth, flat, patch, sample, half, input, output, active, filter, fixed, …) are never used.
import type { EffectSource } from './source.ts';

/** Small shared helpers, placed in each filter's `top` (never in a simulation step, which has its own parts of the library). */
const COMMON = `
vec2 h2(vec2 p) { return vec2(hash(p), hash(p + 17.31)); }
vec3 hueTurn(vec3 c, float a) {
  vec3 yiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * c;
  yiq.yz = mat2(cos(a), sin(a), -sin(a), cos(a)) * yiq.yz;
  return mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * yiq;
}
/** Nearest and second-nearest feature of a jittered grid: x = distance to the nearest, y = to the second, zw = the nearest feature's cell id. */
vec4 voronoi(vec2 q, float jitter) {
  vec2 ic = floor(q); vec2 fc = fract(q);
  float d1 = 9.0; float d2 = 9.0; vec2 id = vec2(0.0);
  for (int j = -1; j <= 1; j += 1) for (int i = -1; i <= 1; i += 1) {
    vec2 g = vec2(float(i), float(j));
    vec2 o = 0.5 + (h2(ic + g) - 0.5) * jitter;
    float d = length(g + o - fc);
    if (d < d1) { d2 = d1; d1 = d; id = ic + g; } else if (d < d2) { d2 = d; }
  }
  return vec4(d1, d2, id);
}
`;

const OPTICS = `
vec3 surfaceNormal(vec2 slope, float depth) { return normalize(vec3(-slope * depth, 1.0)); }
float glint(vec3 n) {
  vec3 light = normalize(vec3(-0.45, 0.65, 0.6));
  return pow(max(dot(reflect(-light, n), vec3(0.0, 0.0, 1.0)), 0.0), 28.0);
}
`;

export const ATMOSPHERE_SOURCES: Record<string, EffectSource> = {
  // A thick glassy surface (a slow, strongly damped simulation) that the picture is seen through. Troughs gather colour,
  // crests clear, highlights slide along the swells.
  'at-liquid': {
    top: `uniform float p_depth; uniform float p_layers; uniform float p_scale; uniform float p_swell; uniform float p_ripple; uniform float p_viscosity; uniform vec3 p_tint;
${OPTICS}`,
    body: `
  vec4 base = src(uv);
  vec2 texel = 1.0 / vec2(textureSize(uSurface, 0));
  float right = texture(uSurface, uv + vec2(texel.x, 0.0)).r;
  float left = texture(uSurface, uv - vec2(texel.x, 0.0)).r;
  float up = texture(uSurface, uv + vec2(0.0, texel.y)).r;
  float down = texture(uSurface, uv - vec2(0.0, texel.y)).r;
  vec3 n = surfaceNormal(vec2(right - left, up - down) * 7.0, 0.6 + 2.2 * p_depth);
  vec2 bend = n.xy * (0.05 + 0.2 * p_depth);
  vec3 col = straight(src(guarded(uv, bend)));
  float h = texture(uSurface, uv).r;
  // The tint colours the glass itself: troughs take it up, crests keep a trace of it, and the highlights carry it.
  col = mix(col, col * (0.35 + 0.9 * p_tint), clamp(-h * 2.2, 0.0, 0.65));
  col = mix(col, col * (0.8 + 0.3 * p_tint), 0.45);
  col += p_tint * glint(n) * smoothstep(0.01, 0.15, 1.0 - n.z) * 0.4;
  return premul(mix(straight(base), clamp(col, 0.0, 1.0), uIntensity), base.a);`,
    surface: `
  vec2 texel = 1.0 / vec2(textureSize(uSurface, 0));
  vec2 s = texture(uSurface, vUv).rg;
  float around = (texture(uSurface, vUv + vec2(texel.x, 0.0)).r + texture(uSurface, vUv - vec2(texel.x, 0.0)).r
    + texture(uSurface, vUv + vec2(0.0, texel.y)).r + texture(uSurface, vUv - vec2(0.0, texel.y)).r) * 0.25;
  float velocity = (s.g + (around - s.r) * 0.55) * mix(0.988, 0.9, p_viscosity);
  float level = (s.r + velocity) * 0.997;
  vec2 p = vUv * vec2(uAspect, 1.0);
  for (int i = 0; i < 4; i += 1) {
    if (float(i) >= p_layers) break;
    float fi = float(i);
    vec2 centre = vec2(uAspect * (0.5 + 0.42 * sin(uPhase * (0.21 + 0.07 * fi) + fi * 2.1)), 0.5 + 0.38 * cos(uPhase * (0.17 + 0.05 * fi) + fi * 1.3));
    velocity += exp(-dot(p - centre, p - centre) * (14.0 / (p_scale * p_scale))) * p_swell * 0.0042 * sin(uPhase * (0.9 + 0.2 * fi) + fi);
  }
  velocity += (noise(p * 30.0 + vec2(uPhase * 3.0, -uPhase * 2.5)) - 0.5) * p_ripple * 0.004;
  outColor = vec4(clamp(level, -1.5, 1.5), clamp(velocity, -0.5, 0.5), 0.0, 1.0);`,
  },

  // Mirror metal: surface directions come from the picture's own large shapes (and a little fine detail) and reflect a
  // made-up environment of sky, horizon bands and one sun, so shapes stay readable as bends in the reflection.
  'at-chrome': {
    top: `uniform float p_melt; uniform float p_detail; uniform float p_bands; uniform float p_keep; uniform float p_rotation; uniform vec3 p_metal;`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 rt = 1.0 / vec2(textureSize(uRelief, 0));
  vec2 grad = vec2(texture(uRelief, uv + vec2(rt.x * 2.0, 0.0)).r - texture(uRelief, uv - vec2(rt.x * 2.0, 0.0)).r,
                   texture(uRelief, uv + vec2(0.0, rt.y * 2.0)).r - texture(uRelief, uv - vec2(0.0, rt.y * 2.0)).r);
  float e = 1.5 / uSize.y;
  vec2 fine = vec2(luma(straight(src(uv + vec2(e, 0.0)))) - luma(straight(src(uv - vec2(e, 0.0)))),
                   luma(straight(src(uv + vec2(0.0, e)))) - luma(straight(src(uv - vec2(0.0, e)))));
  vec3 n = normalize(vec3(-(grad * (6.0 + 22.0 * p_melt) + fine * 2.5 * p_detail), 1.0));
  vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
  float a = atan(r.y, r.x) + uPhase * (0.05 + 0.5 * p_rotation);
  float el = r.z;
  float band = 0.5 + 0.5 * sin(a * p_bands + el * 3.0);
  vec3 sky = mix(vec3(0.06, 0.08, 0.14), vec3(0.72, 0.82, 0.98), pow(max(el, 0.0), 0.6));
  vec3 ground = mix(vec3(0.02, 0.02, 0.03), vec3(0.5, 0.44, 0.38), band * 0.75);
  vec3 env = mix(ground, sky, smoothstep(-0.25, 0.25, el));
  float tt = uPhase * 0.12;
  env += vec3(1.0, 0.95, 0.85) * pow(max(dot(r, normalize(vec3(cos(tt), sin(tt) * 0.6, 0.75))), 0.0), 36.0) * 0.5;
  vec3 metal = clamp(env * p_metal * 0.9, 0.0, 1.0);
  vec3 col = mix(metal, metal * (0.55 + 0.9 * luma(b0)), p_keep * 0.7);
  col = mix(col, b0, p_keep * 0.35);
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // The picture's contours are painted back through a warped, slowly turning feedback, in a travelling palette, so every
  // outline breathes outward in repeating echoes. Persistence is capped so it can never freeze or build up.
  'at-acid': {
    top: `uniform float p_folds; uniform float p_warp; uniform float p_spacing; uniform float p_persist; uniform float p_cycle; uniform float p_edge;
${COMMON}`,
    body: `
  vec4 now = src(uv);
  if (uFresh > 0.5) return now;
  vec3 n0 = straight(now);
  vec2 p = uv * vec2(uAspect, 1.0);
  float e = 1.3 / uSize.y;
  float gx = luma(straight(src(uv + vec2(e, 0.0)))) - luma(straight(src(uv - vec2(e, 0.0))));
  float gy = luma(straight(src(uv + vec2(0.0, e)))) - luma(straight(src(uv - vec2(0.0, e))));
  float edge = clamp(length(vec2(gx, gy)) * 7.0, 0.0, 1.0);
  vec2 field = vec2(noise(p * (1.5 + p_folds) + uPhase * 0.2), noise(p * (1.5 + p_folds) - uPhase * 0.17 + 9.0)) - 0.5;
  vec2 c = (uv - 0.5) * vec2(uAspect, 1.0);
  float turn = radians(1.4) * p_warp * uFrames * (0.5 + noise(p * p_spacing + 3.0));
  c = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * c * (1.0 - 0.0035 * p_folds * p_warp * uFrames);
  vec2 from = c / vec2(uAspect, 1.0) + 0.5 + field * 0.011 * p_warp * uFrames;
  vec3 past = texture(uHistory, clamp(from, vec2(0.0005), vec2(0.9995))).rgb;
  past = clamp(hueTurn(past, 0.1 * p_cycle * uFrames), 0.0, 1.0);
  vec3 palette = 0.5 + 0.5 * cos(6.2832 * (vec3(0.0, 0.33, 0.67) + luma(n0) * p_spacing * 0.35 + uPhase * p_cycle * 0.12 + length(c) * 0.6));
  vec3 laid = mix(n0, palette, edge * p_edge * 0.85);
  float keep = pow(p_persist, uFrames) * 0.93;
  vec3 col = mix(laid, past, keep * clamp(uIntensity, 0.0, 1.0));
  return premul(clamp(col, 0.0, 1.0), now.a);`,
  },

  // Submerged: layers sway at different rates, red is absorbed before blue as depth grows, a net of caustic light drifts
  // across everything and bubbles rise.
  'at-underwater': {
    top: `uniform float p_depth; uniform float p_layers; uniform float p_current; uniform float p_caustics; uniform float p_bubbles; uniform float p_clarity; uniform vec3 p_water;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = uv * vec2(uAspect, 1.0);
  float t = uPhase;
  float l0 = luma(b0);
  vec2 off = vec2(0.0);
  for (int i = 0; i < 3; i += 1) {
    if (float(i) >= p_layers) break;
    float fi = float(i);
    float w = 0.5 + 0.5 * fi;
    off += vec2(sin(p.y * (4.0 + 3.0 * fi) + t * (0.8 + 0.3 * fi) + fi * 1.7), cos(p.x * (3.0 + 2.0 * fi) - t * (0.6 + 0.25 * fi))) * 0.0048 * w;
  }
  off *= p_current * (0.6 + 0.8 * (1.0 - l0 * 0.5));
  vec3 col = straight(src(guarded(uv, off)));
  float column = (1.0 - uv.y * 0.55) * p_depth;
  col *= exp(-column * vec3(2.4, 0.85, 0.32) * 1.5);
  col = mix(col, p_water * (0.25 + 0.5 * luma(col)), (1.0 - p_clarity) * column * 0.55);
  vec2 q = p * 5.0 + vec2(sin(t * 0.3 + p.y * 2.0), cos(t * 0.27 + p.x * 2.0)) * 0.7;
  float c1 = abs(sin(q.x + sin(q.y * 1.3 + t * 0.5)));
  float c2 = abs(sin(q.y * 1.1 + sin(q.x * 0.9 - t * 0.4)));
  float net = pow(1.0 - min(c1, c2), 9.0);
  col += vec3(0.62, 0.92, 1.0) * net * p_caustics * 0.26 * smoothstep(0.05, 1.0, uv.y);
  float ring = 0.0;
  for (int k = 0; k < 2; k += 1) {
    float fk = float(k);
    vec2 g = p * vec2(7.0 + 5.0 * fk, 4.0 + 2.0 * fk);
    g.y -= t * (0.35 + 0.2 * fk);
    vec2 id = floor(g); vec2 f = fract(g);
    if (hash(id + fk * 7.0) > p_bubbles * 0.6) continue;
    vec2 centre = 0.25 + 0.5 * h2(id + 3.0 + fk);
    float d = length(f - centre);
    float r = 0.07 + 0.08 * hash(id + 9.0);
    ring += smoothstep(0.02, 0.0, abs(d - r)) * 0.6 + smoothstep(r, r * 0.4, d) * 0.08;
  }
  col += vec3(0.8, 0.95, 1.0) * ring * 0.45;
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // The display fetches tiles from the wrong addresses in a regular stride (a diagonal shuffle, not random knocks), loses
  // colour depth to ordered dither, smears bright rows and tears the scan.
  'at-overloaded': {
    top: `uniform float p_stress; uniform float p_tile; uniform float p_stride; uniform float p_damage; uniform float p_bits; uniform float p_smear; uniform float p_rate;
${COMMON}
const float BAYER4[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 px = uv * uSize;
  float ts = max(6.0, p_tile * uSize.y / 1080.0);
  vec2 cell = floor(px / ts);
  vec2 cells = max(floor(uSize / ts), vec2(1.0));
  float k = floor(uPhase * p_rate);
  float stress = clamp(p_stress * (0.4 + 0.6 * uIntensity), 0.0, 1.0);
  float hit = step(1.0 - p_damage * stress, hash(cell + vec2(k * 13.1, k * 7.7)));
  float total = cells.x * cells.y;
  float idx = cell.y * cells.x + cell.x;
  float wrong = mod(idx * p_stride + k * 3.0, total);
  vec2 wc = vec2(mod(wrong, cells.x), floor(wrong / cells.x));
  vec2 at = (wc + fract(px / ts)) * ts / uSize;
  vec3 col = mix(b0, straight(src(clamp(at, vec2(0.002), vec2(0.998)))), hit);
  vec2 d4 = mod(floor(px), 4.0);
  float b = BAYER4[int(d4.y) * 4 + int(d4.x)] / 16.0 - 0.5;
  float steps = max(p_bits - 1.0, 1.0);
  vec3 crushed = floor(col * steps + 0.5 + b * 0.9) / steps;
  col = mix(col, crushed, clamp(hit + stress * 0.35, 0.0, 1.0));
  float row = floor(px.y / 3.0);
  float smearRow = step(1.0 - p_smear * stress * 0.5, hash(vec2(row, k + 3.0)));
  float lum = luma(col);
  col = mix(col, straight(src(guarded(uv, vec2(-0.09 * p_smear * stress, 0.0)))), smearRow * smoothstep(0.25, 0.7, lum) * 0.75);
  float band = step(0.94, hash(vec2(floor(uv.y * 14.0), k + 11.0))) * stress;
  col = mix(col, straight(src(guarded(uv, vec2((hash(vec2(k, 5.0)) - 0.5) * 0.1 * stress, 0.0)))), band);
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // A presence grows from seeded points, eroding the picture into irregular cells that take the colour of their centre;
  // outlines of the previous picture linger as ghosts, then the whole thing withdraws and begins again elsewhere.
  'at-possession': {
    top: `uniform float p_origins; uniform float p_spread; uniform float p_cell; uniform float p_branch; uniform float p_ghost; uniform float p_cycle; uniform vec3 p_glow;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = uv * vec2(uAspect, 1.0);
  float cyc = uPhase / p_cycle;
  float round_ = floor(cyc);
  float x = fract(cyc);
  float grow = sin(x * 3.14159);
  grow = grow * grow * (3.0 - 2.0 * grow);
  float reach = grow * (0.15 + 1.0 * p_spread);
  float dmin = 9.0;
  int count = int(clamp(p_origins, 1.0, 8.0) + 0.5);
  for (int i = 0; i < 8; i += 1) {
    if (i >= count) break;
    float fi = float(i);
    vec2 o = vec2(hash(vec2(fi, round_)) * uAspect, hash(vec2(fi + 7.7, round_ + 2.0)));
    float d = length(p - o) + (noise(p * (3.0 + 7.0 * p_branch) + fi * 5.0) - 0.5) * 0.4 * p_branch;
    dmin = min(dmin, d);
  }
  float inside = 1.0 - smoothstep(reach - 0.035, reach + 0.035, dmin);
  float cellSize = max(6.0, p_cell) / 1080.0;
  vec4 v = voronoi(p / cellSize, 0.9);
  vec2 centre = (v.zw + 0.5) * cellSize;
  vec3 cellCol = straight(src(clamp(centre / vec2(uAspect, 1.0), vec2(0.002), vec2(0.998))));
  float seam = 1.0 - smoothstep(0.0, 0.09, v.y - v.x);
  vec3 eaten = mix(cellCol, cellCol * 0.35, seam * 0.8);
  vec3 col = mix(b0, eaten, inside);
  float e = 1.5 / uSize.y;
  float pg = length(vec2(luma(texture(uPrevious, uv + vec2(e, 0.0)).rgb) - luma(texture(uPrevious, uv - vec2(e, 0.0)).rgb),
                         luma(texture(uPrevious, uv + vec2(0.0, e)).rgb) - luma(texture(uPrevious, uv - vec2(0.0, e)).rgb)));
  float cg = length(vec2(luma(straight(src(uv + vec2(e, 0.0)))) - luma(straight(src(uv - vec2(e, 0.0)))),
                         luma(straight(src(uv + vec2(0.0, e)))) - luma(straight(src(uv - vec2(0.0, e))))));
  float ghost = clamp((pg - cg) * 8.0, 0.0, 1.0) * smoothstep(reach + 0.3, reach - 0.1, dmin);
  col += p_glow * ghost * p_ghost * 0.5;
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // Night rain on a window: drops that run, trails that clear the fog, the picture refracted through every drop, and a
  // coloured glow along its edges.
  'at-neotokyo': {
    top: `uniform float p_wet; uniform float p_size; uniform float p_drops; uniform float p_neon; uniform float p_fog; uniform vec3 p_neonA; uniform vec3 p_neonB;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = uv * vec2(uAspect, 1.0);
  float t = uPhase;
  vec2 refr = vec2(0.0);
  float clearing = 0.0;
  for (int l = 0; l < 2; l += 1) {
    float fl = float(l);
    vec2 q = p * (5.0 / p_size) * (1.0 + 0.8 * fl) + vec2(fl * 7.3, 0.0);
    vec2 id = floor(q); vec2 f = fract(q);
    if (hash(id + fl * 13.0) > p_drops) continue;
    float speed = 0.1 + 0.25 * hash(id + 3.1);
    float cy = 1.0 - fract(hash(id + 9.0) + t * speed);
    float cx = 0.5 + (hash(id + 5.0) - 0.5) * 0.5 + 0.08 * sin(t * 1.3 + id.x);
    vec2 d = f - vec2(cx, cy);
    float r = 0.16 + 0.07 * hash(id + 1.7);
    float lens = smoothstep(r, r * 0.55, length(d * vec2(1.0, 0.8)));
    refr += -d * lens * 0.5;
    float run = smoothstep(0.045, 0.0, abs(f.x - cx - 0.02 * sin(f.y * 17.0 + id.y))) * step(cy, f.y) * smoothstep(0.0, 0.7, 1.0 - (f.y - cy));
    refr.x += run * 0.012 * sin(f.y * 30.0);
    clearing = max(clearing, max(lens, run));
  }
  vec2 at = guarded(uv, refr * 0.06 * p_wet);
  float blurR = 0.007 * p_fog * (1.0 - clearing);
  vec3 col = straight(src(at));
  if (blurR > 0.0005) {
    col = 0.4 * col + 0.15 * (straight(src(guarded(at, vec2(blurR, 0.0)))) + straight(src(guarded(at, vec2(-blurR, 0.0)))) + straight(src(guarded(at, vec2(0.0, blurR)))) + straight(src(guarded(at, vec2(0.0, -blurR)))));
  }
  col = mix(col, col * 0.7 + 0.05, p_fog * 0.4 * (1.0 - clearing));
  float e = 1.6 / uSize.y;
  float gx = luma(straight(src(uv + vec2(e, 0.0)))) - luma(straight(src(uv - vec2(e, 0.0))));
  float gy = luma(straight(src(uv + vec2(0.0, e)))) - luma(straight(src(uv - vec2(0.0, e))));
  float edge = clamp(length(vec2(gx, gy)) * 8.0, 0.0, 1.0);
  vec3 neon = mix(p_neonA, p_neonB, smoothstep(0.2, 0.8, noise(p * 1.7 + vec2(0.0, t * 0.05)) * 0.6 + uv.x * 0.5));
  col += neon * edge * p_neon * 0.38;
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // A moving dark painting: strokes follow the forms, masses are flattened into a few tones, hatching deepens the
  // shadows, mist lies in layers and a few embers drift up.
  'at-darkfantasy': {
    top: `uniform float p_brush; uniform float p_strokes; uniform float p_mist; uniform float p_embers; uniform float p_dark; uniform vec3 p_palette;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = uv * vec2(uAspect, 1.0);
  float step_ = 2.2 * p_brush / uSize.y;
  float gx = luma(straight(src(uv + vec2(step_, 0.0)))) - luma(straight(src(uv - vec2(step_, 0.0))));
  float gy = luma(straight(src(uv + vec2(0.0, step_)))) - luma(straight(src(uv - vec2(0.0, step_))));
  vec2 g = vec2(gx, gy);
  float mag = length(g);
  vec2 along = mag > 0.003 ? normalize(vec2(-g.y, g.x)) : vec2(0.7071, 0.7071);
  vec3 acc = vec3(0.0);
  // The brush wanders: a slow wobble of every stroke keeps the painting alive even when the footage holds still.
  float wobble = 1.0 + 0.9 * (noise(p * 6.0 + vec2(uPhase * 0.35, -uPhase * 0.3)) - 0.5);
  for (int i = -3; i <= 3; i += 1) acc += straight(src(guarded(uv, along * float(i) * step_ * 1.1 * wobble)));
  vec3 painted = acc / 7.0;
  float lm = luma(painted);
  float tone = floor(lm * 5.0 + 0.5) / 5.0;
  painted = mix(painted, painted * (tone + 0.04) / (lm + 0.04), 0.6);
  float dirn = dot(uv * uSize, vec2(-along.y, along.x));
  float hatch = 0.5 + 0.5 * sin(dirn * (0.9 / max(p_brush, 0.5)) + noise(p * 14.0 + vec2(0.0, uPhase * 0.25)) * 3.0 + uPhase * 0.4);
  painted *= 1.0 - 0.5 * p_strokes * smoothstep(0.4, 0.9, hatch) * (1.0 - lm) * smoothstep(0.0, 0.05, mag + 0.02);
  vec3 grade = mix(painted, painted * p_palette * 1.35, 0.4);
  vec3 col = grade * (1.0 - 0.5 * p_dark);
  float mistA = noise(p * vec2(1.3, 2.2) + vec2(uPhase * 0.09, uPhase * 0.02));
  float mistB = noise(p * vec2(2.6, 3.8) + vec2(-uPhase * 0.14, 4.0));
  float mist = (mistA * 0.6 + mistB * 0.4) * smoothstep(0.9, 0.0, uv.y + 0.3);
  col = mix(col, vec3(0.22, 0.24, 0.27) * (0.5 + p_dark * 0.3) + col * 0.4, mist * p_mist * 0.6);
  float ember = 0.0;
  vec2 eq = p * vec2(9.0, 5.0); eq.y -= uPhase * 0.4;
  vec2 eid = floor(eq); vec2 ef = fract(eq);
  if (hash(eid + 4.0) < p_embers * 0.45) {
    vec2 c = 0.2 + 0.6 * h2(eid + 1.3); c.x += 0.15 * sin(uPhase * 1.1 + eid.y);
    ember = smoothstep(0.1, 0.0, length(ef - c)) * (0.55 + 0.45 * sin(uPhase * 2.3 + hash(eid) * 30.0));
  }
  col += vec3(1.0, 0.5, 0.18) * ember * 0.4;
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // A heat-camera look: brightness becomes a false-colour ramp cut into contour bands; hot areas shimmer and leave a
  // fading trail. It is a style only, and says so.
  'at-thermal': {
    top: `uniform float p_ramp; uniform float p_bands; uniform float p_contour; uniform float p_trail; uniform float p_shimmer; uniform float p_range;
${COMMON}
vec3 ramp(float h, int mode) {
  if (mode == 1) { vec3 k = abs(fract(vec3(0.66, 0.33, 0.0) - h * 0.7) * 6.0 - 3.0) - 1.0; return clamp(k, 0.0, 1.0) * (0.25 + 0.75 * smoothstep(0.0, 0.2, h)); }
  if (mode == 2) return mix(mix(mix(vec3(0.0, 0.0, 0.05), vec3(0.05, 0.15, 0.6), smoothstep(0.0, 0.35, h)), vec3(0.1, 0.75, 0.95), smoothstep(0.3, 0.7, h)), vec3(1.0), smoothstep(0.7, 1.0, h));
  if (mode == 3) return mix(mix(mix(vec3(0.0, 0.0, 0.04), vec3(0.3, 0.05, 0.6), smoothstep(0.0, 0.35, h)), vec3(0.95, 0.15, 0.7), smoothstep(0.3, 0.7, h)), vec3(1.0, 0.85, 0.95), smoothstep(0.7, 1.0, h));
  return mix(mix(mix(mix(vec3(0.0, 0.0, 0.03), vec3(0.35, 0.0, 0.5), smoothstep(0.0, 0.25, h)), vec3(0.85, 0.1, 0.15), smoothstep(0.2, 0.5, h)), vec3(1.0, 0.6, 0.05), smoothstep(0.45, 0.75, h)), vec3(1.0, 0.97, 0.75), smoothstep(0.72, 1.0, h));
}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = uv * vec2(uAspect, 1.0);
  float lh = luma(b0);
  vec2 off = (vec2(noise(p * 14.0 + vec2(0.0, uPhase * 2.5)), noise(p * 14.0 + vec2(uPhase * 2.0, 5.0))) - 0.5) * 0.011 * p_shimmer * lh;
  vec3 c = straight(src(guarded(uv, off)));
  float heat = clamp(pow(luma(c), mix(1.5, 0.7, p_range)), 0.0, 1.0);
  float bandPos = fract(heat * p_bands);
  float line = smoothstep(0.0, 0.07, bandPos) * smoothstep(1.0, 0.93, bandPos);
  vec3 col = ramp(heat, int(p_ramp + 0.5)) * (1.0 - p_contour * 0.55 * (1.0 - line));
  if (uFresh < 0.5) col = max(col, texture(uHistory, uv).rgb * pow(p_trail, uFrames));
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // Cut glass: the view is divided into irregular facets, each bending the picture its own way and splitting the light
  // into a spectrum by its own amount, with a thin spectral edge. Nothing is mirrored.
  'at-prism': {
    top: `uniform float p_bend; uniform float p_facets; uniform float p_size; uniform float p_dispersion; uniform float p_edge; uniform float p_turn;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  float a = uPhase * 0.08 * p_turn;
  p = mat2(cos(a), sin(a), -sin(a), cos(a)) * p;
  vec4 v = voronoi(p * p_facets * 0.6 + 40.0, 0.15 + 0.85 * p_size);
  vec2 id = v.zw;
  vec2 normal = (h2(id + 3.7) - 0.5) * 2.0;
  float spread = 0.4 + 0.9 * hash(id + 11.0);
  vec2 shift = normal * p_bend * 0.045 / vec2(uAspect, 1.0);
  vec2 disp = normal * p_dispersion * spread * 0.016 / vec2(uAspect, 1.0);
  vec3 col;
  col.r = src(guarded(uv, shift + disp)).r / max(base.a, 0.001);
  col.g = src(guarded(uv, shift)).g / max(base.a, 0.001);
  col.b = src(guarded(uv, shift - disp)).b / max(base.a, 0.001);
  col = clamp(col, 0.0, 1.0);
  col *= 1.0 - 0.08 * p_bend * hash(id + 5.0);
  float seam = 1.0 - smoothstep(0.0, 0.075, v.y - v.x);
  vec3 spectrum = 0.5 + 0.5 * cos(6.2832 * (vec3(0.0, 0.33, 0.67) + atan(normal.y, normal.x) / 6.2832 + hash(id) * 0.3));
  col += spectrum * seam * p_edge * 0.28;
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // A dark mass drifts through the scene. Light from behind it is bent into arcs around it (nothing is mirrored or
  // zoomed: each point is looked up at a place that depends on its distance from the mass), a bright rim circles it and
  // dust orbits faster the closer it is.
  'at-blackhole': {
    top: `uniform float p_mass; uniform float p_radius; uniform float p_path; uniform float p_dust; uniform float p_rim; uniform vec3 p_rimColour;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  vec2 centre = vec2(sin(uPhase * 0.23) * 0.45 * uAspect, cos(uPhase * 0.17) * 0.3) * p_path;
  vec2 d = p - centre;
  float r = length(d);
  float rs = p_radius;
  float bend = clamp(p_mass * uIntensity * 1.6, 0.0, 1.0);
  float pull = clamp(bend * rs * rs / (r * r + rs * rs * 0.2), 0.0, 0.93);
  vec2 q = centre + d * (1.0 - pull);
  vec3 col = straight(src(clamp(q / vec2(uAspect, 1.0) + 0.5, vec2(0.002), vec2(0.998))));
  float horizon = rs * mix(0.25, 0.55, p_mass);
  float hole = (1.0 - smoothstep(horizon, horizon * 1.18, r)) * clamp(uIntensity * 1.5, 0.0, 1.0);
  col *= 1.0 - hole;
  float ang = atan(d.y, d.x);
  float spin = uPhase * (0.9 + 0.5 * p_mass);
  float rim = exp(-pow((r - horizon * 1.35) / (rs * 0.09), 2.0)) * (0.55 + 0.45 * noise(vec2(ang * 3.0 + spin, r * 25.0)));
  col += p_rimColour * rim * p_rim * 0.55 * uIntensity;
  float dust = 0.0;
  for (int k = 0; k < 2; k += 1) {
    float fk = float(k);
    float rr = rs * (1.5 + 0.9 * fk);
    float orbit = spin * (1.4 - 0.5 * fk) * (rs / max(r, rs * 0.5));
    float stuff = noise(vec2((ang + orbit) * 7.0 + fk * 9.0, r * 45.0 + fk * 3.0));
    dust += smoothstep(0.72, 0.95, stuff) * exp(-pow((r - rr) / (rs * 0.55), 2.0));
  }
  col += p_rimColour * dust * p_dust * 0.22 * uIntensity;
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },

  // The picture becomes a living ivory and porcelain material. Thin gold seams (the borders of an irregular cell network)
  // and long white strands move with one slow wave field, and amber light travels along the seams. No lettering, faces
  // or emblems: the seams are cell borders, never glyphs, and no reference image is used as a texture.
  'at-mythraxian': {
    top: `uniform float p_porcelain; uniform float p_seams; uniform float p_strands; uniform float p_amber; uniform float p_travel; uniform float p_keep; uniform float p_flow;
${COMMON}`,
    body: `
  vec4 base = src(uv);
  vec3 b0 = straight(base);
  float L = luma(b0);
  vec2 p = uv * vec2(uAspect, 1.0);
  vec2 w = vec2(noise(p * 1.3 + vec2(uPhase * 0.05, 0.0)), noise(p * 1.3 + vec2(4.2, -uPhase * 0.04))) - 0.5;
  vec2 pw = p + w * 0.4 * p_flow;
  vec3 tone = mix(vec3(0.9, 0.93, 0.95), vec3(0.94, 0.89, 0.77), p_porcelain);
  vec3 shade = vec3(0.2, 0.22, 0.26);
  vec3 material = mix(shade, tone, smoothstep(0.02, 0.95, L));
  vec4 v = voronoi(pw * (3.5 * p_seams) + 11.0, 0.95);
  float seam = 1.0 - smoothstep(0.0, 0.06, v.y - v.x);
  float turn = (noise(p * 0.8 + 3.0) - 0.5) * 2.5 * p_flow;
  vec2 sp = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * pw;
  float s = noise(vec2(sp.x * 1.6 + uPhase * 0.03, sp.y * (6.0 + 22.0 * p_strands)));
  float ridge = 1.0 - abs(2.0 * s - 1.0);
  float strand = pow(ridge, 16.0) * smoothstep(0.35, 0.7, noise(sp * 1.1 + 7.0)) * p_strands;
  float run = 0.5 + 0.5 * sin(dot(pw, vec2(1.0, 0.6)) * 6.0 + hash(v.zw) * 6.28 - uPhase * (0.5 + 2.2 * p_travel));
  float amber = seam * smoothstep(0.55, 1.0, run);
  vec3 gold = vec3(0.86, 0.66, 0.28);
  vec3 col = material;
  col = mix(col, gold, seam * 0.75);
  col += vec3(1.0, 0.6, 0.16) * amber * p_amber * 0.42;
  col = mix(col, vec3(1.0, 0.99, 0.95), clamp(strand, 0.0, 1.0) * 0.6);
  col *= mix(1.0, 0.5 + L, p_keep * 0.8);
  col = mix(col, b0, p_keep * 0.25);
  return premul(mix(b0, clamp(col, 0.0, 1.0), uIntensity), base.a);`,
  },
};
