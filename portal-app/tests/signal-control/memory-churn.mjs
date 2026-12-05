// Stage M, targeted memory investigation (not a soak): does memory come back after animation instances are removed, and where does
// any growth live? Rounds of "place animated overlays, let them play, remove them all", with after every round, in both windows:
// a forced garbage collection, the JavaScript heap, DOM nodes, event listeners, and the resident memory of EVERY Chrome process of the
// test, split by kind (browser, each renderer, the graphics process, utility processes such as video decoding). Three heap snapshots
// (after the first round, the middle, the end) are compared by constructor to see which objects grew.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   SC_CHURN_ROUNDS=10   node --env-file=<.env.integration> tests/signal-control/memory-churn.mjs
// Headless Chrome on this Mac with a fake audio input: NOT a projector, NOT djay Pro, and graphics-process memory in a headless
// window need not match a visible window's. A number here says how this app behaves in this setup, nothing more.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';
import { processTotals } from './real-chrome.mjs';

const { work } = env();
const ROUNDS = Number(process.env.SC_CHURN_ROUNDS ?? 10);
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the run did not finish within 25 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 1_500_000);
watchdog.unref?.();
const art = [
  { name: 'churn a.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(160, 120, 12, { delaysCs: [8], transparent: true })) },
  { name: 'churn b.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(200, 150, 12, { delaysCs: [12], transparent: true })) },
  // More than 600 frames: used as an overlay it is converted once to a video, so this round trip exercises the decoder too.
  { name: 'churn long.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(160, 120, 700, { delaysCs: [4], transparent: true })) },
];
const mb = (n) => Math.round(n / 1024 / 1024 * 10) / 10;

/** JS heap and counts after a forced collection. */
async function inside(session) {
  await session.send('HeapProfiler.collectGarbage');
  const { metrics } = await session.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  return { heapMB: mb(m.JSHeapUsedSize), heapTotalMB: mb(m.JSHeapTotalSize), nodes: m.Nodes, listeners: m.JSEventListeners, documents: m.Documents };
}

/** A heap snapshot summarised by constructor name: count and self size, biggest first. */
async function snapshot(session) {
  const chunks = [];
  const on = (e) => chunks.push(e.chunk);
  session.on('HeapProfiler.addHeapSnapshotChunk', on);
  await session.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  session.off('HeapProfiler.addHeapSnapshotChunk', on);
  const data = JSON.parse(chunks.join(''));
  const f = data.snapshot.meta.node_fields; const stride = f.length;
  const iName = f.indexOf('name'); const iSize = f.indexOf('self_size'); const iType = f.indexOf('type');
  const types = data.snapshot.meta.node_types[0];
  const by = new Map();
  for (let i = 0; i < data.nodes.length; i += stride) {
    const type = types[data.nodes[i + iType]];
    const name = type === 'string' || type === 'concatenated string' || type === 'sliced string' ? `(${type})` : type === 'array' ? '(array)' : type === 'code' ? '(code)' : type === 'closure' ? '(closure)' : data.strings[data.nodes[i + iName]];
    const e = by.get(name) ?? { count: 0, size: 0 }; e.count += 1; e.size += data.nodes[i + iSize]; by.set(name, e);
  }
  return { nodes: data.snapshot.node_count, totalMB: mb([...by.values()].reduce((s, e) => s + e.size, 0)), by };
}
const grew = (a, b, top = 10) => [...b.by.entries()].map(([name, e]) => ({ name, dCount: e.count - (a.by.get(name)?.count ?? 0), dKB: Math.round((e.size - (a.by.get(name)?.size ?? 0)) / 1024) })).filter((x) => x.dKB > 20 || x.dCount > 200).sort((x, y) => y.dKB - x.dKB).slice(0, top);

try {
  // Variants to tell causes apart: SC_CHURN_PROJECTOR=0 runs without a projector window; SC_CHURN_KINDS=a,b,long picks what is placed.
  const withProjector = process.env.SC_CHURN_PROJECTOR !== '0';
  const kinds = (process.env.SC_CHURN_KINDS ?? 'a,b,long').split(',');
  console.log(`variant: projector window ${withProjector ? 'yes' : 'no'}; placing ${kinds.join(', ')}`);
  show = await openShow({ ids, name: 'memory-churn', projectorWindow: withProjector, artwork: art });
  const { page, projector, profile } = show;
  const sessions = { workstation: await page.context().newCDPSession(page), ...(projector ? { projector: await page.context().newCDPSession(projector) } : {}) };
  for (const s of Object.values(sessions)) { await s.send('Performance.enable'); await s.send('HeapProfiler.enable'); }
  const NONE = { heapMB: 0, heapTotalMB: 0, nodes: 0, listeners: 0, documents: 0 };
  await show.take('002'); await sleep(2500);
  const rows = [];
  const snaps = {};
  const measure = async (round) => {
    await sleep(1500);
    const ws = await inside(sessions.workstation); const pj = sessions.projector ? await inside(sessions.projector) : NONE;
    const p = processTotals(profile);
    const row = { round, workstation: ws, projector: pj, totalMB: p.rssMB, byType: p.byType, rendererMB: p.rendererMB, processes: p.processes };
    rows.push(row);
    console.log(`round ${String(round).padStart(2)}  total ${p.rssMB} MB · renderers ${p.rendererMB.join('/')} · gpu ${p.byType.gpu ?? 0} · utility ${Object.entries(p.byType).filter(([k]) => k.startsWith('utility')).map(([k, v]) => `${k.slice(8)} ${v}`).join(', ') || 'none'} · heap ws ${ws.heapMB} pj ${pj.heapMB} MB · nodes ws ${ws.nodes} pj ${pj.nodes} · listeners ws ${ws.listeners} pj ${pj.listeners}`);
  };
  await measure(0);
  for (let round = 1; round <= ROUNDS; round += 1) {
    for (const k of kinds) await show.place(`churn ${k}`);
    await sleep(4000);
    await show.removeAll();
    await measure(round);
    if (round === 1 || round === Math.ceil(ROUNDS / 2) || round === ROUNDS) { snaps[round] = { workstation: await snapshot(sessions.workstation), projector: sessions.projector ? await snapshot(sessions.projector) : { nodes: 0, totalMB: 0, by: new Map() } }; console.log(`  heap snapshots at round ${round}: workstation ${snaps[round].workstation.totalMB} MB (${snaps[round].workstation.nodes} objects), projector ${snaps[round].projector.totalMB} MB (${snaps[round].projector.nodes} objects)`); }
  }
  await sleep(20_000); await measure('rest');

  const keys = Object.keys(snaps).map(Number);
  const first = keys[0]; const last = keys[keys.length - 1];
  const growth = { workstation: grew(snaps[first].workstation, snaps[last].workstation), projector: grew(snaps[first].projector, snaps[last].projector) };
  const settle = rows.filter((r) => typeof r.round === 'number' && r.round >= 1);
  const early = settle.slice(0, 3); const late = settle.slice(-3);
  const avg = (list, f) => list.reduce((s, r) => s + f(r), 0) / list.length;
  const delta = (f) => Math.round((avg(late, f) - avg(early, f)) * 10) / 10;
  const summary = {
    rounds: ROUNDS,
    totalMB: { baseline: rows[0].totalMB, firstRounds: Math.round(avg(early, (r) => r.totalMB)), lastRounds: Math.round(avg(late, (r) => r.totalMB)), afterRest: rows[rows.length - 1].totalMB, change: delta((r) => r.totalMB) },
    perKind: Object.fromEntries([...new Set(rows.flatMap((r) => Object.keys(r.byType)))].map((k) => [k, { baseline: rows[0].byType[k] ?? 0, firstRounds: Math.round(avg(early, (r) => r.byType[k] ?? 0)), lastRounds: Math.round(avg(late, (r) => r.byType[k] ?? 0)), change: delta((r) => r.byType[k] ?? 0) }])),
    jsHeapMB: { workstation: { baseline: rows[0].workstation.heapMB, lastRounds: Math.round(avg(late, (r) => r.workstation.heapMB) * 10) / 10, change: delta((r) => r.workstation.heapMB) }, projector: { baseline: rows[0].projector.heapMB, lastRounds: Math.round(avg(late, (r) => r.projector.heapMB) * 10) / 10, change: delta((r) => r.projector.heapMB) } },
    domNodes: { workstation: { baseline: rows[0].workstation.nodes, last: rows[rows.length - 1].workstation.nodes }, projector: { baseline: rows[0].projector.nodes, last: rows[rows.length - 1].projector.nodes } },
    listeners: { workstation: { baseline: rows[0].workstation.listeners, last: rows[rows.length - 1].workstation.listeners }, projector: { baseline: rows[0].projector.listeners, last: rows[rows.length - 1].projector.listeners } },
    heapSnapshots: { rounds: keys, workstationMB: keys.map((k) => snaps[k].workstation.totalMB), projectorMB: keys.map((k) => snaps[k].projector.totalMB), grewBetweenFirstAndLast: growth },
    note: 'Headless Chrome, fake audio, one machine. "change" is the mean of the last three rounds minus the mean of the first three (round 1 is warm-up, so it is included in the first three: a real leak shows as a steady rise, a one-off allocation as a step).',
  };
  console.log('\nSUMMARY ' + JSON.stringify(summary, null, 1));
  writeFileSync(join(work, 'memory-churn.json'), JSON.stringify({ rows, summary }, null, 1));
} catch (error) {
  console.log('FAIL the run did not complete:', error.message.split('\n').slice(0, 4).join(' / '));
  process.exitCode = 1;
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
