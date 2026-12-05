// External effects, first format (Stage F): a single-pass GLSL fragment program, either in Signal Control's own small form or as a
// single-pass ISF (Interactive Shader Format) file. Pure: it reads text and returns either an effect definition plus the GLSL to
// wrap, or the reasons it was refused. It compiles nothing and runs nothing; the browser-side check (engine/customEffects.ts) does
// that, off-air, before an effect may go on air.
//
// What is NOT supported, on purpose, and said plainly when a file needs it: multi-pass ISF, persistent buffers, audio inputs
// (use the audio links on the parameters instead), image inputs beyond the picture, `#extension`, textures other than the picture,
// `while` and `do` loops, loops without a small constant bound, scripts of any kind, and anything that fetches over the network
// (a shader cannot: there is no way to ask).
import { type EffectDefinition, type ParamDef, bool, choice, color, float } from './define.ts';

export const CUSTOM_LIMITS = { maxBytes: 64 * 1024, maxParams: 12, maxLoopBound: 64, maxReadsPerPixel: 256, maxNameLength: 48, maxMenuItems: 12 } as const;
export type CustomFormat = 'isf' | 'glsl';
export type CustomLicense = { author: string; licence: string; source: string; notes: string };
export const NO_LICENSE: CustomLicense = { author: '', licence: '', source: '', notes: '' };

export type CustomSpec = {
  id: string;
  name: string;
  format: CustomFormat;
  description: string;
  category: string;
  params: ParamDef[];
  /** Goes before `vec4 effect(vec2 uv)` in the shader (declarations, helpers, the user's code). */
  uniforms: string;
  /** The body of `vec4 effect(vec2 uv)`. */
  body: string;
  license: CustomLicense;
  /** From the source alone: 1 (trivial) to 5 (heavy). The off-air check measures it for real. */
  cost: number;
  /** Texture reads per pixel, worst case. */
  reads: number;
  warnings: string[];
};
export type ParseResult = { ok: true; spec: CustomSpec } | { ok: false; errors: string[] };

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;
const RESERVED = /^(u[A-Z]|isf_|gl_|p_|fx[A-Z]|effect$|main$|src$|straight$|premul$|luma$|hash$|noise$)/;
const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 22) || 'effect';
const fnv = (text: string): string => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');

/** What a shader may not contain, whatever its format. Returns the reasons (empty when acceptable). */
/** The host values an effect may read: the animation clock, the picture's size and aspect, and the effect's own strength. Everything else beginning u + a capital belongs to the host. */
export const HOST_NAMES: ReadonlySet<string> = new Set(['uPhase', 'uSize', 'uAspect', 'uIntensity']);
/**
 * How many times a `for (init; cond; step)` runs, worked out from its own start, limit and step, or NaN when it cannot be worked out from plain numbers
 * (then the loop is refused). Handles `int` and `float` counters, `<` and `<=`, `>` and `>=` counting down, `i++`, `++i`, `i--`, `i += c`, `i -= c`, and
 * negative or fractional starts. It used to read the limit alone, so a loop from -1000 to 2 was counted as 2 trips; that is the hole this closes.
 */
