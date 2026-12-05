// GLSL for the built-in effects. Everything works in "picture space": uv 0..1 covers exactly the video frame
// (y up), all sizes are relative to it, so the preview and the projector look the same at different resolutions.
import { EDGE_GUARD } from '../lib/effects.ts';
import { BLEND_GLSL } from '../lib/blend.ts';
import { LIQUID_SOURCES } from './collections/liquid.glsl.ts';
import { CORRUPTION_SOURCES } from './collections/corruption.glsl.ts';
import { ATMOSPHERE_SOURCES } from './collections/atmosphere.glsl.ts';
import type { EffectSource } from './collections/source.ts';

export const VERTEX = `#version 300 es
in vec2 aPosition;
out vec2 vUv;
void main() { vUv = aPosition * 0.5 + 0.5; gl_Position = vec4(aPosition, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
`;

const LIBRARY = `
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

/** Shared by every effect pass. */
const EFFECT_COMMON = `
uniform sampler2D uTex;
uniform vec2 uSize;        // picture size in pixels
uniform float uAspect;
uniform float uIntensity;
uniform float uMix;
uniform float uPhase;
uniform float uRingAge;
uniform vec3 uTintMix;
${LIBRARY}
vec4 src(vec2 uv) { return texture(uTex, clamp(uv, vec2(0.0005), vec2(0.9995))); }
// Displacement fades to nothing toward every edge: the border of the frame is never moved, smeared or cropped.
vec2 edgeGuard(vec2 uv) { return smoothstep(vec2(0.0), vec2(${EDGE_GUARD.toFixed(3)}), uv) * smoothstep(vec2(0.0), vec2(${EDGE_GUARD.toFixed(3)}), 1.0 - uv); }
vec2 guarded(vec2 uv, vec2 d) { vec2 g = edgeGuard(uv); return uv + d * g.x * g.y; }
vec3 straight(vec4 c) { return c.a > 0.0 ? c.rgb / c.a : vec3(0.0); }
vec4 premul(vec3 c, float a) { return vec4(clamp(c, 0.0, 1.0) * a, a); }
// Colour effects keep each pixel's brightness, so they can never make the picture flash.
vec3 keepLuma(vec3 c, float wanted) { c = clamp(c, 0.0, 1.0); return clamp(c * (wanted / max(luma(c), 0.001)), 0.0, 1.0); }
`;

// Every effect ends the same way: its result is combined with what was beneath it in the chosen blend mode, then mixed
// wet against dry. With the normal mode (0) this is exactly the dry-to-effect mix.
const effect = (id: string, uniforms: string, body: string) => `${HEAD}// fx:${id}
${EFFECT_COMMON}
uniform int uBlend;
${BLEND_GLSL}
${uniforms}
vec4 effect(vec2 uv) {
${body}
}
void main() {
  vec4 dry = texture(uTex, vUv);
  vec4 wet = effect(vUv);
  if (uBlend > 0) wet = vec4(clamp(blendRgb(straight(dry), straight(wet), uBlend), 0.0, 1.0) * dry.a, dry.a);
  outColor = mix(dry, wet, uMix);
}`;

/** The span of movement between two video frames the motion estimate can record, as a share of the picture. */
export const MOTION_RANGE = 0.14;

/** What an effect with memory may read. Unused ones cost nothing: the compiler drops them. */
const MEMORY_UNIFORMS = `
uniform sampler2D uHistory;   // what this instance drew last frame
uniform sampler2D uPrevious;  // what this instance was given at the last new video frame
uniform sampler2D uMotion;    // rg: movement since then, centred on 0.5; b: how much to trust it
uniform sampler2D uSurface;   // the instance's simulation
uniform sampler2D uRelief;    // r: the large shapes of what the instance is given, blurred
uniform float uFrames;        // frames at 30 a second since the last draw; large when there is no history
uniform float uFresh;         // 1 when this instance has nothing remembered yet
uniform float uNewFrame;      // 1 when the video has moved on since the last draw
uniform sampler2D uRing0; uniform sampler2D uRing1; uniform sampler2D uRing2; uniform sampler2D uRing3;
uniform sampler2D uRing4; uniform sampler2D uRing5; uniform sampler2D uRing6; uniform sampler2D uRing7;
uniform float uRingNewest;    // which of the eight holds the most recent stored frame
// Age 0 is the most recent stored frame, 7 the oldest. Frames are half size and soft; the current picture is uTex.
vec4 ringFrame(int age, vec2 at) {
  int slot = (int(uRingNewest + 0.5) - age + 16) % 8;
  vec2 p = clamp(at, vec2(0.0005), vec2(0.9995));
  if (slot == 0) return texture(uRing0, p);
  if (slot == 1) return texture(uRing1, p);
  if (slot == 2) return texture(uRing2, p);
  if (slot == 3) return texture(uRing3, p);
  if (slot == 4) return texture(uRing4, p);
  if (slot == 5) return texture(uRing5, p);
  if (slot == 6) return texture(uRing6, p);
  return texture(uRing7, p);
}
#define MOTION_RANGE ${MOTION_RANGE.toFixed(4)}
`;

export const EFFECT_SHADERS: Record<string, string> = {
  ripple: effect('ripple', 'uniform float p_scale; uniform float p_rings;', `
  vec2 d = uIntensity * 0.02 * vec2(
    sin(uv.y * 9.0 / p_scale + uPhase * 1.35) + 0.6 * sin((uv.x * 5.0 + uv.y * 3.0) / p_scale - uPhase * 0.9),
    cos(uv.x * 8.0 / p_scale - uPhase * 1.1) + 0.6 * sin((uv.y * 6.0 - uv.x * 4.0) / p_scale + uPhase * 0.75));
  if (p_rings > 0.0 && uRingAge < 1.0) {
    vec2 c = (uv - 0.5) * vec2(uAspect, 1.0);
    float r = length(c);
    float front = uRingAge * 1.15;
    float ring = sin((r - front) * 70.0) * exp(-pow((r - front) * 11.0, 2.0)) * (1.0 - uRingAge);
    d += (c / max(r, 0.001)) / vec2(uAspect, 1.0) * ring * p_rings * 0.03;
  }
  return src(guarded(uv, d));`),
  displace: effect('displace', 'uniform float p_scale;', `
  vec2 d = uIntensity * 0.045 * (vec2(noise(uv * p_scale + uPhase * 0.8), noise(uv * p_scale - uPhase * 0.7 + 17.0)) - 0.5);
  return src(guarded(uv, d));`),
  wave: effect('wave', 'uniform float p_frequency; uniform float p_direction;', `
  float along = p_direction < 0.5 ? uv.y : uv.x;
  float offset = uIntensity * 0.035 * sin(along * p_frequency * 6.28318 + uPhase * 2.4);
  return src(guarded(uv, p_direction < 0.5 ? vec2(offset, 0.0) : vec2(0.0, offset)));`),
  kaleidoscope: effect('kaleidoscope', 'uniform float p_segments; uniform float p_rotation; uniform float p_spin;', `
  vec2 c = (uv - 0.5) * vec2(uAspect, 1.0);
  float wedge = 6.28318 / max(3.0, floor(p_segments + 0.5));
  float turn = radians(p_rotation) + uPhase * p_spin;
  float a = abs(mod(atan(c.y, c.x) + turn, wedge) - wedge * 0.5);
  vec2 k = vec2(cos(a), sin(a)) * length(c) / vec2(uAspect, 1.0) + 0.5;
  k = 1.0 - abs(mod(k, 2.0) - 1.0);
  return mix(src(uv), src(k), uIntensity);`),
  mirror: effect('mirror', 'uniform float p_mode;', `
  vec2 m = uv;
  int mode = int(p_mode + 0.5);
  if (mode == 0) m.x = min(uv.x, 1.0 - uv.x);
  else if (mode == 1) m.x = max(uv.x, 1.0 - uv.x);
  else if (mode == 2) m.y = max(uv.y, 1.0 - uv.y);
  else if (mode == 3) m.y = min(uv.y, 1.0 - uv.y);
  else m = vec2(min(uv.x, 1.0 - uv.x), max(uv.y, 1.0 - uv.y));
  return mix(src(uv), src(m), uIntensity);`),
  zoom: effect('zoom', 'uniform float p_depth;', `
  return src((uv - 0.5) / (1.0 + uIntensity * p_depth) + 0.5);`),
  pixelate: effect('pixelate', 'uniform float p_size;', `
  float block = p_size * uIntensity;
  if (block * uSize.y < 1.5) return src(uv);
  vec2 cells = vec2(uAspect, 1.0) / block;
  return src((floor((uv - 0.5) * cells) + 0.5) / cells + 0.5);`),
  rgbsplit: effect('rgbsplit', 'uniform float p_amount; uniform float p_angle;', `
  vec2 off = uIntensity * p_amount * 0.03 * vec2(cos(radians(p_angle)) / uAspect, sin(radians(p_angle)));
  vec4 c = src(uv);
  c.r = src(guarded(uv, off)).r;
  c.b = src(guarded(uv, -off)).b;
  return c;`),
  glitch: effect('glitch', 'uniform float p_blocks; uniform float p_split; uniform float p_step;', `
  float row = floor(uv.y * p_blocks);
  float pick = hash(vec2(row, p_step));
  vec2 d = vec2(0.0);
  float hit = pick < uIntensity * 0.55 ? 1.0 : 0.0;
  d.x = hit * (hash(vec2(row + 7.0, p_step)) - 0.5) * 0.14 * uIntensity;
  vec2 at = guarded(uv, d);
  vec4 c = src(at);
  float split = hit * p_split * 0.012 * uIntensity;
  c.r = src(at + vec2(split, 0.0)).r;
  c.b = src(at - vec2(split, 0.0)).b;
  return c;`),
  hue: effect('hue', 'uniform float p_angle; uniform float p_cycle;', `
  vec4 c = src(uv);
  vec3 colour = straight(c);
  float angle = radians(p_angle) * uIntensity + uPhase * p_cycle * 1.5;
  vec3 yiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * colour;
  yiq.yz = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * yiq.yz;
  vec3 turned = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * yiq;
  return premul(keepLuma(turned, luma(colour)), c.a);`),
  saturation: effect('saturation', 'uniform float p_amount;', `
  vec4 c = src(uv);
  vec3 colour = straight(c);
  float l = luma(colour);
  return premul(keepLuma(mix(vec3(l), colour, mix(1.0, p_amount, uIntensity)), l), c.a);`),
  freqcolor: effect('freqcolor', '', `
  vec4 c = src(uv);
  float have = uTintMix.x + uTintMix.y + uTintMix.z;
  if (have <= 0.0) return c;
  vec3 colour = straight(c);
  float original = luma(colour);
  vec3 target = uTintMix.x * vec3(0.98, 0.18, 0.86) + uTintMix.y * vec3(0.52, 0.20, 1.0) + uTintMix.z * vec3(0.0, 0.76, 1.0);
  vec3 matched = target * (original / max(luma(target), 0.001));
  return premul(keepLuma(mix(colour, matched, uIntensity * 0.65), original), c.a);`),
  duotone: effect('duotone', 'uniform vec3 p_shadow; uniform vec3 p_highlight;', `
  vec4 c = src(uv);
  vec3 colour = straight(c);
  return premul(mix(colour, mix(p_shadow, p_highlight, smoothstep(0.02, 0.85, luma(colour))), uIntensity), c.a);`),
  feedback: effect('feedback', 'uniform sampler2D uHistory; uniform float p_decay; uniform float p_drift; uniform float p_twist; uniform float uFrames;', `
  vec2 c = (uv - 0.5) * vec2(uAspect, 1.0);
  float turn = radians(p_twist) * uFrames;
  c = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * c * (1.0 - p_drift * uFrames);
  vec4 trail = texture(uHistory, clamp(c / vec2(uAspect, 1.0) + 0.5, vec2(0.0005), vec2(0.9995))) * pow(p_decay, uFrames);
  vec4 now = src(uv);
  return vec4(max(now.rgb, trail.rgb * uIntensity), now.a);`),
  particles: effect('particles', 'uniform float p_density; uniform float p_size; uniform vec3 p_tint;', `
  vec4 c = src(uv);
  float light = 0.0;
  for (int layer = 0; layer < 3; layer += 1) {
    float depth = float(layer);
    float grid = 9.0 + depth * 7.0;
    vec2 p = uv * vec2(uAspect, 1.0) * grid + vec2(sin(uPhase * 0.21 + depth) * 0.6, -uPhase * (0.45 + depth * 0.22));
    vec2 cell = floor(p);
    float seed = hash(cell + depth * 31.7);
    if (seed > p_density) continue;
    vec2 centre = 0.2 + 0.6 * vec2(hash(cell + 3.1), hash(cell + 9.4));
    float radius = min(0.19, p_size * (0.06 + 0.07 * hash(cell + 5.7)) * (1.0 - depth * 0.18)); // stays inside its cell
    float twinkle = 0.7 + 0.3 * sin(uPhase * 1.7 + seed * 40.0);
    float away = length(fract(p) - centre);
    float dot_ = smoothstep(radius, radius * 0.25, away) + 0.35 * smoothstep(radius * 2.4, 0.0, away) * smoothstep(0.2, 0.1, max(abs(fract(p).x - centre.x), abs(fract(p).y - centre.y)) * 0.5);
    light += dot_ * twinkle * (1.0 - depth * 0.2);
  }
  vec3 colour = straight(c);
  vec3 added = clamp(p_tint * light * uIntensity, 0.0, 1.0);
  return premul(1.0 - (1.0 - colour) * (1.0 - added), c.a);`),
  scanlines: effect('scanlines', 'uniform float p_lines; uniform float p_scroll;', `
  vec4 c = src(uv);
  float line = 0.5 + 0.5 * cos(uv.y * p_lines * 6.28318 + uPhase * p_scroll * 12.0);
  return vec4(c.rgb * (1.0 - uIntensity * 0.6 * (1.0 - line)), c.a);`),
  grain: effect('grain', 'uniform float p_size;', `
  vec4 c = src(uv);
  vec2 cell = floor(uv * vec2(uAspect, 1.0) * (720.0 / p_size));
  float n = hash(cell + mod(floor(uPhase * 24.0), 997.0) * 17.31) - 0.5;
  vec3 colour = straight(c);
  return premul(colour + n * uIntensity * 0.24 * (1.0 - 0.5 * luma(colour)), c.a);`),
  vignette: effect('vignette', 'uniform float p_radius; uniform float p_softness;', `
  vec4 c = src(uv);
  vec2 half_ = vec2(uAspect, 1.0) * 0.5;
  float d = length((uv - 0.5) * vec2(uAspect, 1.0)) / length(half_);
  float shade = smoothstep(p_radius - p_softness * 0.5, p_radius + p_softness * 0.5, d);
  return vec4(c.rgb * (1.0 - uIntensity * shade), c.a);`),
  exposure: effect('exposure', 'uniform float p_stops;', `
  vec4 c = src(uv);
  return premul(straight(c) * pow(2.0, uIntensity * p_stops * 0.65), c.a);`),
  strobe: effect('strobe', 'uniform float p_level; uniform float p_mode; uniform vec3 p_tint;', `
  vec4 c = src(uv);
  vec3 colour = straight(c);
  float level = clamp(p_level * uIntensity, 0.0, 1.0);
  return premul(p_mode < 0.5 ? colour * (1.0 - level) : mix(colour, p_tint, level), c.a);`),
};

// ---------------------------------------------------------------- effect collections
const SOURCES: Record<string, EffectSource> = { ...LIQUID_SOURCES, ...CORRUPTION_SOURCES, ...ATMOSPHERE_SOURCES };

export const COLLECTION_SHADERS: Record<string, string> = Object.fromEntries(
  Object.entries(SOURCES).map(([id, s]) => [id, effect(id, `${MEMORY_UNIFORMS}\n${s.top}`, s.body)]),
);

/**
 * Imported effects (fx/customSource.ts): the source text of each, wrapped in exactly the same pass as every built-in effect, so
 * it gets the same blend modes, wet/dry mix, flash limiter and failure isolation. Added and removed as the library changes.
 */
export const CUSTOM_SHADERS: Record<string, string> = {};
export const setCustomShader = (id: string, uniforms: string, body: string): void => { CUSTOM_SHADERS[id] = effect(id, uniforms, body); };
export const clearCustomShader = (id: string): void => { delete CUSTOM_SHADERS[id]; };
/** The full shader for text that has not been registered, for the off-air compile check. */
export const customShaderSource = (id: string, uniforms: string, body: string): string => effect(id, uniforms, body);

/** Simulation steps, named `<effect id>:sim`. They write height and velocity into a 16-bit buffer. */
export const SURFACE_SHADERS: Record<string, string> = Object.fromEntries(
  Object.entries(SOURCES).filter(([, s]) => s.surface).map(([id, s]) => [`${id}:sim`, `${HEAD}// fx:${id} simulation
