// GLSL for D.2 Liquid Dynamics. Each body is the inside of `vec4 effect(vec2 uv)`; `top` holds uniforms and helpers.
// Available from the shared header: uTex, src(), guarded(), edgeGuard(), noise(), hash(), luma(), straight(), premul(),
// uAspect, uSize, uIntensity, uPhase. Effects with memory also get uHistory, uPrevious, uMotion, uSurface, uFrames,
// uFresh and uNewFrame.
import type { EffectSource } from './source.ts';

/** P1: a divergence-free flow, the curl of slowly moving noise. It swirls without gathering or tearing the picture. */
const CURL = `
float swirlField(vec2 p, float t) { return noise(p + vec2(t * 0.13, -t * 0.11)) + 0.5 * noise(p * 2.03 + vec2(-t * 0.17, t * 0.15) + 19.7); }
vec2 curl(vec2 p, float t) {
  float e = 0.06;
  float dy = swirlField(p + vec2(0.0, e), t) - swirlField(p - vec2(0.0, e), t);
  float dx = swirlField(p + vec2(e, 0.0), t) - swirlField(p - vec2(e, 0.0), t);
  return vec2(dy, -dx) / (2.0 * e);
}
`;

/** P3: turns a height surface into a direction to bend light by, and a glint. */
const OPTICS = `
vec3 surfaceNormal(vec2 slope, float depth) { return normalize(vec3(-slope * depth, 1.0)); }
float glint(vec3 n) {
  vec3 light = normalize(vec3(-0.45, 0.65, 0.6));
  return pow(max(dot(reflect(-light, n), vec3(0.0, 0.0, 1.0)), 0.0), 28.0);
}
`;

