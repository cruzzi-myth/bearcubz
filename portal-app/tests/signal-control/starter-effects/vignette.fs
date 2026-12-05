// @effect Starter Breathing Vignette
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