export function tripCount(init: string, cond: string, step: string): number {
  const num = '(-?\\s*\\d+(?:\\.\\d*)?|-?\\s*\\.\\d+)'; const v = (s: string) => Number(s.replace(/\s+/g, ''));
  const i = new RegExp(`^\\s*(?:(?:int|float|uint)\\s+)?([A-Za-z_]\\w*)\\s*=\\s*${num}\\s*$`).exec(init); if (!i) return NaN;
  const name = i[1]; const start = v(i[2]);
  const c = new RegExp(`^\\s*${name}\\s*(<=|<|>=|>)\\s*${num}\\s*$`).exec(cond); if (!c) return NaN;
  const op = c[1]; const limit = v(c[2]);
  let delta = NaN; const s = step.trim();
  if (new RegExp(`^(?:${name}\\s*\\+\\+|\\+\\+\\s*${name})$`).test(s)) delta = 1;
  else if (new RegExp(`^(?:${name}\\s*--|--\\s*${name})$`).test(s)) delta = -1;
  else { const p = new RegExp(`^${name}\\s*([+-])=\\s*${num}$`).exec(s); if (p) delta = (p[1] === '-' ? -1 : 1) * v(p[2]); }
  if (!Number.isFinite(start) || !Number.isFinite(limit) || !Number.isFinite(delta) || delta === 0) return NaN;
  const up = op === '<' || op === '<='; if (up !== delta > 0) return NaN; // counting the wrong way would never end (or never start): refuse
  const span = up ? limit - start : start - limit; if (span < 0) return 0;
  const steps = span / Math.abs(delta); const whole = Math.floor(steps + 1e-9);
  return (op === '<' || op === '>') ? (Math.abs(steps - whole) < 1e-9 ? whole : whole + 1) : whole + 1;
}