export const LIQUID_SOURCES: Record<string, EffectSource> = {
  'lq-refraction': {
    top: `uniform float p_depth; uniform float p_dispersion; uniform float p_highlight; uniform float p_scale;
${OPTICS}
float height(vec2 p) {
  float t = uPhase;
  vec2 w = vec2(noise(p * 0.9 + vec2(t * 0.21, 3.1)), noise(p * 0.9 - vec2(7.7, t * 0.18)));
  return noise(p * 1.35 + w * 1.7 + vec2(t * 0.27, -t * 0.16)) + 0.45 * noise(p * 2.9 - w * 1.2 + vec2(-t * 0.39, t * 0.33));
}`,
    body: `
  vec2 p = uv * vec2(uAspect, 1.0) * 3.2 / p_scale;
  float e = 0.04;
  vec2 slope = vec2(height(p + vec2(e, 0.0)) - height(p - vec2(e, 0.0)), height(p + vec2(0.0, e)) - height(p - vec2(0.0, e))) / (2.0 * e);
  vec3 n = surfaceNormal(slope, 0.55 * p_depth);
  vec2 bend = n.xy * 0.085 * uIntensity;
  float spread = 0.22 * p_dispersion;
  vec4 mid = src(guarded(uv, bend));
  vec4 c = mid;
  c.r = src(guarded(uv, bend * (1.0 + spread))).r;
  c.b = src(guarded(uv, bend * (1.0 - spread))).b;
  float shine = glint(n) * p_highlight * uIntensity;
  float focus = clamp((1.0 - n.z) * 1.6, 0.0, 1.0);
  vec3 colour = straight(c) * (1.0 + 0.12 * focus * uIntensity - 0.07 * uIntensity * (1.0 - focus));
  return premul(colour + vec3(0.75, 0.86, 1.0) * shine * 0.6, c.a);`,
  },

  'lq-flow': {
    top: `uniform float p_flow; uniform float p_eddy; uniform float p_steps;
${CURL}`,
    body: `
  vec2 q = uv * vec2(uAspect, 1.0);
  vec2 start = q;
  int steps = int(clamp(p_steps, 3.0, 10.0) + 0.5);
  float stride = 0.0115 * p_flow * uIntensity;
  for (int i = 0; i < 10; i += 1) {
    if (i >= steps) break;
    q -= curl(q * p_eddy, uPhase) * stride;
  }
  return src(guarded(uv, (q - start) / vec2(uAspect, 1.0)));`,
  },

  'lq-tension': {
    top: `uniform float p_count; uniform float p_size; uniform float p_cohesion; uniform float p_rim;
${OPTICS}`,
    body: `
  vec2 p = uv * vec2(uAspect, 1.0);
  float field = 0.0;
  vec2 grad = vec2(0.0);
  int count = int(clamp(p_count, 3.0, 14.0) + 0.5);
  for (int i = 0; i < 14; i += 1) {
    if (i >= count) break;
    float k = float(i);
    vec2 home = vec2(hash(vec2(k, 1.3)) * uAspect, hash(vec2(k, 8.9)));
    vec2 drift = vec2(sin(uPhase * (0.31 + 0.23 * hash(vec2(k, 2.2))) + k * 2.4), cos(uPhase * (0.27 + 0.19 * hash(vec2(k, 5.1))) + k * 1.7));
    vec2 centre = home + drift * (0.10 + 0.10 * hash(vec2(k, 4.4)));
    float radius = p_size * (0.07 + 0.075 * hash(vec2(k, 6.6))) * (0.9 + 0.1 * sin(uPhase * 0.9 + k * 3.0));
    vec2 d = p - centre;
    float d2 = max(dot(d, d), 0.00004);
    // Cohesion widens each droplet's reach, so neighbours join through thin necks before they merge.
    float reach = mix(2.6, 1.6, p_cohesion);
    float one = pow(radius * radius / d2, reach * 0.5);
    field += one;
    grad += -reach * one * d / d2;
  }
  float inside = smoothstep(0.82, 1.12, field);
  float body = clamp(1.0 - 1.0 / max(field, 1.0), 0.0, 1.0);
  vec2 outward = -grad / max(length(grad), 0.0001);
  vec3 n = normalize(vec3(outward * (1.0 - body) * 1.5, 0.55));
  // A droplet magnifies what is behind it; just outside, the picture is pulled toward its skin.
  vec2 lens = -n.xy * (0.045 + 0.04 * body) * inside;
  float pull = (1.0 - inside) * smoothstep(0.25, 0.9, field) * 0.022;
  vec2 offset = (lens + outward * pull) / vec2(uAspect, 1.0) * uIntensity;
  vec4 c = src(guarded(uv, offset));
  float skin = smoothstep(0.55, 1.0, field) * (1.0 - smoothstep(1.0, 1.9, field));
  vec3 colour = straight(c);
  colour *= mix(1.0, mix(0.72, 1.12, inside), uIntensity);
  colour += vec3(0.72, 0.85, 1.0) * (skin * 0.28 * p_rim + glint(n) * inside * 0.5 * p_rim) * uIntensity;
  return premul(colour, c.a);`,
  },

  'lq-chrome': {
    top: `uniform float p_melt; uniform float p_mirror; uniform float p_turn; uniform vec3 p_tint; uniform float p_detail;
${CURL}
// The picture's large shapes, from the renderer's blurred copy.
float soft(vec2 at) { return texture(uRelief, clamp(at, vec2(0.002), vec2(0.998))).r; }
// A studio made of light: a dark floor and a bright ceiling crossed by broad light and shadow, with two strip lamps.
// The broad bands are what make a moving surface read as polished metal.
vec3 studio(vec3 r) {
  float turn = radians(p_turn) + uPhase * 0.12;
  vec2 xz = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * r.xz;
  float y = r.y + 0.22 * xz.x;
  vec3 room = mix(vec3(0.03, 0.035, 0.075), vec3(0.80, 0.86, 0.96), smoothstep(-0.45, 0.65, y));
  float bands = 0.5 + 0.5 * sin(y * 8.5 + sin(xz.x * 3.5 + turn) * 1.3);
  room *= 0.28 + 1.0 * smoothstep(0.18, 0.86, bands);
  float lampA = smoothstep(0.13, 0.0, abs(y - 0.46));
  float lampB = smoothstep(0.10, 0.0, abs(xz.x - 0.48)) * smoothstep(-0.3, 0.4, r.y);
  return room + lampA * vec3(0.45, 0.47, 0.52) + lampB * vec3(0.36, 0.30, 0.50);
}`,
    body: `
  vec2 flow = curl(uv * vec2(uAspect, 1.0) * 2.4, uPhase * 0.8) * 0.012 * p_melt * uIntensity;
  vec2 at = guarded(uv, flow);
  float wide = 0.010 + 0.016 * p_melt;
  vec2 step_ = vec2(wide / uAspect, wide);
  // The shapes in the video are the relief of the metal; the flow keeps its surface moving.
  vec2 slope = vec2(soft(at + vec2(step_.x, 0.0)) - soft(at - vec2(step_.x, 0.0)), soft(at + vec2(0.0, step_.y)) - soft(at - vec2(0.0, step_.y)));
  vec2 wp = uv * vec2(uAspect, 1.0) * 3.0;
  float e = 0.05;
  vec2 moving = vec2(swirlField(wp + vec2(e, 0.0), uPhase * 1.4) - swirlField(wp - vec2(e, 0.0), uPhase * 1.4), swirlField(wp + vec2(0.0, e), uPhase * 1.4) - swirlField(wp - vec2(0.0, e), uPhase * 1.4)) / (2.0 * e);
  // A little of the video's finer edges as well, so that the metal keeps crisp creases where the picture has them.
  vec2 near_ = vec2(3.0) / uSize;
  vec2 crease = vec2(luma(src(at + vec2(near_.x, 0.0)).rgb) - luma(src(at - vec2(near_.x, 0.0)).rgb), luma(src(at + vec2(0.0, near_.y)).rgb) - luma(src(at - vec2(0.0, near_.y)).rgb));
  vec3 n = normalize(vec3(-(slope * 13.0 + crease * 1.6 * p_detail + moving * 0.62 * p_melt), 0.62));
  vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
  vec4 c = src(guarded(uv, flow + n.xy * 0.012 * uIntensity));
  vec3 seen = straight(c);
  float body = soft(at);
  vec3 metal = studio(r) * p_tint * (0.55 + 0.7 * smoothstep(0.02, 0.8, body));
  metal = mix(metal, metal * (0.5 + 1.5 * seen), p_detail);
  vec3 coat = mix(seen, metal, p_mirror);
  return premul(mix(seen, coat, uIntensity), c.a);`,
  },

  'lq-turbulence': {
    top: `uniform float p_churn; uniform float p_rough; uniform float p_calm;`,
    body: `
  vec2 start = uv * vec2(uAspect, 1.0);
  vec2 q = start;
  vec2 e = vec2(0.006 / uAspect, 0.006);
  float detail = abs(luma(src(uv + vec2(e.x, 0.0)).rgb) - luma(src(uv - vec2(e.x, 0.0)).rgb)) + abs(luma(src(uv + vec2(0.0, e.y)).rgb) - luma(src(uv - vec2(0.0, e.y)).rgb));
  float centre = smoothstep(0.05, 0.55, length((uv - 0.5) * vec2(uAspect, 1.0)));
  float strength = 0.24 * p_churn * uIntensity * (0.75 + 0.25 * smoothstep(0.02, 0.3, detail)) * mix(1.0, centre, p_calm);
  float size = 2.6;
  float amount = 1.0;
  for (int octave = 0; octave < 3; octave += 1) {
    float t = uPhase * (0.55 + 0.45 * float(octave));
    q += strength * amount * (vec2(noise(q * size + vec2(t, -t * 0.7)), noise(q * size + vec2(13.1 - t * 0.8, 4.2 + t))) - 0.5);
    size *= 2.35;
    amount *= p_rough;
  }
  return src(guarded(uv, (q - start) / vec2(uAspect, 1.0)));`,
  },

  'lq-underwater': {
    top: `uniform float p_current; uniform float p_caustics; uniform float p_murk; uniform vec3 p_water;
float net(vec2 p, float t) {
  vec2 w = vec2(noise(p * 0.8 + t * 0.21), noise(p * 0.8 - t * 0.17 + 5.0));
  float a = 1.0 - abs(noise(p * 2.1 + w * 2.2 + vec2(t * 0.35, 0.0)) * 2.0 - 1.0);
  float b = 1.0 - abs(noise(p * 2.7 - w * 1.9 - vec2(0.0, t * 0.29)) * 2.0 - 1.0);
  return pow(a * b, 5.0);
}`,
    body: `
  vec2 p = uv * vec2(uAspect, 1.0);
  float t = uPhase;
  // A slow swell moves the whole view; a finer ripple rides on it.
  vec2 swell = vec2(sin(p.y * 3.1 + t * 0.9) + 0.6 * sin(p.x * 2.2 - t * 0.55), cos(p.x * 2.7 - t * 0.7)) * 0.0095;
  vec2 fine = (vec2(noise(p * 9.0 + vec2(0.0, t * 0.8)), noise(p * 9.0 - vec2(t * 0.7, 0.0))) - 0.5) * 0.016;
  vec2 off = (swell + fine) * p_current * uIntensity;
  vec4 c = src(guarded(uv, off));
  vec3 seen = straight(c);
  vec2 h = vec2(2.5 / uSize.x, 2.5 / uSize.y);
  vec3 hazy = (straight(src(uv + off + vec2(h.x, h.y) * 2.0)) + straight(src(uv + off - h * 2.0)) + straight(src(uv + off + vec2(h.x, -h.y) * 2.0)) + straight(src(uv + off + vec2(-h.x, h.y) * 2.0))) * 0.25;
  // Darker parts, and parts lower in the frame, are treated as farther through the water.
  float far = clamp((1.0 - luma(hazy)) * 0.65 + (1.0 - uv.y) * 0.35, 0.0, 1.0);
  vec3 absorbed = mix(seen, hazy, p_murk * far) * exp(-vec3(1.55, 0.50, 0.28) * (0.35 + far) * (0.35 + p_murk));
  vec3 water = mix(absorbed, p_water, p_murk * far * 0.7);
  float light = net(p * 3.4 + off * 20.0, t) * (0.35 + 0.65 * uv.y);
  float shaft = pow(max(noise(vec2(p.x * 5.0 + (1.0 - uv.y) * 1.3 + t * 0.18, t * 0.07)), 0.0), 3.0) * smoothstep(0.15, 1.0, uv.y);
  water += vec3(0.55, 0.95, 1.0) * (light * 0.55 + shaft * 0.16) * p_caustics;
  return premul(mix(seen, water, uIntensity), c.a);`,
  },

  'lq-morph': {
    top: `uniform float p_growth; uniform float p_folds; uniform float p_follow;
// The body being deformed is the picture's large shapes, not its fine detail: the renderer's blurred copy.
float broad(vec2 at) { return texture(uRelief, clamp(at, vec2(0.002), vec2(0.998))).r; }`,
    body: `
  vec2 p = uv * vec2(uAspect, 1.0);
  vec2 s = vec2(0.03 / uAspect, 0.03);
  vec2 edge = vec2(broad(uv + vec2(s.x, 0.0)) - broad(uv - vec2(s.x, 0.0)), broad(uv + vec2(0.0, s.y)) - broad(uv - vec2(0.0, s.y)));
  float steep = length(edge);
  // Continuous everywhere (it fades to nothing on flat areas instead of snapping to a direction), so nothing tears.
  vec2 across = edge / (steep + 0.045);
  vec2 along = vec2(-across.y, across.x);
  float strength = smoothstep(0.0, 0.09, steep);
  // Each region grows and relaxes in its own time, so the body never pulses as one.
  float life = 0.5 + 0.5 * sin(uPhase * 0.62 + noise(p * 2.3) * 12.566);
  float swell = (life - 0.35) * 0.075;
  float fold = sin(noise(p * p_folds * 0.75 + vec2(uPhase * 0.11, -uPhase * 0.07)) * 13.0 + uPhase * 0.8) * 0.026;
  vec2 shaped = (across * (swell + fold * 0.6) + along * fold * 0.5) * mix(0.35, 1.0, strength);
  vec2 free = (vec2(noise(p * 2.6 + uPhase * 0.23), noise(p * 2.6 - uPhase * 0.19 + 9.0)) - 0.5) * 0.07 * life;
  vec2 d = mix(free, shaped + free * 0.3, p_follow) * p_growth * uIntensity * 1.35;
  vec4 c = src(guarded(uv, d / vec2(uAspect, 1.0)));
  float crease = strength * smoothstep(0.014, 0.026, abs(fold)) * p_growth * uIntensity;
  return premul(straight(c) * (1.0 - 0.2 * crease), c.a);`,
  },

  'lq-viscous': {
    top: `uniform float p_viscosity; uniform float p_sag; uniform float p_drag; uniform float p_threshold; uniform float p_streak; uniform float p_clarity;`,
    body: `
  vec4 now = src(uv);
  if (uFresh > 0.5) return now;
  vec3 flow = texture(uMotion, uv).xyz;
  // Only movement the estimate is fairly sure of carries anything; doubtful blocks would smear the picture to mist.
  vec2 motion = (flow.xy - 0.5) * MOTION_RANGE * smoothstep(0.3, 0.7, flow.z);
  vec2 p = uv * vec2(uAspect, 1.0);
  // Version 2: controlled trails. The trail is a streak that FOLLOWS the movement that made it (three taps along the
  // movement, so it reads as a stroke with a direction), not a melt. Gravity is a gentle droop in a few strands.
  float column = noise(vec2(p.x * 26.0, p.y * 1.6 - uPhase * 0.25));
  float thread = 0.1 + 2.2 * column * column * column;
  vec2 sag = vec2((noise(p * 6.0 + uPhase * 0.4) - 0.5) * 0.0004, p_sag * 0.0042 * thread) * uFrames;
  vec2 carried = motion * p_drag * uNewFrame;
  vec2 from = uv + sag - carried;
  vec2 stride = carried * (0.6 + 1.4 * p_streak);
  vec4 past = texture(uHistory, clamp(from, vec2(0.0005), vec2(0.9995))) * 0.5
    + texture(uHistory, clamp(from - stride, vec2(0.0005), vec2(0.9995))) * 0.3
    + texture(uHistory, clamp(from - stride * 2.0, vec2(0.0005), vec2(0.9995))) * 0.2;
  // What was there differs from what the video shows there now only where something has left a trace.
  float trace = smoothstep(p_threshold, p_threshold * 2.2, distance(past.rgb, src(from).rgb));
  float moved = smoothstep(p_threshold, p_threshold * 2.2, distance(texture(uPrevious, uv).rgb, now.rgb)) * uNewFrame;
  float keep = pow(mix(0.78, 0.965, p_viscosity), uFrames);
  // Clarity caps how much of the past may replace the present, so the live picture always shows through the trail.
  float cap = mix(0.95, 0.62, p_clarity);
  float weight = clamp(max(trace, moved * 0.85) * keep, 0.0, cap) * uIntensity;
  return vec4(mix(now.rgb, past.rgb, weight), now.a);`,
  },

  'lq-feedback': {
    top: `uniform float p_persist; uniform float p_flow; uniform float p_refresh; uniform vec3 p_age;
${CURL}`,
    body: `
  vec4 now = src(uv);
  if (uFresh > 0.5) return now;
  vec2 p = uv * vec2(uAspect, 1.0);
  vec2 v = (curl(p * 2.4, uPhase * 0.7) + 0.5 * curl(p * 5.1 + 7.3, uPhase * 0.9)) * 0.0105 * p_flow * uFrames;
  vec4 past = texture(uHistory, clamp(uv - v / vec2(uAspect, 1.0), vec2(0.0005), vec2(0.9995)));
  // Pools: large drifting patches where the past stays, with the present showing clearly between them.
  float pool = smoothstep(0.42, 0.66, noise(p * 2.6 + curl(p * 1.3, uPhase * 0.4) * 0.35 + vec2(0.0, uPhase * 0.09)));
  float moving = smoothstep(0.05, 0.25, distance(texture(uPrevious, uv).rgb, now.rgb));
  float keep = pow(mix(0.86, 0.978, p_persist), uFrames) * mix(0.22, 1.0, pool) * (1.0 - p_refresh * moving);
  vec3 old = mix(past.rgb, past.rgb * (0.45 + 1.1 * p_age), 0.018 * uFrames);
  // Always a mix, never a sum, and never all past: it cannot build up to white or freeze the picture.
  return vec4(mix(now.rgb, old, clamp(keep, 0.0, 0.96) * uIntensity), now.a);`,
  },

  'lq-audiofluid': {
    top: `uniform float p_drops; uniform float p_stir; uniform float p_ripple; uniform float p_viscosity; uniform float p_depth; uniform float p_energy;
${OPTICS}`,
    body: `
  vec2 texel = 1.0 / vec2(textureSize(uSurface, 0));
  float right = texture(uSurface, uv + vec2(texel.x, 0.0)).r;
  float left = texture(uSurface, uv - vec2(texel.x, 0.0)).r;
  float up = texture(uSurface, uv + vec2(0.0, texel.y)).r;
  float down = texture(uSurface, uv - vec2(0.0, texel.y)).r;
  vec3 n = surfaceNormal(vec2(right - left, up - down) * 9.0, p_depth);
  // Expressiveness: from a barely-there shimmer (0) to a heavily bent picture with strong colour fringes (1).
  vec2 bend = n.xy * mix(0.03, 0.27, p_energy) * uIntensity;
  vec4 c = src(guarded(uv, bend));
  float fringe = mix(0.06, 0.3, p_energy);
  c.r = src(guarded(uv, bend * (1.0 + fringe))).r;
  c.b = src(guarded(uv, bend * (1.0 - fringe))).b;
  float height = texture(uSurface, uv).r;
  vec3 colour = straight(c) * (1.0 + clamp(height, -0.5, 0.5) * mix(0.1, 0.3, p_energy) * uIntensity);
  colour += vec3(0.7, 0.84, 1.0) * glint(n) * smoothstep(0.015, 0.2, 1.0 - n.z) * mix(0.3, 0.6, p_energy) * uIntensity;
  return premul(colour, c.a);`,
    // P2: height in r, velocity in g. A drop is a short push at a new place on each tick of the effect's clock.
    surface: `
  vec2 texel = 1.0 / vec2(textureSize(uSurface, 0));
  vec2 s = texture(uSurface, vUv).rg;
  float around = (texture(uSurface, vUv + vec2(texel.x, 0.0)).r + texture(uSurface, vUv - vec2(texel.x, 0.0)).r
    + texture(uSurface, vUv + vec2(0.0, texel.y)).r + texture(uSurface, vUv - vec2(0.0, texel.y)).r) * 0.25;
  float velocity = (s.g + (around - s.r) * 0.92) * mix(0.9935, 0.955, p_viscosity);
  float level = (s.r + velocity) * 0.9985;
  vec2 p = vUv * vec2(uAspect, 1.0);
  float tick = floor(uPhase * 1.6);
  float early = step(fract(uPhase * 1.6), 0.10);
  vec2 at = vec2((0.1 + 0.8 * hash(vec2(tick, 4.2))) * uAspect, 0.1 + 0.8 * hash(vec2(tick, 9.7)));
  // The energy control scales every push: at 0 a quiet surface, at 1 about three times the force.
  float force = mix(0.45, 1.45, p_energy);
  velocity += exp(-dot(p - at, p - at) * 900.0) * early * p_drops * 0.085 * force * force;
  vec2 spoon = vec2(uAspect, 1.0) * 0.5 + vec2(cos(uPhase * 1.1) * uAspect * 0.27, sin(uPhase * 1.46) * 0.27);
  velocity += exp(-dot(p - spoon, p - spoon) * 420.0) * p_stir * 0.011 * force;
  velocity += (noise(p * 46.0 + vec2(uPhase * 5.0, -uPhase * 4.0)) - 0.5) * p_ripple * 0.006 * force;
  outColor = vec4(clamp(level, -1.5, 1.5), clamp(velocity, -0.5, 0.5), 0.0, 1.0);`,
  },
};
