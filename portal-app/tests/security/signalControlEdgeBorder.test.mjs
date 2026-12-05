// Edge blending and border styling: the settings model, the feather, saved configurations, safety limits and geometry.
//   node tests/security/signalControlEdgeBorder.test.mjs
import assert from 'node:assert/strict';
import * as e from '../../src/features/signal-control/lib/edgeBorder.ts';
import * as g from '../../src/features/signal-control/lib/graphics.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };

test('defaults are not stored: an instance that never used them is unchanged', () => {
  assert.equal(e.normalizeEdge({ ...e.DEFAULT_EDGE }), undefined);
  assert.equal(e.normalizeBorder({ ...e.DEFAULT_BORDER }), undefined);
  assert.equal(e.normalizeEdge(null), undefined);
  assert.ok(e.normalizeEdge({ ...e.DEFAULT_EDGE, on: true }));
  assert.ok(e.normalizeBorder({ ...e.DEFAULT_BORDER, style: 'neon' }));
});

test('settings from outside are clamped and cleaned', () => {
  const a = e.normalizeEdge({ on: true, shape: 'star', feather: 9999, blur: -4, opacity: 7, curve: 'nope', radius: 99, top: -1, linked: 'yes' });
  assert.equal(a.shape, 'rect'); assert.equal(a.feather, 300); assert.equal(a.blur, 0); assert.equal(a.opacity, 1); assert.equal(a.curve, 'smooth'); assert.equal(a.radius, 50); assert.equal(a.top, 0); assert.equal(a.linked, true);
  const b = e.normalizeBorder({ on: true, style: 'fire', geometry: 'x', thickness: 0, color: 'red', color2: '#ABCDEF', opacity: 2, position: 'above', glow: 5, speed: 99, blend: 'x' });
  assert.equal(b.style, 'solid'); assert.equal(b.geometry, 'canvas'); assert.equal(b.thickness, 1); assert.equal(b.color, e.DEFAULT_BORDER.color); assert.equal(b.color2, '#abcdef'); assert.equal(b.opacity, 1); assert.equal(b.position, 'center'); assert.equal(b.glow, 1); assert.equal(b.speed, 4); assert.equal(b.blend, 'normal');
});

test('the fifteen styles the owner listed exist, each described, and all but three move', () => {
  assert.deepEqual([...e.BORDER_STYLES], ['solid', 'double', 'dashed', 'dotted', 'neon', 'chrome', 'gradient', 'cyberpunk', 'glitch', 'electric', 'liquid', 'holographic', 'gothic', 'hud', 'feathered']);
  for (const s of e.BORDER_STYLES) assert.ok(e.BORDER_STYLE_INFO[s].label && e.BORDER_STYLE_INFO[s].hint.length > 10, s);
  assert.deepEqual(e.BORDER_STYLES.filter((s) => !e.BORDER_STYLE_INFO[s].moves), ['solid', 'double', 'feathered']);
  assert.deepEqual([...e.EDGE_SHAPES], ['rect', 'rounded', 'circle', 'oval', 'alpha']);
});

test('the feather leaves the centre exactly untouched and fades to nothing at the edge', () => {
  const edge = { shape: 'rect', curve: 'smooth', radius: 12, top: 1, bottom: 1, left: 1, right: 1 };
  assert.equal(e.edgeWeight(200, 100, 400, 200, edge, 40), 1);
  assert.equal(e.edgeWeight(60, 100, 400, 200, edge, 40), 1, 'just outside the band');
  assert.equal(e.edgeWeight(0, 100, 400, 200, edge, 40), 0);
  const mid = e.edgeWeight(20, 100, 400, 200, edge, 40);
  assert.ok(mid > 0.1 && mid < 0.9, `half way ${mid}`);
  let last = -1;
  for (let x = 0; x <= 40; x += 4) { const w = e.edgeWeight(x, 100, 400, 200, edge, 40); assert.ok(w >= last - 1e-9, 'never darker going inward'); last = w; }
});