${LIBRARY}
uniform float uAspect;
uniform float uPhase;
uniform sampler2D uSurface;
${s.top.split('\n').filter((line) => /^uniform float p_/.test(line.trim())).join('\n')}
void main() {
${s.surface}
}`]),
);

// ---------------------------------------------------------------- motion estimate (P6)
/** A quarter-sized brightness copy of the picture: four samples per texel, so that fine detail does not alias. */
export const MOTION_LUMA_SHADER = `${HEAD}// fx:motion
uniform sampler2D uTex; uniform vec2 uTexel;
${LIBRARY}
void main() {
  outColor = vec4(vec3((luma(texture(uTex, vUv + uTexel * vec2(-0.25, -0.25)).rgb) + luma(texture(uTex, vUv + uTexel * vec2(0.25, -0.25)).rgb)
    + luma(texture(uTex, vUv + uTexel * vec2(-0.25, 0.25)).rgb) + luma(texture(uTex, vUv + uTexel * vec2(0.25, 0.25)).rgb)) * 0.25), 1.0);
}`;

/**
 * Coarse block matching: for each block, which earlier position looks most like it now. It runs twice. First on a
 * half-sized copy (every source pixel counted, so nothing is skipped over), four texels each way. Then on the full
 * estimate copy, around that answer: two texels each way, then half a texel. A movement is trusted only when it
 * explains the change MUCH better than standing still: beyond its reach, some candidate is always a little better by
 * chance.
 */
export const MOTION_SHADER = `${HEAD}// fx:motion
uniform sampler2D uNow; uniform sampler2D uBefore; uniform vec2 uTexel;
uniform sampler2D uStart; uniform float uFine; // fine pass: refine the coarse answer in uStart
#define MOTION_RANGE ${MOTION_RANGE.toFixed(4)}
float mismatch(vec2 at, vec2 move) {
  float total = 0.0;
  for (int y = -1; y <= 1; y += 1) for (int x = -1; x <= 1; x += 1) {
    vec2 o = vec2(float(x), float(y)) * uTexel * 1.5;
    total += abs(texture(uNow, at + o).r - texture(uBefore, at + o - move).r);
  }
  return total / 9.0;
}
void main() {
  float still = mismatch(vUv, vec2(0.0));
  float best = still;
  vec2 move = vec2(0.0);
  if (uFine < 0.5) {
    if (still > 0.004) for (int y = -4; y <= 4; y += 1) for (int x = -4; x <= 4; x += 1) {
      vec2 candidate = vec2(float(x), float(y)) * uTexel;
      float cost = mismatch(vUv, candidate) + length(vec2(float(x), float(y))) * 0.0007;
      if (cost < best) { best = cost; move = candidate; }
    }
  } else if (still > 0.006) {
    vec2 guess = (texture(uStart, vUv).rg - 0.5) * MOTION_RANGE;
    for (int y = -2; y <= 2; y += 1) for (int x = -2; x <= 2; x += 1) {
      vec2 candidate = guess + vec2(float(x), float(y)) * uTexel;
      float cost = mismatch(vUv, candidate) + length(candidate / uTexel) * 0.0003;
      if (cost < best) { best = cost; move = candidate; }
    }
    vec2 centre = move;
    for (int y = -1; y <= 1; y += 1) for (int x = -1; x <= 1; x += 1) {
      vec2 candidate = centre + vec2(float(x), float(y)) * uTexel * 0.5;
      float cost = mismatch(vUv, candidate) + length(candidate / uTexel) * 0.0003;
      if (cost < best) { best = cost; move = candidate; }
    }
  }
  // Full trust when what is left unexplained is under a quarter of standing still; none at over a half.
  float trust = still > 0.006 ? clamp((0.52 - best / still) / 0.26, 0.0, 1.0) : 0.0;
  outColor = vec4(clamp(move / MOTION_RANGE + 0.5, 0.0, 1.0), trust, 1.0);
}`;

/** Draws the one or two videos of the deck into picture space, mixed as the page would during a dissolve. */
export const BASE_SHADER = `${HEAD}// fx:base
uniform sampler2D uA;
uniform sampler2D uB;
uniform float uOpacityA;
uniform float uOpacityB;
uniform vec4 uRectA;   // each video's rectangle inside the picture: offset.xy, size.zw
uniform vec4 uRectB;
uniform float uGammaA; // see displayGamma(): 0 = leave the sample as it is
uniform float uGammaB;
// Chrome colour-manages a <video> element for the display, but not the frame it uploads to the GPU. Without this the
// picture would visibly dull the moment any effect switched on.
vec3 asDisplayed(vec3 c, float gamma) {
  if (gamma <= 0.0) return c;
  vec3 l = pow(c, vec3(gamma));
  return mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
}
vec4 sampleVideo(sampler2D tex, vec4 rect, vec2 uv, float gamma) {
  vec2 local = (uv - rect.xy) / rect.zw;
  if (local.x < -0.0001 || local.x > 1.0001 || local.y < -0.0001 || local.y > 1.0001) return vec4(0.0);
  return vec4(asDisplayed(texture(tex, vec2(local.x, 1.0 - local.y)).rgb, gamma), 1.0);
}
void main() {
  vec4 result = vec4(0.0);
  if (uOpacityA > 0.0) result = sampleVideo(uA, uRectA, vUv, uGammaA) * uOpacityA;
  if (uOpacityB > 0.0) { vec4 top = sampleVideo(uB, uRectB, vUv, uGammaB) * uOpacityB; result = top + result * (1.0 - top.a); }
  outColor = result;
}`;

export const BRIGHT_SHADER = `${HEAD}// fx:bloom
uniform sampler2D uTex; uniform float uThreshold;
${LIBRARY}
void main() { vec3 c = texture(uTex, vUv).rgb; outColor = vec4(c * smoothstep(uThreshold - 0.12, uThreshold + 0.12, luma(c)), 1.0); }`;

export const BLUR_SHADER = `${HEAD}// fx:bloom
uniform sampler2D uTex; uniform vec2 uStep;
void main() {
  vec3 sum = texture(uTex, vUv).rgb * 0.227;
  sum += (texture(uTex, vUv + uStep * 1.385).rgb + texture(uTex, vUv - uStep * 1.385).rgb) * 0.316;
  sum += (texture(uTex, vUv + uStep * 3.231).rgb + texture(uTex, vUv - uStep * 3.231).rgb) * 0.070;
  outColor = vec4(sum, 1.0);
}`;

export const BLOOM_SHADER = `${HEAD}// fx:bloom
uniform sampler2D uTex; uniform sampler2D uGlow; uniform float uIntensity; uniform float uMix; uniform int uBlend;
${BLEND_GLSL}
void main() {
  vec4 c = texture(uTex, vUv);
  vec3 added = clamp(texture(uGlow, vUv).rgb * uIntensity * 1.4, 0.0, 1.0);
  vec4 wet = vec4((1.0 - (1.0 - c.rgb) * (1.0 - added)), c.a);
  if (uBlend > 0 && c.a > 0.0) wet = vec4(clamp(blendRgb(c.rgb / c.a, wet.rgb / c.a, uBlend), 0.0, 1.0) * c.a, c.a);
  outColor = mix(c, wet, uMix);
}`;

// ---------------------------------------------------------------- output luminance limiter
const LINEAR = `
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float relative(vec3 c) { return dot(toLinear(c), vec3(0.2126, 0.7152, 0.0722)); }
`;

/** Pass 1: relative luminance of the clean picture (r) and of the effected one (g), small; mipmaps average it. */
export const LUMINANCE_SHADER = `${HEAD}// fx:limiter
uniform sampler2D uClean; uniform sampler2D uEffected;
${LINEAR}
void main() { outColor = vec4(relative(texture(uClean, vUv).rgb), relative(texture(uEffected, vUv).rgb), 0.0, 1.0); }`;

/** Pass 2, per region: how much brighter or darker than the clean picture the effects may currently make it. */
export const LIMIT_SHADER = `${HEAD}// fx:limiter
uniform sampler2D uLuma; uniform sampler2D uPrevious; uniform float uLevel; uniform float uMaxStep;
void main() {
  vec2 both = textureLod(uLuma, vUv, uLevel).rg;
  float previous = texture(uPrevious, vUv).r * 2.0 - 1.0;
  float wanted = both.g - both.r;
  float allowed = previous + clamp(wanted - previous, -uMaxStep, uMaxStep);
  outColor = vec4(allowed * 0.5 + 0.5, 0.0, 0.0, 1.0);
}`;

/** Final blit: places the picture in the canvas (letterbox transparent) and, when guarding, applies the limit. */
export const OUTPUT_SHADER = `${HEAD}// fx:limiter
uniform sampler2D uPicture; uniform sampler2D uLuma; uniform sampler2D uLimit; uniform float uLevel; uniform float uGuard; uniform vec4 uRect;
${LINEAR}
void main() {
  vec2 uv = (vUv - uRect.xy) / uRect.zw;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { outColor = vec4(0.0); return; }
  vec4 c = texture(uPicture, uv);
  if (uGuard > 0.5 && c.a > 0.0) {
    vec2 both = textureLod(uLuma, uv, uLevel).rg;
    float target = clamp(both.r + texture(uLimit, uv).r * 2.0 - 1.0, 0.0, 1.0);
    float actual = both.g;
    if (abs(actual - target) > 0.006) {
      vec3 lin = toLinear(c.rgb / c.a);
      lin = actual > target ? lin * (target / max(actual, 0.0005)) : lin + (target - actual);
      c.rgb = toSrgb(clamp(lin, 0.0, 1.0)) * c.a;
    }
  }
  outColor = c;
}`;
