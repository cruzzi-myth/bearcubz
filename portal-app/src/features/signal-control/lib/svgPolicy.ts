// What a parsed SVG may contain. Imported artwork is only ever shown as an image (which runs no script and loads
// nothing), and it is also checked here, on the parsed document rather than on its spelling, so a namespace prefix or
// a CSS escape cannot hide anything. The expansion limit matters most: a tiny file that copies itself with <use> can
// stall the drawing of both windows. Pure — unit-tested in tests/security/signalControlOverlays.test.mjs.

export const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

export type SvgAttr = { name: string; value: string };
/** `name` is the local name (without any prefix); `text` is the element's own text content. */
export type SvgNode = { name: string; ns: string; attrs: SvgAttr[]; text: string; children: SvgNode[] };

export const MAX_SVG_ELEMENTS = 20_000;
/** Elements as drawn, after every <use> is expanded. */
export const MAX_SVG_EXPANDED = 60_000;
export const MAX_SVG_DEPTH = 200;
const MAX_BLUR = 250;

const ALLOWED = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'metadata', 'switch', 'symbol', 'use', 'view', 'style',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'textPath',
  'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'marker', 'image',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap',
  'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode',
  'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
  'animate', 'animateMotion', 'animateTransform', 'set', 'mpath',
]);
const ANIMATION = new Set(['animate', 'animateMotion', 'animateTransform', 'set']);
const INLINE_RASTER = /^data:image\/(?:png|jpe?g|webp|gif)[;,]/i;
const localRef = (value: string) => value.startsWith('#') || INLINE_RASTER.test(value);

/** Why a style sheet or presentation value is refused, or null. */
export function cssProblem(css: string): string | null {
  // Escapes and comments can spell "url" or "@import" in ways a text search misses.
  if (css.includes('\\')) return 'its styles use character escapes';
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@import|@namespace/i.test(bare)) return 'its styles import another file';
  if (/expression\s*\(|javascript\s*:|-moz-binding|behavior\s*:/i.test(bare)) return 'its styles contain script';
  if (/(?:image-set|image|cross-fade|src)\s*\(/i.test(bare)) return 'its styles load other pictures';
  for (const match of bare.matchAll(/url\(\s*(["']?)\s*([\s\S]*?)\1\s*\)/gi)) if (!localRef(match[2])) return 'its styles load something outside the file';
  return null;
}

const isForeignActive = (ns: string) => ns === XHTML_NS || ns === MATHML_NS;

/** Why this parsed SVG is refused, or null. */
export function svgTreeProblem(root: SvgNode): string | null {
  if (root.name !== 'svg' || root.ns !== SVG_NS) return 'it is not an SVG drawing';
  const ids = new Map<string, SvgNode>();
  let elements = 0;
  const walk = (node: SvgNode, depth: number): string | null => {
    elements += 1;
    if (elements > MAX_SVG_ELEMENTS) return `it has more than ${MAX_SVG_ELEMENTS.toLocaleString('en-US')} elements`;
    if (depth > MAX_SVG_DEPTH) return 'it is nested too deeply';
    if (isForeignActive(node.ns)) return 'it embeds web page content';
    // Editors keep their own notes in their own namespaces (Illustrator, Inkscape): those draw nothing.
    const drawn = node.ns === SVG_NS;
    if (drawn && !ALLOWED.has(node.name)) return `it contains a <${node.name.slice(0, 24)}> element`;
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();
      if (name.startsWith('on')) return 'it has event handlers';
      if ((name === 'href' || name === 'src') && !localRef(value)) return 'it links to something outside the file';
      if (/javascript\s*:/i.test(value.replace(/[\u0000- ]/g, ''))) return 'it contains a script link';
      if (drawn && (name === 'style' || /url\s*\(/i.test(value) || value.includes('\\u'))) {
        const why = cssProblem(value);
        if (why) return why;
      }
      if (drawn && ANIMATION.has(node.name) && name === 'attributename' && /^(?:[\w-]+:)?(?:href|on\w+)$/i.test(value)) return 'it animates a link or an event handler';
      if (drawn && name === 'stddeviation' && value.split(/[\s,]+/).some((v) => Number(v) > MAX_BLUR)) return 'its blur is too large to draw in time';
      if (drawn && name === 'id' && !ids.has(value)) ids.set(value, node);
    }
    if (drawn && node.name === 'style') {
      const why = cssProblem(node.text);
      if (why) return why;
    }
    for (const child of node.children) {
      const why = walk(child, depth + 1);
      if (why) return why;
    }
    return null;
  };
  const why = walk(root, 0);
  if (why) return why;

  // How much is really drawn once every <use> is expanded. A reference back to an ancestor is a loop.
  const sizes = new Map<SvgNode, number>();
  const open = new Set<SvgNode>();
  let loop = false;
  const expanded = (node: SvgNode, depth: number): number => {
    const known = sizes.get(node);
    if (known !== undefined) return known;
    if (open.has(node) || depth > MAX_SVG_DEPTH) { loop = true; return MAX_SVG_EXPANDED + 1; }
    open.add(node);
    let total = 1;
    for (const child of node.children) total = Math.min(MAX_SVG_EXPANDED + 1, total + expanded(child, depth + 1));
    // <use> draws its target again; patterns, markers and masks reached through url() are drawn once per user.
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase();
      const refs = name === 'href' && attr.value.startsWith('#') && (node.name === 'use' || node.name === 'pattern')
        ? [attr.value.slice(1)]
        : [...attr.value.matchAll(/url\(\s*["']?#([^"')\s]+)/gi)].map((m) => m[1]);
      for (const ref of refs) {
        const target = ids.get(ref);
        if (target && /^(?:use|pattern|marker|mask|filter|clipPath|fill|stroke|href|marker-start|marker-mid|marker-end|clip-path|style)$/i.test(name === 'href' ? node.name : name)) total = Math.min(MAX_SVG_EXPANDED + 1, total + expanded(target, depth + 1));
      }
    }
    open.delete(node);
    sizes.set(node, total);
    return total;
  };
  const drawnSize = expanded(root, 0);
  if (loop) return 'it refers to itself in a loop';
  if (drawnSize > MAX_SVG_EXPANDED) return 'it copies itself so many times that drawing it could stall the show';
  return null;
}