test('every falloff curve runs 0 to 1 and they differ', () => {
  const at = (c, t) => e.curveOf(c, t);
  for (const c of e.FEATHER_CURVES) { assert.equal(at(c, 0), 0); assert.equal(at(c, 1), 1); }
  const half = new Set(e.FEATHER_CURVES.map((c) => at(c, 0.5).toFixed(3)));
  assert.ok(half.size >= 4, [...half].join(','));
});

test('each side can be feathered on its own, and a side set to 0 stays crisp', () => {
  const edge = { shape: 'rect', curve: 'linear', radius: 12, top: 0, bottom: 1, left: 1, right: 0 };
  assert.equal(e.edgeWeight(200, 0, 400, 200, edge, 40), 1, 'top is crisp');
  assert.equal(e.edgeWeight(399.9, 100, 400, 200, edge, 40), 1, 'right is crisp');
  assert.ok(e.edgeWeight(200, 199.9, 400, 200, edge, 40) < 0.05, 'bottom fades');
  assert.ok(e.edgeWeight(0.1, 100, 400, 200, edge, 40) < 0.05, 'left fades');
  const linked = e.setSide({ ...e.DEFAULT_EDGE, linked: true }, 'top', 0.5);
  assert.deepEqual([linked.top, linked.bottom, linked.left, linked.right], [0.5, 0.5, 0.5, 0.5]);
  const loose = e.setSide({ ...e.DEFAULT_EDGE, linked: false }, 'top', 0.5);
  assert.deepEqual([loose.top, loose.bottom, loose.left, loose.right], [0.5, 1, 1, 1]);
});

test('shapes: a circle and an oval are clear in the corners; a rounded rectangle softens only its corners', () => {
  const base = { curve: 'linear', radius: 25, top: 1, bottom: 1, left: 1, right: 1 };
  for (const shape of ['circle', 'oval']) { assert.equal(e.edgeWeight(1, 1, 400, 200, { ...base, shape }, 30), 0, `${shape} corner`); assert.equal(e.edgeWeight(200, 100, 400, 200, { ...base, shape }, 30), 1, `${shape} centre`); }
  assert.ok(e.edgeWeight(200, 0.5, 400, 200, { ...base, shape: 'oval' }, 30) < 0.1, 'oval top');
  const rounded = { ...base, shape: 'rounded' };
  assert.equal(e.edgeWeight(200, 100, 400, 200, rounded, 30), 1);
  assert.ok(e.edgeWeight(2, 2, 400, 200, rounded, 30) < e.edgeWeight(2, 100, 400, 200, { ...rounded, shape: 'rect' }, 30) + 0.01, 'the corner is darker than the side');
  assert.equal(e.edgeWeight(100, 100, 400, 200, { ...base, shape: 'alpha' }, 30), 1, 'alpha has no geometry of its own');
});

test('the mask picture: centre fully shown, edge fully faded, small, and it keeps its shape', () => {
  const m = e.buildEdgeMask(1920, 1080, { ...e.DEFAULT_EDGE, on: true }, 80);
  assert.ok(Math.max(m.width, m.height) <= 384 && m.data.length === m.width * m.height * 4);
  const at = (x, y) => m.data[(y * m.width + x) * 4 + 3];
  assert.equal(at(Math.floor(m.width / 2), Math.floor(m.height / 2)), 255);
  assert.ok(at(0, Math.floor(m.height / 2)) < 20);
  assert.equal(e.featherPixels(40, 1, 540, 1920, 1080), 20, 'follows the stage height');
  assert.equal(e.featherPixels(300, 1, 1080, 100, 100), 50, 'never more than half the shorter side');
});