export function checkCode(code: string, allowedIdentifiers: ReadonlySet<string> = HOST_NAMES): { errors: string[]; reads: number; loops: number } {
  const clean = stripComments(code);
  const errors: string[] = [];
  const forbid = (re: RegExp, why: string) => { if (re.test(clean)) errors.push(why); };
  forbid(/#\s*extension\b/, 'It asks for a GLSL extension (#extension), which is not allowed.');
  forbid(/#\s*version\b/, 'It sets its own #version. Remove it: the effect is placed in a WebGL2 shader for you.');
  forbid(/#\s*include\b/, '#include is not supported: put everything in the one file.');
  forbid(/#\s*pragma\b/, '#pragma is not supported.');
  forbid(/\bsampler(2D|3D|Cube|2DArray|2DShadow)\b/, 'It declares its own texture (sampler). The only picture an effect can read is the one it is given.');
  forbid(/\btexelFetch\b|\btextureGrad\b|\btextureLod\b|\btextureProj\b|\btextureSize\b|\btexture2D\b|\btexture\s*\(/, 'It reads textures directly. Read the picture with the provided function only.');
  forbid(/\bwhile\s*\(/, 'It uses a while loop: only for loops with a small constant bound are allowed.');
  forbid(/\bdo\s*\{/, 'It uses a do loop: only for loops with a small constant bound are allowed.');
  forbid(/\bgl_(?!FragCoord|FragColor)\w+/, 'It uses a built-in this version does not provide (only gl_FragCoord and gl_FragColor).');
  forbid(/\bimage[1-3]D\b|\bimageLoad\b|\bimageStore\b|\batomic\w*\b|\bbarrier\s*\(/, 'It uses image or atomic operations, which WebGL2 fragment shaders do not have.');
  forbid(/\bin\s+(?:highp|mediump|lowp)?\s*\w+\s+\w+\s*;|\bout\s+(?:highp|mediump|lowp)?\s*\w+\s+\w+\s*;/, 'It declares its own inputs or outputs.');
  // Loops: every for needs a constant bound of at most 64; nested loops multiply.
  const loops = [...clean.matchAll(/\bfor\s*\(([^;]*);([^;]*);([^)]*)\)/g)];
  let product = 1;
  let worstProduct = 1;
  for (const m of loops) {
    const n = tripCount(m[1], m[2], m[3]);
    if (!Number.isFinite(n)) { errors.push(`A for loop has no constant upper bound (“${m[0].slice(0, 40)}”). Write it as: for (int i = 0; i < 8; i++), with plain numbers for the start, the limit and the step.`); continue; }
    if (n > CUSTOM_LIMITS.maxLoopBound) errors.push(`A for loop runs ${n} times; the most allowed is ${CUSTOM_LIMITS.maxLoopBound}.`);
    product *= Math.max(1, n); worstProduct = Math.max(worstProduct, product);
  }
  const reads = (clean.match(/\bfxSrc\s*\(|\bIMG_(?:THIS_)?(?:NORM_)?PIXEL\s*\(/g) ?? []).length;
  const estimated = loops.length ? reads * Math.min(worstProduct, CUSTOM_LIMITS.maxLoopBound * 4) : reads;
  if (estimated > CUSTOM_LIMITS.maxReadsPerPixel) errors.push(`It reads the picture up to ${estimated} times per pixel; the most allowed is ${CUSTOM_LIMITS.maxReadsPerPixel}.`);
  // Identifiers that would collide with the host.
  for (const id of new Set(clean.match(/\b(?:u[A-Z]\w*)/g) ?? [])) if (!allowedIdentifiers.has(id)) errors.push(`It uses the name “${id}”, which is reserved for the host.`);
  return { errors, reads: estimated, loops: loops.length };
}

const costFrom = (reads: number, loops: number, params: number): number => Math.min(5, Math.max(1, 1 + Math.ceil(reads / 10) + (loops ? 1 : 0) + (params > 8 ? 1 : 0)));

// ---------------------------------------------------------------- Signal Control's own form
// // @effect  Name          // @description  text         // @author A   // @licence CC0   // @source https://…   // @category Distortion
// // @param float amount "Amount" 0 1 0.5     // @param bool flip "Flip" true     // @param color tint "Tint" #ff00aa     // @param choice mode "Mode" a|b|c b
// vec4 mainEffect(vec2 uv) { vec4 c = fxSrc(uv); return c; }      // straight (not premultiplied) colour in and out
const TAGS = /^\s*\/\/\s*@(\w+)\s+(.*)$/;

function parseGlsl(text: string, fileName: string): ParseResult {
  const meta: Record<string, string> = {};
  const raw: { id: string; label: string; type: string; rest: string[] }[] = [];
  const errors: string[] = [];
  for (const line of text.split('\n')) {
    const m = TAGS.exec(line);
    if (!m) continue;
    if (m[1] === 'param') {
      const p = /^(float|bool|color|choice)\s+(\w+)\s+"([^"]{1,40})"\s*(.*)$/.exec(m[2].trim());
      if (!p) { errors.push(`A @param line is not understood: “${line.trim().slice(0, 70)}”. Write: // @param float name "Label" min max default`); continue; }
      raw.push({ type: p[1], id: p[2], label: p[3], rest: p[4].trim().split(/\s+/).filter(Boolean) });
    } else meta[m[1]] = m[2].trim();
  }
  const params: ParamDef[] = [];
  for (const r of raw) {
    if (!NAME.test(r.id) || RESERVED.test(r.id)) { errors.push(`The parameter name “${r.id}” is not allowed (letters, digits and _, starting with a letter, at most 24 long; names beginning u + capital, isf_, gl_ or p_ are reserved).`); continue; }
    if (params.some((p) => p.id === r.id)) { errors.push(`The parameter “${r.id}” is declared twice.`); continue; }
    if (r.type === 'float') {
      const [lo, hi, def] = r.rest.map(Number);
      if (![lo, hi, def].every(Number.isFinite) || lo >= hi) { errors.push(`The float “${r.id}” needs min max default with min below max.`); continue; }
      params.push(float(r.id, r.label, lo, hi, Math.min(hi, Math.max(lo, def)), (hi - lo) / 100));
    } else if (r.type === 'bool') params.push(bool(r.id, r.label, r.rest[0] !== 'false' && r.rest[0] !== '0'));
    else if (r.type === 'color') params.push(color(r.id, r.label, /^#[0-9a-fA-F]{6}$/.test(r.rest[0] ?? '') ? r.rest[0].toLowerCase() : '#ffffff'));
    else {
      const options = (r.rest[0] ?? '').split('|').map((s) => s.trim()).filter(Boolean).slice(0, CUSTOM_LIMITS.maxMenuItems);
      if (options.length < 2) { errors.push(`The choice “${r.id}” needs at least two options separated by |.`); continue; }
      params.push(choice(r.id, r.label, options, options.includes(r.rest[1] ?? '') ? r.rest[1] : options[0]));
    }
  }
  if (params.length > CUSTOM_LIMITS.maxParams) errors.push(`It has ${params.length} parameters; the most allowed is ${CUSTOM_LIMITS.maxParams}.`);
  if (!/\bvec4\s+mainEffect\s*\(\s*vec2\s+\w+\s*\)/.test(stripComments(text))) errors.push('It does not define `vec4 mainEffect(vec2 uv)`.');
  const check = checkCode(text);
  errors.push(...check.errors);
  if (/\buniform\b/.test(stripComments(text))) errors.push('Declare parameters with // @param lines, not with uniform.');
  if (/\bvoid\s+main\s*\(/.test(stripComments(text))) errors.push('Remove `void main()`: define `vec4 mainEffect(vec2 uv)` instead.');
  if (errors.length) return { ok: false, errors };
  const name = (meta.effect ?? fileName.replace(/\.[^.]+$/, '')).slice(0, CUSTOM_LIMITS.maxNameLength) || 'Custom effect';
  const defines = params.map((p) => (p.type === 'color' ? `uniform vec3 p_${p.id};\n#define ${p.id} p_${p.id}` : p.type === 'bool' ? `uniform float p_${p.id};\n#define ${p.id} (p_${p.id} > 0.5)` : p.type === 'choice' ? `uniform float p_${p.id};\n#define ${p.id} int(p_${p.id} + 0.5)` : `uniform float p_${p.id};\n#define ${p.id} p_${p.id}`)).join('\n');
  const uniforms = `${defines}\nvec4 fxSrc(vec2 c) { vec4 p = src(c); return vec4(straight(p), p.a); }\n${text.replace(/^\s*\/\/\s*@.*$/gm, '')}`;
  return {
    ok: true,
    spec: {
      id: `x-${slug(name)}-${fnv(text)}`.slice(0, 40), name, format: 'glsl', description: meta.description ?? '', category: meta.category ?? 'Custom', params, uniforms,
      body: 'vec4 r = mainEffect(uv);\n  return premul(r.rgb, r.a);', license: { author: meta.author ?? '', licence: meta.licence ?? meta.license ?? '', source: meta.source ?? '', notes: meta.notes ?? '' },
      cost: costFrom(check.reads, check.loops, params.length), reads: check.reads, warnings: [],
    },
  };
}

// ---------------------------------------------------------------- ISF (single pass)
type IsfInput = { NAME?: string; TYPE?: string; LABEL?: string; MIN?: number; MAX?: number; DEFAULT?: unknown; VALUES?: number[]; LABELS?: string[] };

function parseIsf(text: string, fileName: string): ParseResult {
  const open = text.indexOf('/*');
  const close = text.indexOf('*/', open + 2);
  if (open < 0 || open > 8 || close < 0) return { ok: false, errors: ['An ISF file starts with a comment holding a JSON description (/*{ … }*/); this one does not.'] };
  let head: { DESCRIPTION?: string; CREDIT?: string; CATEGORIES?: string[]; INPUTS?: IsfInput[]; PASSES?: unknown[]; ISFVSN?: string };
  try { head = JSON.parse(text.slice(open + 2, close)); } catch { return { ok: false, errors: ['The JSON description at the top of this ISF file cannot be read.'] }; }
  const errors: string[] = []; const warnings: string[] = [];
  if (Array.isArray(head.PASSES) && head.PASSES.length > 1) errors.push(`It has ${head.PASSES.length} passes. This version runs single-pass ISF only.`);
  if (Array.isArray(head.PASSES) && head.PASSES.some((p) => p && typeof p === 'object' && ('PERSISTENT' in p || 'TARGET' in p))) errors.push('It uses a persistent buffer or a named render target. This version runs single-pass ISF only.');
  const code = text.slice(close + 2);
  const params: ParamDef[] = []; const defines: string[] = [];
  let hasImage = false;
  for (const input of (head.INPUTS ?? []).slice(0, 64)) {
    const id = String(input.NAME ?? '');
    const type = String(input.TYPE ?? '');
    if (type === 'image') { if (!hasImage) { hasImage = true; continue; } errors.push('It has more than one image input. An effect can read only the picture it is given.'); continue; }
    if (type === 'audio' || type === 'audioFFT') { errors.push('It reads audio directly. Use the audio links on its parameters instead (the effect itself cannot read audio in this version).'); continue; }
    if (!NAME.test(id) || RESERVED.test(id)) { errors.push(`The input name “${id}” is not allowed.`); continue; }
    const label = String(input.LABEL ?? id).slice(0, 40);
    if (type === 'float') {
      const lo = Number.isFinite(input.MIN) ? Number(input.MIN) : 0; const hi = Number.isFinite(input.MAX) ? Number(input.MAX) : 1;
      const def = typeof input.DEFAULT === 'number' ? input.DEFAULT : lo;
      if (lo >= hi) { errors.push(`The input “${id}” has a minimum that is not below its maximum.`); continue; }
      params.push(float(id, label, lo, hi, Math.min(hi, Math.max(lo, def)), (hi - lo) / 100));
      defines.push(`uniform float p_${id};\n#define ${id} p_${id}`);
    } else if (type === 'bool') {
      params.push(bool(id, label, input.DEFAULT === true || input.DEFAULT === 1));
      defines.push(`uniform float p_${id};\n#define ${id} (p_${id} > 0.5)`);
    } else if (type === 'long') {
      const values = (Array.isArray(input.VALUES) ? input.VALUES : []).filter((v) => Number.isFinite(v)).slice(0, CUSTOM_LIMITS.maxMenuItems);
      const labels = (Array.isArray(input.LABELS) ? input.LABELS : values.map(String)).slice(0, values.length).map((l) => String(l).slice(0, 30));
      if (values.length < 2) { errors.push(`The menu “${id}” needs at least two values.`); continue; }
      const index = Math.max(0, values.indexOf(Number(input.DEFAULT)));
      params.push(choice(id, label, labels, labels[index]));
      const chain = values.map((v, i) => (i === 0 ? `if (i < 0.5) return ${Math.trunc(v)};` : `else if (i < ${i}.5) return ${Math.trunc(v)};`)).join(' ');
      defines.push(`uniform float p_${id};\nint isf_long_${id}(float i) { ${chain} return ${Math.trunc(values[values.length - 1])}; }\n#define ${id} isf_long_${id}(p_${id})`);
    } else if (type === 'color') {
      const d = Array.isArray(input.DEFAULT) ? (input.DEFAULT as number[]) : [1, 1, 1, 1];
      params.push(color(id, label, `#${hex2(d[0] ?? 1)}${hex2(d[1] ?? 1)}${hex2(d[2] ?? 1)}`));
      defines.push(`uniform vec3 p_${id};\n#define ${id} vec4(p_${id}, 1.0)`);
    } else if (type === 'point2D') {
      const d = Array.isArray(input.DEFAULT) ? (input.DEFAULT as number[]) : [0.5, 0.5];
      params.push(float(`${id}_x`, `${label} (across)`, 0, 1, d[0] ?? 0.5, 0.01), float(`${id}_y`, `${label} (up)`, 0, 1, d[1] ?? 0.5, 0.01));
      defines.push(`uniform float p_${id}_x;\nuniform float p_${id}_y;\n#define ${id} (vec2(p_${id}_x, p_${id}_y) * uSize)`);
      warnings.push(`“${label}” is a point: it becomes two sliders, across and up.`);
    } else if (type === 'event') warnings.push(`The event input “${id}” is ignored (a button cannot be pressed in an effect).`);
    else errors.push(`The input “${id}” has a type (${type || 'none'}) this version does not support.`);
  }
  if (params.length > CUSTOM_LIMITS.maxParams) errors.push(`It has ${params.length} parameters; the most allowed is ${CUSTOM_LIMITS.maxParams}.`);
  if (!/\bvoid\s+main\s*\(\s*\)/.test(stripComments(code))) errors.push('It does not define `void main()`.');
  const check = checkCode(code);
  errors.push(...check.errors);
  if (/\buniform\b/.test(stripComments(code))) errors.push('Its code declares uniforms. In ISF, inputs are declared in the JSON description only.');
  if (errors.length) return { ok: false, errors };
  const name = (head.CREDIT && !/^\s*$/.test(fileName) ? fileName.replace(/\.[^.]+$/, '') : fileName.replace(/\.[^.]+$/, '')).slice(0, CUSTOM_LIMITS.maxNameLength) || 'Custom effect';
  const uniforms = [
    defines.join('\n'),
    'vec2 isf_uv; vec4 isf_out;',
    'vec4 isf_src(vec2 c) { vec4 p = src(c); return vec4(straight(p), p.a); }',
    '#define IMG_THIS_NORM_PIXEL(i) isf_src(isf_uv)', '#define IMG_NORM_PIXEL(i, c) isf_src(c)', '#define IMG_THIS_PIXEL(i) isf_src(isf_uv)', '#define IMG_PIXEL(i, c) isf_src((c) / uSize)',
    '#define TIME uPhase', '#define TIMEDELTA 0.0333', '#define FRAMEINDEX 0', '#define RENDERSIZE uSize', '#define isf_FragNormCoord isf_uv', '#define gl_FragColor isf_out', '#define PI 3.14159265358979', '#define TWO_PI 6.28318530717959',
    code.replace(/\bvoid\s+main\s*\(\s*\)/, 'void isf_main()'),
  ].join('\n');
  return {
    ok: true,
    spec: {
      id: `x-${slug(name)}-${fnv(text)}`.slice(0, 40), name, format: 'isf', description: String(head.DESCRIPTION ?? '').slice(0, 240), category: Array.isArray(head.CATEGORIES) && head.CATEGORIES[0] ? String(head.CATEGORIES[0]).slice(0, 30) : 'Custom', params, uniforms,
      body: 'isf_uv = uv; isf_out = vec4(0.0);\n  isf_main();\n  return premul(isf_out.rgb, isf_out.a);',
      license: { author: String(head.CREDIT ?? '').slice(0, 120), licence: '', source: '', notes: '' }, cost: costFrom(check.reads, check.loops, params.length), reads: check.reads, warnings,
    },
  };
}

/** Reads a file offered as an external effect. Never executes anything. */
export function parseCustomEffect(text: string, fileName: string): ParseResult {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, errors: ['The file is empty.'] };
  if (text.length > CUSTOM_LIMITS.maxBytes) return { ok: false, errors: [`The file is ${(text.length / 1024).toFixed(0)} KB; the most allowed is ${CUSTOM_LIMITS.maxBytes / 1024} KB.`] };
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) return { ok: false, errors: ['This is not a text file.'] };
  const isf = /^\s*\/\*\s*\{/.test(text);
  return isf ? parseIsf(text, fileName) : parseGlsl(text, fileName);
}

/** The effect definition the registry and the pipeline use. A custom effect shares the flash limiter and is held to one instance: nothing here can be proven not to raise brightness. */
export function definitionOf(spec: CustomSpec, measuredCostMs?: number): EffectDefinition {
  return {
    id: spec.id, version: 1, adapter: 'external-glsl', name: spec.name, collection: 'custom', group: 'texture', cost: spec.cost, optional: true, brightens: true, maxCopies: 3, usesSpeed: true, intensity: 1,
    params: spec.params, hint: `${spec.description || 'An external effect.'}${spec.license.licence ? ` Licence: ${spec.license.licence}.` : ''}${measuredCostMs ? ` Measured ${measuredCostMs.toFixed(1)} ms.` : ''}`.slice(0, 300),
  };
}
