// Parses an SVG with the browser's own XML parser (which runs nothing and loads nothing) and applies the policy to
// what the parser actually found, not to how it was spelled.
import { svgProblem } from '../lib/graphics';
import { SVG_NS, svgTreeProblem, MAX_SVG_ELEMENTS, MAX_SVG_DEPTH, type SvgNode } from '../lib/svgPolicy';

function toNode(element: Element, budget: { left: number }, depth: number): SvgNode {
  budget.left -= 1;
  const children: SvgNode[] = [];
  // Past the limits there is no need to read further: the policy refuses on what has been read.
  if (budget.left >= 0 && depth <= MAX_SVG_DEPTH) for (const child of element.children) { if (budget.left < 0) break; children.push(toNode(child, budget, depth + 1)); }
  return {
    name: element.localName, ns: element.namespaceURI ?? '',
    attrs: [...element.attributes].map((a) => ({ name: a.localName, value: a.value })),
    text: element.localName === 'style' && element.namespaceURI === SVG_NS ? element.textContent ?? '' : '',
    children,
  };
}

/** Why this SVG is refused, or null. */
export function checkSvg(source: string): string | null {
  const quick = svgProblem(source);
  if (quick) return quick;
  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  if (document.getElementsByTagName('parsererror').length || !document.documentElement) return 'it is not valid SVG';
  // A style sheet processing instruction can load a file from outside.
  for (const node of document.childNodes) if (node.nodeType === Node.PROCESSING_INSTRUCTION_NODE) return 'it loads a style sheet from outside the file';
  return svgTreeProblem(toNode(document.documentElement, { left: MAX_SVG_ELEMENTS + 1 }, 0));
}