test('saved configurations: cleaned, unique names, capped, and a bad one is dropped', () => {
  const good = { id: 'eb-abcdef12', kind: 'border', name: 'Neon edge', border: { ...e.DEFAULT_BORDER, style: 'neon', on: true } };
  const list = e.normalizeSavedList([good, good, { ...good, id: 'eb-abcdef13' }, { id: '../x', kind: 'edge', name: 'x' }, { id: 'eb-abcdef14', kind: 'edge', name: ' ' }, 5, null]);
  assert.equal(list.length, 1, 'duplicate ids and names and invalid records are dropped');
  assert.equal(list[0].border.style, 'neon');
  assert.equal(e.normalizeSaved({ id: 'eb-abcdef15', kind: 'edge', name: 'Soft', edge: { shape: 'circle', on: true } }).edge.shape, 'circle');
});

test('audio links: multipliers around the manual value, and flash safety limits how far they go', () => {
  for (const id of ['borderThickness', 'borderOpacity', 'glowIntensity', 'glowRadius', 'borderSpeed', 'edgeFeather', 'borderHue']) assert.ok(g.overlayTarget(id), id);
  assert.equal(g.restingValue({ opacity: 0.5, energy: 0.4 }, 'borderThickness'), 1);
  assert.equal(g.restingValue({ opacity: 0.5, energy: 0.4 }, 'borderHue'), 0);
  const quiet = { ...e.NEUTRAL_FX }; const loud = { thickness: 3, opacity: 1.5, glow: 2, glowRadius: 3, speed: 4, feather: 3, hue: 180 };
  const safe = e.safeFx(loud, quiet);
  assert.ok(safe.opacity <= 1 + e.SAFE_BORDER_SWING + 1e-9 && safe.glow <= 1 + e.SAFE_BORDER_SWING * 2 + 1e-9 && safe.thickness <= 1.5 && safe.hue <= e.SAFE_HUE_SWING && safe.speed <= 1.5);
  assert.equal(e.safeFx(quiet, quiet).opacity, 1, 'nothing moves when nothing is linked');
});

test('colour helpers: hue turns, black and grey stay, lerp ends are exact', () => {
  assert.equal(e.shiftHue('#ff0000', 120), '#00ff00');
  assert.equal(e.shiftHue('#ff0000', 0), '#ff0000');
  assert.equal(e.shiftHue('#808080', 90), '#808080');
  assert.equal(e.lerpColor('#000000', '#ffffff', 0), '#000000'); assert.equal(e.lerpColor('#000000', '#ffffff', 1), '#ffffff');
  assert.equal(e.lerpColor('#000000', '#ffffff', 0.5), '#808080');
});

test('perimeter points: the right count, on the shape, and the normals point out', () => {
  for (const shape of ['rect', 'ellipse']) {
    const pts = e.samplePerimeter(400, 200, shape, 30, 0, 120);
    assert.equal(pts.length, 120);
    for (const p of pts) { assert.ok(p.x >= -0.5 && p.x <= 400.5 && p.y >= -0.5 && p.y <= 200.5, `${shape} inside the box`); assert.ok(Math.abs(Math.hypot(p.nx, p.ny) - 1) < 1e-6); }
    const out = e.samplePerimeter(400, 200, shape, 30, -10, 120);
    const grown = out.some((p) => p.x < 0 || p.y < 0 || p.x > 400 || p.y > 200);
    assert.ok(grown, `${shape} outside inset reaches beyond the box`);
    const centre = { x: 200, y: 100 };
    for (const p of pts) assert.ok(Math.hypot(p.x + p.nx - centre.x, p.y + p.ny - centre.y) >= Math.hypot(p.x - centre.x, p.y - centre.y) - 1e-6, `${shape} normal points outward`);
  }
});

