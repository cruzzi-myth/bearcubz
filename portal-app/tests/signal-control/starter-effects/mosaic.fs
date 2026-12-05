// @effect Starter Mosaic
// @description Chunky square pixels
// @author Signal Control starter set
// @licence CC0
// @param float cells "Cells across" 8 160 40
vec4 mainEffect(vec2 uv) {
  vec2 grid = vec2(cells, cells / uAspect);
  vec2 q = (floor(uv * grid) + 0.5) / grid;
  return fxSrc(q);
}
