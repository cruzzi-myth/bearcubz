// @effect Zoom Blur (glfx.js)
// @description Blurs the picture away from a point, like radial motion blur
// @author Evan Wallace (adapted for Signal Control)
// @licence MIT
// @source https://github.com/evanw/glfx.js
// @notes Adapted from glfx.js src/filters/blur/zoomblur.js (Copyright (C) 2011 Evan Wallace, MIT). The shared random helper became a small local hash; the variable "sample" was renamed (a reserved word in newer GLSL). 41 reads per pixel.
// @param float centerX "Centre across" 0 1 0.5
// @param float centerY "Centre down" 0 1 0.5
// @param float strength "Strength" 0 1 0.3
float zbRandom(vec3 scale, float seed) {
  return fract(sin(dot(gl_FragCoord.xyz + seed, scale)) * 43758.5453 + seed);
}
vec4 mainEffect(vec2 uv) {
  vec4 color = vec4(0.0);
  float total = 0.0;
  vec2 toCenter = (vec2(centerX, centerY) - uv) * uSize;
  float offset = zbRandom(vec3(12.9898, 78.233, 151.7182), 0.0);
  for (float t = 0.0; t <= 40.0; t++) {
    float percent = (t + offset) / 40.0;
    float weight = 4.0 * (percent - percent * percent);
    vec4 s = fxSrc(uv + toCenter * percent * strength / uSize);
    s.rgb *= s.a;
    color += s * weight;
    total += weight;
  }
  vec4 outColor = color / total;
  outColor.rgb /= outColor.a + 0.00001;
  return outColor;
}
