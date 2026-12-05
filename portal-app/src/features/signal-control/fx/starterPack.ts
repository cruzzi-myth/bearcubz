// The built-in starter pack: ten ORIGINAL single-pass GLSL effects written for Signal Control and released as CC0. They are ordinary custom
// effects (the same off-air check, the same limits, the same safety wrapping); installing one only puts it in the Custom Effects list.
// Nothing here is ever added to the picture by itself. The text of each is identical to tests/signal-control/starter-effects/*.fs, which
// the test suite imports through the real workflow (a unit test checks the two stay identical).

export const STARTER_PACK_ID = 'signal-control-starter';
/** Raised whenever an effect's text changes; an installed effect with a lower number is offered an update. */
export const STARTER_PACK_VERSION = 1;

export type StarterEffect = { key: string; file: string; note: string; source: string };

export const STARTER_EFFECTS: readonly StarterEffect[] = [
  { key: 'scanlines', file: 'scanlines.fs', note: 'Light', source: `// @effect Starter Scanlines
// @description Thin dark lines across the picture, like an old monitor
// @author Signal Control starter set
// @licence CC0
// @param float density "Line density" 20 400 160
// @param float strength "Strength" 0 1 0.55
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  float line = 0.5 + 0.5 * sin(uv.y * density * 6.28318 + uPhase * 2.0);
  c.rgb *= 1.0 - strength * (1.0 - line);
  return c;
}
` },
  { key: 'chroma-split', file: 'chroma-split.fs', note: 'Light', source: `// @effect Starter Chroma Split
// @description Pulls the red and blue channels apart sideways
// @author Signal Control starter set
// @licence CC0
// @param float amount "Split" 0 0.08 0.02
vec4 mainEffect(vec2 uv) {
  float wobble = 0.5 + 0.5 * sin(uPhase * 1.7);
  vec2 d = vec2(amount * (0.4 + wobble), 0.0);
  vec4 c = fxSrc(uv);
  c.r = fxSrc(uv + d).r;
  c.b = fxSrc(uv - d).b;
  return c;
}
` },
  { key: 'vignette', file: 'vignette.fs', note: 'Light', source: `// @effect Starter Breathing Vignette
// @description Dark edges that slowly breathe in and out
// @author Signal Control starter set
// @licence CC0
// @param float depth "Depth" 0 1 0.6
// @param float size "Size" 0.2 1.2 0.75
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  float breathe = 0.04 * sin(uPhase * 0.8);
  float v = smoothstep(size + breathe, size - 0.45 + breathe, length(p));
  c.rgb *= mix(1.0, v, depth);
  return c;
}
` },
  { key: 'posterize', file: 'posterize.fs', note: 'Light', source: `// @effect Starter Posterize
// @description Reduces the picture to a few flat tones
// @author Signal Control starter set
// @licence CC0
// @param float levels "Tones" 2 12 4
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  c.rgb = floor(c.rgb * levels + 0.5) / levels;
  return c;
}
` },
  { key: 'mirror', file: 'mirror.fs', note: 'Light', source: `// @effect Starter Mirror
// @description Reflects one half of the picture onto the other
// @author Signal Control starter set
// @licence CC0
// @param float centre "Centre" 0.2 0.8 0.5
vec4 mainEffect(vec2 uv) {
  vec2 q = uv;
  q.x = clamp(centre - abs(uv.x - centre), 0.0, 1.0);
  return fxSrc(q);
}
` },
  { key: 'wave-warp', file: 'wave-warp.fs', note: 'Light', source: `// @effect Starter Wave Warp
// @description Ripples the picture sideways in slow waves
// @author Signal Control starter set
// @licence CC0
// @param float amount "Height" 0 0.06 0.02
// @param float waves "Waves" 1 20 6
vec4 mainEffect(vec2 uv) {
  vec2 q = uv;
  q.x += amount * sin(uv.y * waves * 6.28318 + uPhase * 1.5);
  q.y += 0.5 * amount * sin(uv.x * waves * 4.0 - uPhase);
  return fxSrc(clamp(q, 0.0, 1.0));
}
` },
  { key: 'mosaic', file: 'mosaic.fs', note: 'Light', source: `// @effect Starter Mosaic
// @description Chunky square pixels
// @author Signal Control starter set
// @licence CC0
// @param float cells "Cells across" 8 160 40
vec4 mainEffect(vec2 uv) {
  vec2 grid = vec2(cells, cells / uAspect);
  vec2 q = (floor(uv * grid) + 0.5) / grid;
  return fxSrc(q);
}
` },
  { key: 'duotone', file: 'duotone.fs', note: 'Light', source: `// @effect Starter Duotone
// @description Maps the picture's brightness between two colours
// @author Signal Control starter set
// @licence CC0
// @param color shadow "Shadows" #1a0b4d
// @param color light "Lights" #ffb347
// @param float amount "Amount" 0 1 0.85
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  float l = dot(c.rgb, vec3(0.299, 0.587, 0.114));
  c.rgb = mix(c.rgb, mix(shadow, light, l), amount);
  return c;
}
` },
  { key: 'edge-glow', file: 'edge-glow.fs', note: 'Light, can brighten', source: `// @effect Starter Edge Glow
// @description Draws a coloured glow along the edges in the picture
// @author Signal Control starter set
// @licence CC0
// @param color glow "Glow colour" #38e1ff
// @param float strength "Strength" 0 3 1.4
// @param float width "Width" 0.001 0.01 0.003
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  vec2 dx = vec2(width / uAspect, 0.0);
  vec2 dy = vec2(0.0, width);
  float l = dot(fxSrc(uv + dx).rgb - fxSrc(uv - dx).rgb, vec3(0.333));
  float m = dot(fxSrc(uv + dy).rgb - fxSrc(uv - dy).rgb, vec3(0.333));
  float edge = clamp(length(vec2(l, m)) * 4.0, 0.0, 1.0);
  c.rgb += glow * edge * strength * (0.7 + 0.3 * sin(uPhase * 2.0));
  return c;
}
` },
  { key: 'hue-drift', file: 'hue-drift.fs', note: 'Light', source: `// @effect Starter Hue Drift
// @description Turns every colour around the colour wheel, slowly while the show plays
// @author Signal Control starter set
// @licence CC0
// @param float offset "Start angle" 0 6.28 1.2
// @param float speed "Turns a minute" 0 12 3
// @param float amount "Amount" 0 1 0.9
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  float a = offset + uPhase * speed * 0.1047;
  float k = cos(a);
  float s = sin(a);
  mat3 m = mat3(
    0.299 + 0.701 * k + 0.168 * s, 0.299 - 0.299 * k - 0.328 * s, 0.299 - 0.3 * k + 1.25 * s,
    0.587 - 0.587 * k + 0.330 * s, 0.587 + 0.413 * k + 0.035 * s, 0.587 - 0.588 * k - 1.05 * s,
    0.114 - 0.114 * k - 0.497 * s, 0.114 - 0.114 * k + 0.292 * s, 0.114 + 0.886 * k - 0.203 * s);
  c.rgb = mix(c.rgb, clamp(m * c.rgb, 0.0, 1.0), amount);
  return c;
}
` },
];
