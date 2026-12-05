// @effect Starter Edge Glow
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
