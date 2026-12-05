// @effect Starter Posterize
// @description Reduces the picture to a few flat tones
// @author Signal Control starter set
// @licence CC0
// @param float levels "Tones" 2 12 4
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  c.rgb = floor(c.rgb * levels + 0.5) / levels;
  return c;
}
