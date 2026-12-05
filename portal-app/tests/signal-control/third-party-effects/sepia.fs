// @effect Sepia (glfx.js)
// @description A reddish-brown tint like an old photograph
// @author Evan Wallace (adapted for Signal Control)
// @licence MIT
// @source https://github.com/evanw/glfx.js
// @notes Adapted from glfx.js src/filters/adjust/sepia.js (Copyright (C) 2011 Evan Wallace, MIT). Moved to Signal Control's single-pass form; the maths is unchanged.
// @param float amount "Amount" 0 1 1
vec4 mainEffect(vec2 uv) {
  vec4 color = fxSrc(uv);
  float r = color.r;
  float g = color.g;
  float b = color.b;
  color.r = min(1.0, (r * (1.0 - (0.607 * amount))) + (g * (0.769 * amount)) + (b * 0.189 * amount));
  color.g = min(1.0, (r * 0.349 * amount) + (g * (1.0 - (0.314 * amount))) + (b * 0.168 * amount));
  color.b = min(1.0, (r * 0.272 * amount) + (g * 0.534 * amount) + (b * (1.0 - (0.869 * amount))));
  return color;
}
