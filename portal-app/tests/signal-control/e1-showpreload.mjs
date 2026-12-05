// SHOW CUE CHANGES AND NEXT-CUE PRELOADING, measured in the real app: a looping show whose cues alternate between two different cinematics (001 and 002).
// For every cue change it records how the player switched (the deck's own report: `preloaded` or loaded cold, and how many ms the switch took) and the
// longest gap between presented frames of ANY visible video around it. Run on the frozen RC1 for the baseline and on RC2 to compare.
//   SC_BASE SC_SHOW_FOLDER SC_LIBRARY SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-showpreload.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep } from './d0-harness.mjs';
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
const CUES = 8; const LEN = 12;
let s = t.newShow('Preload show');
for (let i = 0; i < CUES; i += 1) { s = t.addCue(s, t.newCue(`Cue ${i + 1}`, LEN)); s = t.updateCue(s, s.cues[i].id, { presetId: i % 2 ? '002' : '001' }); }
writeFileSync(join(work, 'preload.json'), t.serializeShow(s));
try {
  show = await openShow({ ids, name: 'e1-showpreload', projectorWindow: true });
  const { page, projector } = show;
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  // frame-gap probe in the projector: the longest gap between presented frames of ANY visible video, with a stamp so each cue change can be read
  await projector.evaluate(() => {
    const st = { last: null, gaps: [] }; window.__gaps = st; const hooked = new WeakSet();
    const hook = (v) => { if (hooked.has(v)) return; hooked.add(v); const tick = (_, m) => { if (Number(getComputedStyle(v).opacity) > 0.01) { if (st.last !== null && m.expectedDisplayTime > st.last) { const g = m.expectedDisplayTime - st.last; if (g > 60) st.gaps.push({ at: Date.now(), ms: Math.round(g) }); } if (st.last === null || m.expectedDisplayTime > st.last) st.last = m.expectedDisplayTime; } v.requestVideoFrameCallback(tick); }; v.requestVideoFrameCallback(tick); };
    const host = document.querySelector('.sc-deck') ?? document.body; new MutationObserver(() => host.querySelectorAll('video').forEach(hook)).observe(host, { childList: true, subtree: true }); host.querySelectorAll('video').forEach(hook);
  });
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click();
  await page.getByTestId('show-import').setInputFiles(join(work, 'preload.json')); await sleep(800);
  const opts = await page.getByTestId('show-select').locator('option').allInnerTexts(); await page.getByTestId('show-select').selectOption({ label: opts.find((o) => o.includes('Preload show')) });
  await page.getByTestId('show-mode-automatic').check(); await page.getByTestId('show-loop-show').check(); await page.getByTestId('show-start').click();
  const switches = []; const seen = new Set(); const t0 = Date.now(); let lastKey = '';
  while (Date.now() - t0 < (CUES * LEN + 6) * 1000) {
    const a = await page.getByTestId('program-status').getAttribute('data-last-switch').catch(() => null);
    if (a && a !== lastKey) { lastKey = a; const [how, ms, key] = a.split(' '); switches.push({ atSec: Math.round((Date.now() - t0) / 100) / 10, how, ms: Number(ms), key }); }
    await sleep(250);
  }
  const gaps = await projector.evaluate(() => window.__gaps.gaps);
  console.log('  switches:', JSON.stringify(switches.map((x) => `${x.atSec}s ${x.how} ${x.ms}ms`)));
  console.log('  frame gaps over 60 ms in the projector (any visible video):', JSON.stringify(gaps.map((x) => x.ms)));
  const cueChanges = switches.filter((x) => x.atSec > 2);
  const pre = cueChanges.filter((x) => x.how === 'preloaded').length;
  const medianMs = [...cueChanges.map((x) => x.ms)].sort((a, b) => a - b)[Math.floor(cueChanges.length / 2)];
  writeFileSync(join(work, 'showpreload.json'), JSON.stringify({ switches, gaps, cueChanges: cueChanges.length, preloaded: pre, medianMs, maxGapMs: Math.max(0, ...gaps.map((g) => g.ms)) }, null, 1));
  check('the show changed cinematic several times', cueChanges.length >= CUES - 2, `${cueChanges.length} switches`);
  console.log(`  RESULT preloaded ${pre} of ${cueChanges.length}; median switch ${medianMs} ms; longest frame gap ${Math.max(0, ...gaps.map((g) => g.ms))} ms`);
  if (process.env.SC_EXPECT_PRELOAD === '1') check('every show cue change after the first found its next cinematic already prepared', pre >= cueChanges.length - 1, `${pre} of ${cueChanges.length}`);
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / ')); } finally { await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); }
const failed = results.filter((r) => !r.ok);
console.log(`\nshow preload: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
