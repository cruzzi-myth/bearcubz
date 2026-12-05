// @effect Starter Duotone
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
