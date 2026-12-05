// Loop bounds in imported shaders (Stage F): the number of times a `for` loop runs is worked out from its own start, limit and step. It used to be read from
// the limit alone, so `for (float i = -1000.0; i <= 2.0; i += 1.0)` counted as 2 trips; it runs 1003. These tests pin the correct counts, the refusals, and that
// real third-party loops (glfx.js zoom blur and ink) are counted and accepted or refused as they should be.
//   node tests/security/signalControlLoopBounds.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as c from '../../src/features/signal-control/fx/customSource.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const trips = (init, cond, step) => c.tripCount(init, cond, step);
const GLSL = (loop) => `// @effect T\n// @param float a "A" 0 1 0.5\nvec4 mainEffect(vec2 uv) { vec4 c = fxSrc(uv); ${loop} return c; }\n`;
const parse = (loop) => c.parseCustomEffect(GLSL(loop), 't.fs');

test('ordinary counts: int and float counters, < and <=, up and down, steps other than one', () => {
  assert.equal(trips('int i = 0', 'i < 8', 'i++'), 8); assert.equal(trips('int i = 0', 'i <= 8', 'i++'), 9); assert.equal(trips('int i = 1', 'i < 8', '++i'), 7);
  assert.equal(trips('float x = -2.0', 'x <= 2.0', 'x += 1.0'), 5, 'the ink filter’s 5×5 loops'); assert.equal(trips('float t = 0.0', 't <= 40.0', 't++'), 41, 'the zoom blur loop');
  assert.equal(trips('int i = 10', 'i > 0', 'i--'), 10); assert.equal(trips('int i = 10', 'i >= 0', 'i -= 2'), 6); assert.equal(trips('float s = 0.0', 's < 1.0', 's += 0.25'), 4); assert.equal(trips('float s = 0.0', 's < 1.0', 's += 0.3'), 4);
  assert.equal(trips('int i = 5', 'i < 5', 'i++'), 0, 'a loop that never starts'); assert.equal(trips('int i = 9', 'i < 3', 'i++'), 0);
});

test('the old hole is closed: a long loop that merely ENDS at a small number is counted by what it really runs', () => {
  assert.equal(trips('float i = -1000.0', 'i <= 2.0', 'i += 1.0'), 1003); assert.equal(trips('int i = -500', 'i < 3', 'i++'), 503); assert.equal(trips('int i = 0', 'i < 4', 'i += 0.001'), 4000);
  assert.match(parse('for (float i = -1000.0; i <= 2.0; i += 1.0) { c.r += 0.001; }').errors?.join(' ') ?? '', /1003 times|most allowed is 64/);
  assert.match(parse('for (int i = -500; i < 3; i++) { c.r += 0.001; }').errors?.join(' ') ?? '', /503 times/);
});

test('anything that cannot be worked out from plain numbers is refused, never guessed', () => {
  for (const [a, b, s] of [['int i = 0', 'i < n', 'i++'], ['int i = k', 'i < 8', 'i++'], ['int i = 0', 'i < 8', 'i += k'], ['int i = 0', 'i < 8', 'i += 0'], ['int i = 0', 'i < 8', 'i--'], ['int i = 8', 'i > 0', 'i++'], ['int i = 0', 'j < 8', 'i++'], ['int i = 0', 'i != 8', 'i++'], ['', 'i < 8', 'i++'], ['int i = 0', '', 'i++'], ['int i = 0', 'i < 8', '']]) assert.ok(Number.isNaN(trips(a, b, s)), `${a}; ${b}; ${s}`);
  assert.ok(parse('for (int i = 0; i < n; i++) { c.r += 0.1; }').errors?.some((e) => /constant upper bound/.test(e)));
  assert.ok(parse('for (;;) { c.r += 0.1; }').errors?.length > 0, 'a loop with no header is refused');
});

test('nested loops multiply, and the product is limited (an 8 × 8 × 8 nest reads 512 times and is refused)', () => {
  const ok = parse('for (int x = 0; x < 4; x++) { for (int y = 0; y < 4; y++) { c += fxSrc(uv + vec2(float(x), float(y)) * 0.001); } }'); assert.ok(ok.ok, ok.errors?.join()); assert.equal(ok.spec.reads, 32, 'two fxSrc calls in the text (one before the loop, one inside) times 16 trips: a conservative count');
  const bad = parse('for (int x = 0; x < 8; x++) { for (int y = 0; y < 8; y++) { for (int z = 0; z < 8; z++) { c += fxSrc(uv + vec2(float(x * z), float(y)) * 0.001); } } }'); assert.ok(!bad.ok); assert.match(bad.errors.join(' '), /512 times|most allowed is 256/);
});

test('the real third-party loops are counted properly: zoom blur (41 reads), ink (the 5×5 grid) and the rest are accepted with their MIT licence kept', () => {
  const dir = new URL('../signal-control/third-party-effects/', import.meta.url);
  const result = (f) => c.parseCustomEffect(readFileSync(new URL(f, dir), 'utf8'), f);
  const zoom = result('zoom-blur.fs'); assert.ok(zoom.ok, zoom.errors?.join()); assert.equal(zoom.spec.reads, 41);
  const ink = result('ink.fs'); assert.ok(ink.ok, ink.errors?.join()); assert.ok(ink.spec.reads >= 25, `the 25-tap grid is not undercounted: ${ink.spec.reads}`);
  for (const f of ['vignette.fs', 'sepia.fs', 'hexagonal-pixelate.fs', 'zoom-blur.fs', 'ink.fs']) { const r = result(f); assert.ok(r.ok, `${f}: ${r.errors?.join()}`); assert.equal(r.spec.license.licence, 'MIT', f); assert.match(r.spec.license.author, /Evan Wallace/, f); assert.match(r.spec.license.source, /github\.com\/evanw\/glfx\.js/, f); assert.match(r.spec.license.notes, /Copyright \(C\) 2011 Evan Wallace/, f); }
});

test('the unmodified glfx.js form (a different shader dialect) is refused with a reason, not run', () => {
  const raw = 'uniform sampler2D texture; uniform float amount; varying vec2 texCoord; void main() { vec4 color = texture2D(texture, texCoord); gl_FragColor = color; }';
  const r = c.parseCustomEffect(raw, 'raw.fs'); assert.ok(!r.ok); assert.ok(r.errors.length > 0, r.errors.join());
});

console.log(`\nloop bounds: ${passed} passed`);