test('on an overlay instance: kept for pictures and videos only, dropped when default, round-trips through normalisation', () => {
  const base = g.newOverlay('image', 'ov-edge0000001', { assetId: 'gfx-abc12345', name: 'Rain' });
  const withBoth = { ...base, edge: { ...e.DEFAULT_EDGE, on: true, feather: 80 }, border: { ...e.DEFAULT_BORDER, on: true, style: 'electric' } };
  const [kept] = g.normalizeOverlays([withBoth]);
  assert.equal(kept.edge.feather, 80); assert.equal(kept.border.style, 'electric');
  const [again] = g.normalizeOverlays([JSON.parse(JSON.stringify(kept))]);
  assert.deepEqual(again.edge, kept.edge); assert.deepEqual(again.border, kept.border);
  const [plain] = g.normalizeOverlays([{ ...base, edge: { ...e.DEFAULT_EDGE }, border: { ...e.DEFAULT_BORDER } }]);
  assert.equal(plain.edge, undefined); assert.equal(plain.border, undefined);
  const text = g.newOverlay('text', 'ov-edge0000002');
  const [t] = g.normalizeOverlays([{ ...text, border: { ...e.DEFAULT_BORDER, on: true } }]);
  assert.equal(t.border, undefined, 'a text overlay has no picture to border');
});

// ---------------------------------------------------------------- audio links through the real resolver
const R = await import('../../src/features/signal-control/lib/overlayResolve.ts').catch(() => null);
const A = await import('../../src/features/signal-control/lib/analysis.ts').catch(() => null);
if (R && A) {
  const control = { ...R.DEFAULT_OVERLAY_CONTROL };
  const run = (item, over = {}) => {
    const memory = R.newOverlayResolveMemory(); const ledger = A.newFlashGovernor(); let frame;
    for (let i = 0; i < 90; i += 1) frame = R.resolveOverlayFrame({ items: [item], control, flashSafety: true, audioDepth: 1, levels: null, bpm: 120, beatAnchorMs: 0, manual: 1, fadeSec: 0.25, strobing: false, nowMs: 1_000_000 + i * 33, ...over }, memory, ledger);
    return frame.live[item.id];
  };
  const base = g.newOverlay('image', 'ov-fxlink0001', { assetId: 'gfx-abc12345', opacity: 0.8, scale: 60 });
  const linked = (target, min, max) => ({ ...base, border: { ...e.DEFAULT_BORDER, on: true }, mods: [g.overlayMod(target, 'manual', min, max)] });
  test('an instance with no links and no border gets no audio extras (the frame stays small)', () => {
    assert.equal(run(base).fx, undefined);
    assert.equal(run({ ...base, border: { ...e.DEFAULT_BORDER, on: true } }).fx, undefined);
  });
  test('a link to border thickness moves the thickness, with flash safety off', () => {
    const live = run(linked('borderThickness', 1, 3), { flashSafety: false });
    assert.ok(live.fx && live.fx.thickness > 2.5, JSON.stringify(live.fx));
  });
  test('flash safety limits a border link: brightness, glow, thickness and colour turn only a little', () => {
    for (const [target, key, max, cap] of [['borderOpacity', 'opacity', 1.5, 1 + e.SAFE_BORDER_SWING], ['glowIntensity', 'glow', 2, 1 + e.SAFE_BORDER_SWING * 2], ['borderThickness', 'thickness', 3, 1.5], ['borderHue', 'hue', 180, e.SAFE_HUE_SWING]]) {
      const open = run(linked(target, target === 'borderHue' ? 0 : 1, max), { flashSafety: false }).fx;
      const safe = run(linked(target, target === 'borderHue' ? 0 : 1, max), { flashSafety: true }).fx;
      assert.ok(open[key] > cap, `${target} unlimited reaches ${open[key]}`);
      assert.ok(safe[key] <= cap + 1e-6, `${target} limited to ${safe[key]} (cap ${cap})`);
    }
  });
  test('while the effect chain strobes, a border holds its brightness and colour', () => {
    const live = run(linked('glowIntensity', 1, 2), { strobing: true }).fx;
    assert.ok(!live || (live.glow <= 1 + 1e-6 && live.hue === 0));
  });
  test('a silent workstation drops the border links with the other audio movement', () => {
    const live = run(linked('borderThickness', 1, 3), { flashSafety: false });
    assert.ok(live.fx);
    const held = R.holdOverlay(live, 1_000_000, 1_000_000 + 5000);
    assert.equal(held.fx, undefined);
  });
}

console.log(`\nedge and border: ${passed} passed`);
