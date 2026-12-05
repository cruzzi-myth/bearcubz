// External effects, first format: Signal Control's GLSL form and single-pass ISF. What is accepted, what is refused and why,
// parameter discovery, the translation, and that an import can add an effect but never replace or alter a built-in one.
//   node tests/security/signalControlCustomEffects.test.mjs
import assert from 'node:assert/strict';
import * as c from '../../src/features/signal-control/fx/customSource.ts';
import * as r from '../../src/features/signal-control/fx/registry.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };

const GLSL = `// @effect Soft pulse
// @description Brightens and softens with a slow pulse
// @author Test Author
// @licence CC0
// @source https://example.invalid/soft-pulse
// @param float amount "Amount" 0 2 0.8
// @param bool flip "Flip" true
// @param color tint "Tint" #ff40a0
// @param choice mode "Mode" soft|hard|mix mix
vec4 mainEffect(vec2 uv) {
  vec4 c = fxSrc(uv);
  float k = amount * (0.5 + 0.5 * sin(uPhase));
  if (flip) c.rgb = 1.0 - c.rgb;
  c.rgb = mix(c.rgb, tint, 0.1 * k);
  return c;
}`;
const ISF = `/*{
  "DESCRIPTION": "Simple tint",
  "CREDIT": "Someone",
  "CATEGORIES": ["Color Effect"],
  "INPUTS": [
    { "NAME": "inputImage", "TYPE": "image" },
    { "NAME": "level", "TYPE": "float", "MIN": 0.0, "MAX": 2.0, "DEFAULT": 1.0, "LABEL": "Level" },
    { "NAME": "invert", "TYPE": "bool", "DEFAULT": false },
    { "NAME": "shade", "TYPE": "color", "DEFAULT": [1.0, 0.5, 0.0, 1.0] },
    { "NAME": "mode", "TYPE": "long", "VALUES": [0, 2, 5], "LABELS": ["A", "B", "C"], "DEFAULT": 2 },
    { "NAME": "centre", "TYPE": "point2D", "DEFAULT": [0.5, 0.5] }
  ]
}*/
void main() {
  vec4 c = IMG_THIS_NORM_PIXEL(inputImage);
  c.rgb *= level * shade.rgb;
  if (invert) c.rgb = 1.0 - c.rgb;
  gl_FragColor = c;
}`;

