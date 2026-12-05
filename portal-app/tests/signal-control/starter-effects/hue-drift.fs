// @effect Starter Hue Drift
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
