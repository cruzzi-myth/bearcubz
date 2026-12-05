// The operator's Custom Effects library (Stage F): import a shader file, check it OFF-AIR in a private WebGL context, keep it, and
// make it available in the effect browser and the FX Rack like any other effect. Nothing here touches the program output, and
// nothing runs until the check has passed.
//
// Safety, in the order a file meets it: size and text checks (customSource.ts) → a static refusal of anything outside the
// supported subset → compile and link in a throw-away context with the compiler's own log kept → one frame drawn at three
// moments to see that it draws something sensible → 1080p timing. Only then is the effect registered. Once registered it is wrapped
// in the same pass as every built-in effect: the flash limiter, wet/dry, blend modes, the performance budget (which sheds it first),
// failure isolation (a shader that later fails is switched off alone) and the emergency bypass all apply to it unchanged.
// There is no script and no network access in a shader: there is nothing to restrict.
import { scopedName } from '../lib/accountScope';
import { CUSTOM_LIMITS, NO_LICENSE, definitionOf, parseCustomEffect, type CustomFormat, type CustomLicense, type CustomSpec } from '../fx/customSource';
import { registerCustomEffect, unregisterCustomEffect } from '../fx/registry';
import { STARTER_EFFECTS, STARTER_PACK_VERSION } from '../fx/starterPack';
import { VERTEX, clearCustomShader, customShaderSource, setCustomShader } from '../fx/shaders';

const KEY = 'sc5.custom-effects';
export const MAX_CUSTOM_EFFECTS = 40;

export type CustomStatus = 'tested' | 'failed';
export type CustomRecord = {
  id: string; name: string; format: CustomFormat; source: string; description: string; category: string; license: CustomLicense;
  status: CustomStatus; diagnostics: string[]; cost: number; measuredMs: number | null; favorite: boolean; addedAt: string; updatedAt: string; fileName: string;
  /** Set on effects that came from the built-in starter pack: which one, and the pack version it was installed from. */
  starter?: { key: string; version: number };
};
export type ImportOutcome = { ok: true; record: CustomRecord } | { ok: false; errors: string[]; record?: CustomRecord };

const readAll = (): unknown => { try { return JSON.parse(window.localStorage.getItem(scopedName(KEY)) ?? '[]'); } catch { return []; } };
const writeAll = (list: readonly CustomRecord[]): boolean => { try { window.localStorage.setItem(scopedName(KEY), JSON.stringify(list)); return true; } catch { return false; } };
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

function normalizeRecord(raw: unknown): CustomRecord | null {
  const r = raw as Partial<CustomRecord> | null;
  if (!r || typeof r !== 'object' || typeof r.source !== 'string' || r.source.length > CUSTOM_LIMITS.maxBytes) return null;
  const parsed = parseCustomEffect(r.source, text(r.fileName, 120) || 'effect.fs');
  // Always re-read the stored text: the stored fields are only a cache, never trusted to be code.
  const spec = parsed.ok ? parsed.spec : null;
  const lic = (r.license && typeof r.license === 'object' ? r.license : {}) as Partial<CustomLicense>;
  return {
    id: spec?.id ?? text(r.id, 40), name: spec?.name ?? text(r.name, 48) ?? 'Custom effect', format: spec?.format ?? (r.format === 'isf' ? 'isf' : 'glsl'), source: r.source,
    description: spec?.description ?? text(r.description, 240), category: spec?.category ?? text(r.category, 30), license: { author: text(lic.author, 120) || spec?.license.author || '', licence: text(lic.licence, 120) || spec?.license.licence || '', source: text(lic.source, 300) || spec?.license.source || '', notes: text(lic.notes, 600) },
    status: parsed.ok && r.status === 'tested' ? 'tested' : 'failed', diagnostics: parsed.ok ? (Array.isArray(r.diagnostics) ? r.diagnostics.filter((d): d is string => typeof d === 'string').slice(0, 20).map((d) => d.slice(0, 300)) : []) : parsed.errors,
    cost: spec?.cost ?? 3, measuredMs: typeof r.measuredMs === 'number' && Number.isFinite(r.measuredMs) ? r.measuredMs : null, favorite: r.favorite === true, addedAt: text(r.addedAt, 40), updatedAt: text(r.updatedAt, 40), fileName: text(r.fileName, 120),
    ...(r.starter && typeof r.starter === 'object' && /^[a-z0-9-]{1,30}$/.test(String((r.starter as { key?: unknown }).key)) && Number.isInteger((r.starter as { version?: unknown }).version) ? { starter: { key: String((r.starter as { key: string }).key), version: Number((r.starter as { version: number }).version) } } : {}),
  };
}

