// @effect Starter Wave Warp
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
