// Projector output settings (Stage K core): normalising, placing the picture in a window, colour temperature, the filter plan, test patterns.
//   node tests/security/signalControlDisplayConfig.test.mjs
import assert from 'node:assert/strict';
import * as d from '../../src/features/signal-control/lib/displayConfig.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test('settings are clamped, bad values fall back, the default is recognised', () => {
  assert.deepEqual(d.normalizeOutput(null), d.DEFAULT_OUTPUT); assert.ok(d.isDefaultOutput(d.normalizeOutput({})));
  const n = d.normalizeOutput({ fit: 'wat', zoom: 9, brightness: -3, gamma: 'x', temperatureK: 100, safeAreaPct: 99, shiftX: 400, aspect: '5:4' });
  assert.deepEqual([n.fit, n.zoom, n.brightness, n.gamma, n.temperatureK, n.safeAreaPct, n.shiftX, n.aspect], ['fit', 1.5, 0.5, 1, 3000, 15, 25, '16:9']);
});

test('fit keeps the whole 16:9 picture and bars the rest, fill covers the window, stretch is the window', () => {
  const win = { w: 1000, h: 1000 };
  const fit = d.pictureRect(win, d.normalizeOutput({ fit: 'fit' })); near(fit.w, 1000); near(fit.h, 562.5); near(fit.y, 218.75);
  const fill = d.pictureRect(win, d.normalizeOutput({ fit: 'fill' })); near(fill.h, 1000); near(fill.w, 1777.78); assert.ok(d.clipsPicture(win, d.normalizeOutput({ fit: 'fill' })));
  const stretch = d.pictureRect(win, d.normalizeOutput({ fit: 'stretch' })); assert.deepEqual([stretch.x, stretch.y, stretch.w, stretch.h], [0, 0, 1000, 1000]);
  assert.ok(!d.clipsPicture({ w: 1920, h: 1080 }, d.DEFAULT_OUTPUT), 'a 16:9 window shows a 16:9 picture exactly');
});

test('shift and zoom move and scale the picture about the middle of the window', () => {
  const win = { w: 1920, h: 1080 };
  const r = d.pictureRect(win, d.normalizeOutput({ zoom: 0.5, shiftX: 10 })); near(r.w, 960); near(r.h, 540); near(r.x, 480 + 192); near(r.y, 270);
});

test('colour temperature: neutral at 6500 K, warm adds red and takes blue, cool the opposite, always bounded', () => {
  assert.deepEqual(d.temperatureGain(6500), [1, 1, 1]);
  const warm = d.temperatureGain(4000); assert.ok(warm[0] >= 1 && warm[2] < 1, warm.join()); const cool = d.temperatureGain(9000); assert.ok(cool[2] >= 1 && cool[0] < 1, cool.join());
  for (const k of [3000, 5000, 8000, 9500]) assert.ok(d.temperatureGain(k).every((v) => v >= 0.5 && v <= 1.25));
});

test('the filter plan does nothing at the defaults, and describes exactly what was changed otherwise', () => {
  assert.deepEqual(d.filterPlan(d.DEFAULT_OUTPUT), { css: 'none', matrix: null, gammaExponent: null });
  const p = d.filterPlan(d.normalizeOutput({ brightness: 0.8, contrast: 1.1, gamma: 1.2, temperatureK: 5000 }));
  assert.match(p.css, /brightness\(0\.800\) contrast\(1\.100\)/); assert.ok(p.matrix && p.matrix.split(/\s+/).length === 20); near(p.gammaExponent, 1 / 1.2, 1e-9);
});

test('test patterns are drawing instructions that scale to any window, and "off" draws nothing', () => {
  assert.deepEqual(d.patternShapes('off', { w: 100, h: 100 }), []);
  for (const p of d.PATTERNS.filter((x) => x !== 'off')) { const s = d.patternShapes(p, { w: 1920, h: 1080 }); assert.ok(s.length >= 1, p); assert.ok(s.every((x) => (x.kind === 'rect' ? x.x >= 0 && x.y >= 0 && x.x + x.w <= 1920.01 : x.x1 >= 0 && x.x2 <= 1920.01)), p); }
  assert.equal(d.patternShapes('bars', { w: 800, h: 450 }).length, 8);
  assert.ok(d.patternShapes('grid', { w: 1920, h: 1080 }).filter((s) => s.kind === 'line').length > 20);
});

test('the safe area is inset equally on every side, and displays are described without anything personal', () => {
  const r = d.safeAreaRect({ w: 1000, h: 500 }, d.normalizeOutput({ safeAreaPct: 10 })); assert.deepEqual([r.x, r.y, r.w, r.h], [100, 50, 800, 400]);
  assert.equal(d.describeDisplay({ index: 1, label: 'LF2', width: 1920, height: 1080, scale: 1, primary: false, internal: false }), 'LF2 · 1920×1080');
  assert.equal(d.describeDisplay({ index: 0, label: '', width: 3840, height: 2160, scale: 2, primary: true, internal: true }), 'Display 1 · 3840×2160 (×2) · main');
});

console.log(`\ndisplay config: ${passed} passed`);