// ---------------------------------------------------------------- the off-air check
export type CheckResult = { ok: boolean; diagnostics: string[]; measuredMs: number | null };

/** Compiles and draws the effect in a private context. Never throws: any trouble becomes a diagnostic. */
export function checkSpecOffAir(spec: CustomSpec): CheckResult {
  const diagnostics: string[] = [];
  let canvas: OffscreenCanvas | HTMLCanvasElement;
  try { canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 144) : Object.assign(document.createElement('canvas'), { width: 256, height: 144 }); } catch { return { ok: false, diagnostics: ['This browser cannot make an off-screen drawing surface, so the effect cannot be checked.'], measuredMs: null }; }
  const gl = (canvas as OffscreenCanvas).getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
  if (!gl) return { ok: false, diagnostics: ['This browser could not start WebGL 2, so the effect cannot be checked.'], measuredMs: null };
  try {
    const compile = (type: number, code: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, code); gl.compileShader(s); return s; };
    const fragmentSource = customShaderSource(spec.id, spec.uniforms, spec.body);
    const vs = compile(gl.VERTEX_SHADER, VERTEX); const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs); gl.attachShader(program, fs); gl.bindAttribLocation(program, 0, 'aPosition'); gl.linkProgram(program);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      // Line numbers in the log refer to the full wrapped shader; say which line of the effect's own text that is.
      const log = gl.getShaderInfoLog(fs) ?? 'The shader did not compile.';
      const offset = fragmentSource.split('\n').findIndex((l) => spec.uniforms.split('\n')[0] && l === spec.uniforms.split('\n')[0]);
      diagnostics.push(...log.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8).map((l) => l.replace(/ERROR: 0:(\d+)/, (_m, n) => `Line ${Math.max(1, Number(n) - Math.max(0, offset))} of the wrapped shader`)));
      return { ok: false, diagnostics, measuredMs: null };
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return { ok: false, diagnostics: [`It compiled but could not be linked: ${(gl.getProgramInfoLog(program) ?? '').slice(0, 200)}`], measuredMs: null };
    // A test picture: a smooth colour ramp with a bright block, so a shader that does nothing is visibly "the same".
    const w = 256; const h = 144;
    const pixels = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const i = (y * w + x) * 4; const block = x > 90 && x < 150 && y > 40 && y < 100; pixels[i] = block ? 255 : (x * 255) / w; pixels[i + 1] = block ? 200 : (y * 255) / h; pixels[i + 2] = block ? 150 : 128; pixels[i + 3] = 255; }
    const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);
    const u = (name: string) => gl.getUniformLocation(program, name);
    const setCommon = (size: [number, number], phase: number) => {
      gl.uniform1i(u('uTex'), 0); gl.uniform2f(u('uSize'), size[0], size[1]); gl.uniform1f(u('uAspect'), size[0] / size[1]); gl.uniform1f(u('uIntensity'), 1); gl.uniform1f(u('uMix'), 1);
      gl.uniform1f(u('uPhase'), phase); gl.uniform1f(u('uRingAge'), 1); gl.uniform3f(u('uTintMix'), 1, 1, 1); gl.uniform1i(u('uBlend'), 0);
      for (const p of spec.params) {
        const loc = u(`p_${p.id}`); if (loc === null) continue;
        if (p.type === 'color') gl.uniform3f(loc, parseInt(p.default.slice(1, 3), 16) / 255, parseInt(p.default.slice(3, 5), 16) / 255, parseInt(p.default.slice(5, 7), 16) / 255);
        else gl.uniform1f(loc, p.type === 'float' ? p.default : p.type === 'bool' ? (p.default ? 1 : 0) : Math.max(0, p.options.indexOf(p.default)));
      }
    };
    gl.viewport(0, 0, w, h);
    const samples: Uint8Array[] = [];
    for (const phase of [0, 1.7, 4.2]) {
      setCommon([w, h], phase); gl.drawArrays(gl.TRIANGLES, 0, 3);
      const out = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out); samples.push(out);
    }
    const error = gl.getError();
    if (error !== gl.NO_ERROR) return { ok: false, diagnostics: [`Drawing it raised a WebGL error (${error}).`], measuredMs: null };
    let alphaSum = 0; let colourSpread = 0;
    const first = samples[0];
    for (let i = 0; i < first.length; i += 4) { alphaSum += first[i + 3]; colourSpread = Math.max(colourSpread, Math.abs(first[i] - first[0]) + Math.abs(first[i + 1] - first[1]) + Math.abs(first[i + 2] - first[2])); }
    if (alphaSum === 0) return { ok: false, diagnostics: ['It draws nothing: every pixel it produced is transparent.'], measuredMs: null };
    if (colourSpread === 0) diagnostics.push('Warning: its output is a single flat colour on the test picture. That is allowed, but check it is what you meant.');
    let moved = 0; for (let i = 0; i < first.length; i += 4) moved += Math.abs(first[i] - samples[2][i]);
    if (moved === 0) diagnostics.push('Note: it did not change between the three test moments, so it does not animate by itself (it can still follow the audio links on its parameters).');
    // 1080p timing: ten frames, waited for. A heuristic on this machine, shown in the browser; the budget uses it to shed the effect first.
    const big = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, big);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1920, 1080, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const target = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, big, 0);
    gl.bindTexture(gl.TEXTURE_2D, texture); gl.viewport(0, 0, 1920, 1080);
    setCommon([1920, 1080], 0.5);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish();
    const started = performance.now();
    for (let i = 0; i < 10; i += 1) gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.finish();
    const measuredMs = (performance.now() - started) / 10;
    if (measuredMs > 25) return { ok: false, diagnostics: [...diagnostics, `It takes about ${measuredMs.toFixed(0)} ms a frame at 1080p on this computer: too slow to use live (a 60 fps picture has 16 ms for everything).`], measuredMs };
    if (measuredMs > 8) diagnostics.push(`Warning: about ${measuredMs.toFixed(1)} ms a frame at 1080p. It will be among the first effects paused if the show runs short of time.`);
    return { ok: true, diagnostics, measuredMs };
  } catch (error) {
    return { ok: false, diagnostics: [`Checking it failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`], measuredMs: null };
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

// ---------------------------------------------------------------- the library
export class CustomEffects {
  private list: CustomRecord[] = [];
  private listeners = new Set<() => void>();
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = (): readonly CustomRecord[] => this.list;

  /** Reads the stored effects, re-checks their text, and registers the ones that passed. No GL is needed: the check result is remembered. */
  load(): void {
    const raw = readAll();
    const before = new Set(this.list.map((r) => r.id));
    this.list = (Array.isArray(raw) ? raw : []).slice(0, MAX_CUSTOM_EFFECTS).map(normalizeRecord).filter((r): r is CustomRecord => r !== null);
    // Another window removed one: forget it here too.
    for (const id of before) if (!this.list.some((r) => r.id === id)) { unregisterCustomEffect(id); clearCustomShader(id); }
    for (const r of this.list) this.register(r);
    this.emit();
  }
  private emit(): void { this.listeners.forEach((l) => l()); }
  private persist(): boolean { return writeAll(this.list); }
  private register(r: CustomRecord): void {
    if (r.status !== 'tested') return;
    const parsed = parseCustomEffect(r.source, r.fileName || 'effect.fs');
    if (!parsed.ok) return;
    const spec = parsed.spec;
    // The stored licence and measured cost travel with the definition.
    const definition = { ...definitionOf({ ...spec, license: r.license }, r.measuredMs ?? undefined), ...(r.measuredMs ? { cost: Math.min(5, Math.max(1, Math.ceil(r.measuredMs / 2))) } : {}) };
    if (registerCustomEffect(definition)) setCustomShader(spec.id, spec.uniforms, spec.body);
  }

  /** Reads a file, checks it off-air, and keeps it. A failed effect is kept too (with its diagnostics) so the reason can be read, but it can never be used. */
  async importFile(file: File): Promise<ImportOutcome> {
    if (this.list.length >= MAX_CUSTOM_EFFECTS) return { ok: false, errors: [`At most ${MAX_CUSTOM_EFFECTS} custom effects: remove one first.`] };
    if (file.size > CUSTOM_LIMITS.maxBytes) return { ok: false, errors: [`The file is ${(file.size / 1024).toFixed(0)} KB; the most allowed is ${CUSTOM_LIMITS.maxBytes / 1024} KB.`] };
    let source: string;
    try { source = await file.text(); } catch { return { ok: false, errors: ['The file could not be read.'] }; }
    return this.importText(source, file.name);
  }

  /** The same import from text already in hand. `starter` marks an effect that came from the built-in starter pack. */
  importText(source: string, fileName: string, starter?: { key: string; version: number }): ImportOutcome {
    if (this.list.length >= MAX_CUSTOM_EFFECTS) return { ok: false, errors: [`At most ${MAX_CUSTOM_EFFECTS} custom effects: remove one first.`] };
    const parsed = parseCustomEffect(source, fileName);
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    const spec = parsed.spec;
    const existing = this.list.find((r) => r.id === spec.id);
    if (existing) return { ok: false, errors: [`“${existing.name}” is already in the library (the same file).`], record: existing };
    const check = checkSpecOffAir(spec);
    const now = new Date().toISOString();
    const record: CustomRecord = {
      id: spec.id, name: spec.name, format: spec.format, source, description: spec.description, category: spec.category, license: { ...NO_LICENSE, ...spec.license },
      status: check.ok ? 'tested' : 'failed', diagnostics: [...spec.warnings, ...check.diagnostics], cost: spec.cost, measuredMs: check.measuredMs, favorite: false, addedAt: now, updatedAt: now, fileName: fileName.slice(0, 120), ...(starter ? { starter } : {}),
    };
    this.list = [...this.list, record]; this.persist(); this.register(record); this.emit();
    return check.ok ? { ok: true, record } : { ok: false, errors: check.diagnostics, record };
  }

  // ------------------------------------------------------------ the built-in starter pack
  /** Where one starter effect stands: not installed, installed, or installed from an older version of the pack. */
  starterState(key: string): 'not-installed' | 'installed' | 'update-available' {
    const r = this.list.find((x) => x.starter?.key === key);
    if (!r) return 'not-installed';
    return (r.starter?.version ?? 0) < STARTER_PACK_VERSION ? 'update-available' : 'installed';
  }
  /** Installs one starter effect (checked off-air like any import). Installing never adds it to the picture. */
  installStarter(key: string): ImportOutcome {
    const item = STARTER_EFFECTS.find((s) => s.key === key);
    if (!item) return { ok: false, errors: ['That is not in the starter pack.'] };
    const have = this.list.find((r) => r.starter?.key === key);
    if (have) return { ok: false, errors: [`“${have.name}” is already installed.`], record: have };
    const parsed = parseCustomEffect(item.source, item.file);
    // The same effect imported by hand before is the same effect: it is marked as the starter one instead of being added twice.
    if (parsed.ok) {
      const same = this.list.find((r) => r.id === parsed.spec.id);
      if (same) { this.list = this.list.map((r) => (r.id === same.id ? { ...r, starter: { key, version: STARTER_PACK_VERSION } } : r)); this.persist(); this.emit(); return { ok: false, errors: [`“${same.name}” was already in the library (imported earlier); it is now marked as part of the starter pack.`], record: same }; }
    }
    return this.importText(item.source, item.file, { key, version: STARTER_PACK_VERSION });
  }
  /** Installs every starter effect that is not installed yet. Returns how many were added. */
  installAllStarters(): { added: number; skipped: number; failed: string[] } {
    let added = 0; let skipped = 0; const failed: string[] = [];
    for (const s of STARTER_EFFECTS) {
      if (this.starterState(s.key) !== 'not-installed') { skipped += 1; continue; }
      const out = this.installStarter(s.key);
      if (out.ok) added += 1; else if (out.record?.starter) skipped += 1; else failed.push(`${s.file}: ${out.errors[0] ?? 'failed'}`);
    }
    return { added, skipped, failed };
  }
  /** Puts one starter effect back to exactly what the pack ships: its text, its licence note and its checked state. A chain that used it keeps using it. */
  restoreStarter(key: string): ImportOutcome {
    const item = STARTER_EFFECTS.find((s) => s.key === key);
    const have = this.list.find((r) => r.starter?.key === key);
    if (!item) return { ok: false, errors: ['That is not in the starter pack.'] };
    if (!have) return this.installStarter(key);
    const parsed = parseCustomEffect(item.source, item.file);
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    const check = checkSpecOffAir(parsed.spec);
    const spec = parsed.spec;
    const next: CustomRecord = { ...have, id: spec.id, name: spec.name, source: item.source, description: spec.description, category: spec.category, license: { ...NO_LICENSE, ...spec.license }, status: check.ok ? 'tested' : 'failed', diagnostics: [...spec.warnings, ...check.diagnostics], cost: spec.cost, measuredMs: check.measuredMs, fileName: item.file, starter: { key, version: STARTER_PACK_VERSION }, updatedAt: new Date().toISOString() };
    if (next.id !== have.id) { unregisterCustomEffect(have.id); clearCustomShader(have.id); this.onRemoved?.(have.id); }
    this.list = this.list.map((r) => (r.id === have.id ? next : r)); this.persist(); this.register(next); this.emit();
    return check.ok ? { ok: true, record: next } : { ok: false, errors: check.diagnostics, record: next };
  }

  /** Runs the off-air check again (after a browser update, say). */
  retest(id: string): CustomRecord | null {
    const r = this.list.find((x) => x.id === id); if (!r) return null;
    const parsed = parseCustomEffect(r.source, r.fileName || 'effect.fs');
    const check = parsed.ok ? checkSpecOffAir(parsed.spec) : { ok: false, diagnostics: parsed.errors, measuredMs: null };
    const next: CustomRecord = { ...r, status: check.ok ? 'tested' : 'failed', diagnostics: check.diagnostics, measuredMs: check.measuredMs, updatedAt: new Date().toISOString() };
    this.list = this.list.map((x) => (x.id === id ? next : x)); this.persist();
    if (check.ok) this.register(next); else { unregisterCustomEffect(id); clearCustomShader(id); }
    this.emit();
    return next;
  }
  /** Called after an effect is removed, so the chain that used it can let go of it in the same moment. */
  onRemoved: ((id: string) => void) | null = null;
  remove(id: string): void { unregisterCustomEffect(id); clearCustomShader(id); this.list = this.list.filter((r) => r.id !== id); this.persist(); this.onRemoved?.(id); this.emit(); }
  setLicense(id: string, license: Partial<CustomLicense>): void {
    this.list = this.list.map((r) => (r.id === id ? { ...r, license: { author: text(license.author ?? r.license.author, 120), licence: text(license.licence ?? r.license.licence, 120), source: text(license.source ?? r.license.source, 300), notes: text(license.notes ?? r.license.notes, 600) }, updatedAt: new Date().toISOString() } : r));
    this.persist(); const r = this.list.find((x) => x.id === id); if (r) this.register(r); this.emit();
  }
  toggleFavorite(id: string): void { this.list = this.list.map((r) => (r.id === id ? { ...r, favorite: !r.favorite } : r)); this.persist(); this.emit(); }
  /** The effect's own text, for export or backup: exactly what was imported. */
  exportSource(id: string): { fileName: string; text: string } | null { const r = this.list.find((x) => x.id === id); return r ? { fileName: r.fileName || `${r.name}.fs`, text: r.source } : null; }
  exportAll(): CustomRecord[] { return structuredClone([...this.list]); }
  /** Restoring a backup: adds effects that are not here yet (the text is re-checked; nothing is trusted). Returns how many were added. */
  merge(raw: unknown): number {
    let added = 0;
    for (const entry of Array.isArray(raw) ? raw.slice(0, MAX_CUSTOM_EFFECTS) : []) {
      const r = normalizeRecord(entry);
      if (!r || this.list.some((x) => x.id === r.id) || this.list.length >= MAX_CUSTOM_EFFECTS) continue;
      // A restored effect must pass the off-air check on this computer before it can be used.
      const parsed = parseCustomEffect(r.source, r.fileName || 'effect.fs');
      const check = parsed.ok ? checkSpecOffAir(parsed.spec) : { ok: false, diagnostics: parsed.errors, measuredMs: null };
      const next: CustomRecord = { ...r, status: check.ok ? 'tested' : 'failed', diagnostics: check.diagnostics, measuredMs: check.measuredMs };
      this.list = [...this.list, next]; this.register(next); added += 1;
    }
    if (added) { this.persist(); this.emit(); }
    return added;
  }
}

/**
 * An ANIMATED off-air preview: the effect running over a test picture in its own small canvas and its own WebGL context, at 20
 * frames a second, with its parameters at their defaults (or the values given). It never touches the program output. Returns a
 * function that stops it and frees the context; a failure is reported once and the preview simply stops.
 */
export function startPreview(spec: CustomSpec, canvas: HTMLCanvasElement, report?: (message: string) => void, values: Record<string, number | boolean | string> = {}): () => void {
  const w = 256; const h = 144; canvas.width = w; canvas.height = h;
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false }) as WebGL2RenderingContext | null;
  if (!gl) { report?.('This browser could not start WebGL 2 for the preview.'); return () => undefined; }
  let stopped = false; let timer = 0; let program: WebGLProgram | null = null;
  const release = () => { try { if (program) gl.deleteProgram(program); gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* the page is going away anyway */ } };
  try {
    const compile = (type: number, code: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, code); gl.compileShader(s); return s; };
    const vs = compile(gl.VERTEX_SHADER, VERTEX); const fs = compile(gl.FRAGMENT_SHADER, customShaderSource(spec.id, spec.uniforms, spec.body));
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) { report?.('The effect does not compile, so it cannot be previewed.'); release(); return () => undefined; }
    program = gl.createProgram()!; gl.attachShader(program, vs); gl.attachShader(program, fs); gl.bindAttribLocation(program, 0, 'aPosition'); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { report?.('The effect could not be linked for the preview.'); release(); return () => undefined; }
    const pixels = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const i = (y * w + x) * 4; const block = x > 90 && x < 150 && y > 40 && y < 100; pixels[i] = block ? 255 : (x * 255) / w; pixels[i + 1] = block ? 255 : (y * 255) / h; pixels[i + 2] = block ? 255 : 128; pixels[i + 3] = 255; }
    const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program); gl.viewport(0, 0, w, h);
    const u = (name: string) => gl.getUniformLocation(program!, name);
    const started = performance.now();
    const draw = () => {
      if (stopped) return;
      try {
        gl.uniform1i(u('uTex'), 0); gl.uniform2f(u('uSize'), w, h); gl.uniform1f(u('uAspect'), w / h); gl.uniform1f(u('uIntensity'), 1); gl.uniform1f(u('uMix'), 1);
        gl.uniform1f(u('uPhase'), (performance.now() - started) / 1000); gl.uniform1f(u('uRingAge'), 1); gl.uniform3f(u('uTintMix'), 1, 1, 1); gl.uniform1i(u('uBlend'), 0);
        for (const p of spec.params) {
          const loc = u(`p_${p.id}`); if (loc === null) continue;
          const v = values[p.id];
          if (p.type === 'color') { const hex = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : p.default; gl.uniform3f(loc, parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255); }
          else gl.uniform1f(loc, p.type === 'float' ? (typeof v === 'number' ? v : p.default) : p.type === 'bool' ? ((typeof v === 'boolean' ? v : p.default) ? 1 : 0) : Math.max(0, p.options.indexOf(typeof v === 'string' ? v : p.default)));
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (gl.getError() !== gl.NO_ERROR) { report?.('The preview raised a graphics error and stopped.'); stop(); return; }
      } catch { report?.('The preview stopped after an error.'); stop(); return; }
      timer = window.setTimeout(draw, 50);
    };
    const stop = () => { stopped = true; window.clearTimeout(timer); release(); };
    draw();
    return stop;
  } catch {
    report?.('The preview could not start.'); release();
    return () => undefined;
  }
}
