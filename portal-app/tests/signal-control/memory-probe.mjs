// Chrome's own memory reports (memory-infra), read over a DevTools connection to the whole browser. Shared by the memory
// tests. macOS reports a private footprint per process; other systems a resident set.
import { Buffer } from 'node:buffer';

export async function devtools(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('no DevTools connection')); });
  let id = 0; const waiting = new Map(); const listeners = new Map();
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(new Error(`${w.method}: ${m.error.message}`)); else w.resolve(m.result); } else listeners.get(m.method)?.(m.params);
  };
  socket.onclose = (event) => { for (const w of waiting.values()) w.reject(new Error(`DevTools connection closed during ${w.method} (${event.code})`)); waiting.clear(); };
  const limit = (what, promise, ms = 90_000) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`DevTools timed out: ${what}`)), ms); })]).finally(() => clearTimeout(timer)); };
  const send = (method, params = {}) => limit(method, new Promise((resolve, reject) => { id += 1; waiting.set(id, { resolve, reject, method }); socket.send(JSON.stringify({ id, method, params })); }));
  const once = (method) => limit(method, new Promise((resolve) => listeners.set(method, (p) => { listeners.delete(method); resolve(p); })));
  return { send, once, close: () => socket.close() };
}

export const MB = (hex) => Math.round(Number.parseInt(hex, 16) / 104857.6) / 10;

/** One memory report: per process, its private footprint and the top two levels of every allocator. `deep` keeps a third level of the page allocators. */
export async function memoryReport(browser, { deep = false } = {}) {
  await browser.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { recordMode: 'recordContinuously', excludedCategories: ['*'], includedCategories: ['disabled-by-default-memory-infra'] } });
  const dumped = await browser.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' });
  const complete = browser.once('Tracing.tracingComplete');
  await browser.send('Tracing.end');
  const { stream } = await complete;
  const chunks = [];
  for (let n = 0; ; n += 1) { const part = await browser.send('IO.read', { handle: stream, size: 262_144 }); chunks.push(Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8')); if (part.eof) break; if (n > 4000) throw new Error('memory report did not end'); }
  await browser.send('IO.close', { handle: stream });
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
  const names = new Map(events.filter((e) => e.name === 'process_name').map((e) => [e.pid, e.args.name]));
  const processes = new Map();
  for (const e of events.filter((x) => x.ph === 'v' && x.args?.dumps)) {
    const entry = processes.get(e.pid) ?? { pid: e.pid, residentMB: null, parts: {} };
    const totals = e.args.dumps.process_totals;
    const whole = totals?.private_footprint_bytes ?? totals?.resident_set_bytes;
    if (whole) entry.residentMB = MB(whole);
    for (const [key, value] of Object.entries(e.args.dumps.allocators ?? {})) {
      const pieces = key.split('/');
      const size = value.attrs?.effective_size?.value ?? value.attrs?.size?.value;
      if (size && (pieces.length <= 2 || (deep && pieces.length === 3 && /^(partition_alloc|media|malloc|blink_gc)\//.test(key)))) entry.parts[key] = MB(size);
    }
    processes.set(e.pid, entry);
  }
  return { ok: dumped.success, processes: [...processes.values()].map((p) => ({ ...p, name: names.get(p.pid) ?? '?' })) };
}

/** Totals by kind of process, for printing. */
export function footprint(report) {
  const sum = (re) => Math.round(report.processes.filter((p) => re.test(p.name)).reduce((n, p) => n + (p.residentMB ?? 0), 0));
  const part = (key) => Math.round(report.processes.filter((p) => /Renderer/.test(p.name)).reduce((n, p) => n + (p.parts[key] ?? 0), 0));
  return { renderer: sum(/Renderer/), gpu: sum(/GPU/), browser: sum(/Browser/), total: sum(/./), bufferPartition: part('partition_alloc/allocated_objects'), media: part('media'), malloc: part('malloc/allocated_objects') };
}
