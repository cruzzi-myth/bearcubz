// @effect Ink (glfx.js)
// @description Darkens edges as if outlined in ink
// @author Evan Wallace (adapted for Signal Control)
// @licence MIT
// @source https://github.com/evanw/glfx.js
// @notes Adapted from glfx.js src/filters/fun/ink.js (Copyright (C) 2011 Evan Wallace, MIT). The strength is raised to the fifth power as in the original. 25 reads per pixel.
// @param float strength "Strength" 0 1 0.25
vec4 mainEffect(vec2 uv) {
  vec2 dx = vec2(1.0 / uSize.x, 0.0);
  vec2 dy = vec2(0.0, 1.0 / uSize.y);
  vec4 color = fxSrc(uv);
  float bigTotal = 0.0;
  float smallTotal = 0.0;
  vec3 bigAverage = vec3(0.0);
  vec3 smallAverage = vec3(0.0);
  for (float x = -2.0; x <= 2.0; x += 1.0) {
    for (float y = -2.0; y <= 2.0; y += 1.0) {
      vec3 s = fxSrc(uv + dx * x + dy * y).rgb;
      bigAverage += s;
      bigTotal += 1.0;
      if (abs(x) + abs(y) < 2.0) {
        smallAverage += s;
        smallTotal += 1.0;
      }
    }
  }
  vec3 edge = max(vec3(0.0), bigAverage / bigTotal - smallAverage / smallTotal);
  float k = strength * strength * strength * strength * strength;
  return vec4(color.rgb - dot(edge, edge) * k * 100000.0, color.a);
}
