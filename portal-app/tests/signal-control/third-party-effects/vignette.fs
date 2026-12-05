// @effect Vignette (glfx.js)
// @description Darkens the edges like a camera lens
// @author Evan Wallace (adapted for Signal Control)
// @licence MIT
// @source https://github.com/evanw/glfx.js
// @notes Adapted from glfx.js src/filters/adjust/vignette.js (Copyright (C) 2011 Evan Wallace, MIT). Moved to Signal Control's single-pass form; the maths is unchanged.
// @param float size "Size" 0 1 0.5
// @param float amount "Amount" 0 1 0.5
vec4 mainEffect(vec2 uv) {
  vec4 color = fxSrc(uv);
  float dist = distance(uv, vec2(0.5, 0.5));
  color.rgb *= smoothstep(0.8, size * 0.799, dist * (amount + size));
  return color;
}
