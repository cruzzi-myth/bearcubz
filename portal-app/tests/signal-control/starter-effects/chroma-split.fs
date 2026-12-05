// @effect Starter Chroma Split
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