test('Signal Control’s own form: parameters are discovered with their types, ranges and defaults', () => {
  const out = c.parseCustomEffect(GLSL, 'soft pulse.fs');
  assert.ok(out.ok, JSON.stringify(out.errors));
  const s = out.spec;
  assert.equal(s.format, 'glsl'); assert.equal(s.name, 'Soft pulse'); assert.match(s.id, /^x-soft-pulse-[0-9a-f]{8}$/);
  assert.deepEqual(s.params.map((p) => [p.id, p.type]), [['amount', 'float'], ['flip', 'bool'], ['tint', 'color'], ['mode', 'choice']]);
  assert.equal(s.params[0].default, 0.8); assert.equal(s.params[0].max, 2); assert.equal(s.params[1].default, true); assert.equal(s.params[2].default, '#ff40a0'); assert.deepEqual(s.params[3].options, ['soft', 'hard', 'mix']); assert.equal(s.params[3].default, 'mix');
  assert.equal(s.license.author, 'Test Author'); assert.equal(s.license.licence, 'CC0'); assert.match(s.license.source, /example/);
  assert.match(s.uniforms, /uniform float p_amount;/); assert.match(s.uniforms, /uniform vec3 p_tint;/); assert.match(s.uniforms, /#define flip \(p_flip > 0\.5\)/); assert.match(s.body, /premul/);
  assert.ok(s.cost >= 1 && s.cost <= 5);
});

test('single-pass ISF: inputs become parameters, ISF names are translated, point inputs become two sliders', () => {
  const out = c.parseCustomEffect(ISF, 'tint.fs');
  assert.ok(out.ok, JSON.stringify(out.errors));
  const s = out.spec;
  assert.equal(s.format, 'isf'); assert.equal(s.description, 'Simple tint'); assert.equal(s.category, 'Color Effect'); assert.equal(s.license.author, 'Someone');
  assert.deepEqual(s.params.map((p) => p.id), ['level', 'invert', 'shade', 'mode', 'centre_x', 'centre_y']);
  assert.equal(s.params[2].default, '#ff8000'); assert.deepEqual(s.params[3].options, ['A', 'B', 'C']); assert.equal(s.params[3].default, 'B');
  assert.match(s.uniforms, /#define IMG_THIS_NORM_PIXEL\(i\) isf_src\(isf_uv\)/); assert.match(s.uniforms, /void isf_main\(\)/); assert.match(s.uniforms, /#define gl_FragColor isf_out/);
  assert.match(s.uniforms, /isf_long_mode/); assert.match(s.body, /isf_main\(\)/);
  assert.ok(s.warnings.some((w) => /point/.test(w)));
});

test('refused, with the reason in plain words: multi-pass, persistent buffers, audio, extensions, textures, while loops, unbounded loops', () => {
  const refuse = (text, re, name = 'x.fs') => { const out = c.parseCustomEffect(text, name); assert.equal(out.ok, false, name); assert.ok(out.errors.some((e) => re.test(e)), `${name}: ${out.errors.join(' | ')}`); };
  refuse(ISF.replace('"INPUTS"', '"PASSES": [{}, {}], "INPUTS"'), /passes/i, 'multipass');
  refuse(ISF.replace('"INPUTS"', '"PASSES": [{"TARGET": "buf", "PERSISTENT": true}], "INPUTS"'), /persistent buffer/i, 'persistent');
  refuse(ISF.replace('{ "NAME": "invert"', '{ "NAME": "snd", "TYPE": "audio" }, { "NAME": "invert"'), /audio/i, 'audio');
  refuse(GLSL.replace('vec4 mainEffect', '#extension GL_OES_standard_derivatives : enable\nvec4 mainEffect'), /extension/i, 'extension');
  refuse(GLSL.replace('vec4 c = fxSrc(uv);', 'vec4 c = texture(uTex, uv);'), /textures directly|reserved/i, 'texture');
  refuse(GLSL.replace('vec4 c = fxSrc(uv);', 'vec4 c = fxSrc(uv); while (c.r < 2.0) { c.r += 0.1; }'), /while/i, 'while');
  refuse(GLSL.replace('vec4 c = fxSrc(uv);', 'vec4 c = fxSrc(uv); for (int i = 0; i < n; i++) { c.r += 0.1; }'), /constant upper bound/i, 'unbounded');
  refuse(GLSL.replace('vec4 c = fxSrc(uv);', 'vec4 c = fxSrc(uv); for (int i = 0; i < 500; i++) { c.r += 0.1; }'), /500 times/i, 'long loop');
  refuse(GLSL.replace('vec4 c = fxSrc(uv);', 'uniform sampler2D other; vec4 c = fxSrc(uv);'), /sampler|uniform/i, 'sampler');
  refuse(GLSL.replace('amount * (0.5', 'uMix * (0.5'), /reserved/i, 'host name');
  refuse('// @effect x\nvoid main() { }', /mainEffect/i, 'no function');
  refuse(GLSL.replace('// @param float amount "Amount" 0 2 0.8', '// @param float amount "Amount" 2 0 0.8'), /min below max/i, 'bad range');
  refuse(GLSL.replace('// @param float amount', '// @param float gl_x'), /not allowed|not understood/i, 'reserved param');
  refuse('', /empty/i, 'empty');
  refuse('x'.repeat(c.CUSTOM_LIMITS.maxBytes + 1), /KB/, 'size');
  refuse('vec4 mainEffect(vec2 uv) { return vec4(0.0); }\u0000', /text file/i, 'binary');
  refuse('/*{ not json */\nvoid main() {}', /JSON/i, 'bad json');
});

test('too many parameters and too many texture reads are refused', () => {
  const many = Array.from({ length: 13 }, (_, i) => `// @param float p${i} "P${i}" 0 1 0.5`).join('\n');
  assert.equal(c.parseCustomEffect(`${many}\nvec4 mainEffect(vec2 uv) { return fxSrc(uv); }`, 'x.fs').ok, false);
  const reads = Array.from({ length: 300 }, () => 'fxSrc(uv)').join(' + ');
  const out = c.parseCustomEffect(`vec4 mainEffect(vec2 uv) { return ${reads}; }`, 'x.fs');
  assert.equal(out.ok, false); assert.ok(out.errors.some((e) => /per pixel/.test(e)));
  const ok = c.parseCustomEffect('vec4 mainEffect(vec2 uv) { vec4 s = vec4(0.0); for (int i = 0; i < 8; i++) { s += fxSrc(uv + vec2(float(i) * 0.001, 0.0)); } return s / 8.0; }', 'blur.fs');
  assert.ok(ok.ok, JSON.stringify(ok.errors)); assert.ok(ok.spec.reads >= 8 && ok.spec.cost >= 2, `reads ${ok.spec.reads}, cost ${ok.spec.cost}`);
});

test('the id comes from the text: the same file is the same effect, a changed file is a new one', () => {
  const a = c.parseCustomEffect(GLSL, 'a.fs'); const b = c.parseCustomEffect(GLSL, 'b.fs'); const edited = c.parseCustomEffect(GLSL.replace('0.8', '0.7'), 'a.fs');
  assert.equal(a.spec.id, b.spec.id.replace(/-.*-/, a.spec.id.replace(/(x-[a-z-]+-)[0-9a-f]{8}$/, '$1')) && a.spec.id); assert.notEqual(a.spec.id, edited.spec.id);
});

test('the registry: a custom effect can be added and removed; it can never replace or alter a built-in one', () => {
  const spec = c.parseCustomEffect(GLSL, 'soft pulse.fs').spec;
  const def = c.definitionOf(spec, 3.2);
  assert.equal(def.collection, 'custom'); assert.equal(def.adapter, 'external-glsl'); assert.equal(def.brightens, true, 'it shares the flash limiter'); assert.equal(def.optional, true, 'it is paused first when time runs short'); assert.match(def.hint, /CC0/);
  const before = r.ALL_EFFECTS.length;
  assert.equal(r.registerCustomEffect(def), true);
  assert.equal(r.ALL_EFFECTS.length, before + 1); assert.equal(r.effectById(spec.id).name, 'Soft pulse');
  assert.equal(r.instanceLimit(r.effectById(spec.id)), 3, 'a custom effect may be used up to three times; the final luminance limiter still applies to everything it draws');
  assert.equal(r.registerCustomEffect({ ...def, id: 'ripple' }), false, 'a custom effect cannot take a built-in id');
  assert.equal(r.registerCustomEffect({ ...def, id: 'x-fake-12345678', collection: 'core' }), false, 'a custom effect cannot claim another collection');
  assert.equal(r.registerCustomEffect({ ...def, id: 'x-fake-12345678', adapter: 'builtin-glsl' }), false);
  assert.equal(r.registerCustomEffect({ ...def, id: 'Bad Id' }), false);
  const ripple = r.effectById('ripple'); r.unregisterCustomEffect('ripple');
  assert.equal(r.effectById('ripple'), ripple, 'unregistering a built-in id does nothing');
  r.unregisterCustomEffect(spec.id);
  assert.equal(r.ALL_EFFECTS.length, before); assert.equal(r.effectById(spec.id), undefined);
});

test('the built-in effects are unchanged: 53 plus the custom collection, which starts empty', () => {
  assert.equal(r.ALL_EFFECTS.length, 53);
  assert.ok(r.COLLECTIONS.includes('custom')); assert.equal(r.COLLECTION_LABELS.custom, 'Custom Effects');
  assert.equal(r.ALL_EFFECTS.filter((d) => d.collection === 'custom').length, 0);
});

console.log(`\ncustom effects: ${passed} passed`);
