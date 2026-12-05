// @effect Starter Mirror
// @description Reflects one half of the picture onto the other
// @author Signal Control starter set
// @licence CC0
// @param float centre "Centre" 0.2 0.8 0.5
vec4 mainEffect(vec2 uv) {
  vec2 q = uv;
  q.x = clamp(centre - abs(uv.x - centre), 0.0, 1.0);
  return fxSrc(q);
}
