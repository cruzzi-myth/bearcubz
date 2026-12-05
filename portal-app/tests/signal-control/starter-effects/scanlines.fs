// @effect Starter Scanlines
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
