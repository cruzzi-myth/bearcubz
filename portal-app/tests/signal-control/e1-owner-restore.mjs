// RESTORE OF A REAL COMPLETE BACKUP into a clean, isolated scratch profile on a separate origin (a copy of the owner's file; the owner's browser and library are never used).
// Records the library summary (presets, playable, need attention, added videos), every preset's name and status, the saved cue sets, the universal assets and the overlay
// artwork before and after a reload, and writes them to <SC_WORK>/owner-restore.json for comparison with the backup's own manifest. A second restore must add nothing.
//   SC_BACKUP=<copy of the .scbackup> SC_BASE SC_WORK ...   node --env-file=<.env.integration> tests/signal-control/e1-owner-restore.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
const { work } = env(); const BACKUP = process.env.SC_BACKUP; if (!BACKUP) throw new Error('Set SC_BACKUP.');
const results = []; const check = (n, ok, d = '') => { results.push({ name: n, ok: Boolean(ok), detail: d }); console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ` (${d})` : ''}`); };
const { ids, cleanup } = await identities(work); let show = null; const out = {};
const watchdog = setTimeout(async () => { console.log('FAIL did not finish within 40 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 40 * 60_000); watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-owner-restore', projectorWindow: false, media: 'none' });
  const { page } = show;
  const health = async () => ((await page.getByTestId('media-health').textContent()) ?? '').replace(/\s+/g, ' ').replace(/Re-check.*$/, '').trim();
  const rows = async () => page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => { const id = e.dataset.testid.replace('library-', ''); return { id, text: (e.textContent ?? '').replace(/\s+/g, ' ').slice(0, 160), status: (e.querySelector(`[data-testid="library-status-${id}"]`)?.textContent ?? '').replace(/\s+/g, ' '), thumb: Boolean(e.querySelector('img')) }; }));
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  out.before = { health: await health() }; console.log('  before:', out.before.health);
  await page.getByTestId('portable-toggle').click(); await page.getByTestId('restore-input').setInputFiles(BACKUP);
  await page.getByTestId('restore-preview').waitFor({ timeout: 600_000 });
  out.preview = (await page.getByTestId('restore-preview').innerText()).replace(/\s+/g, ' '); console.log('  preview:', out.preview.slice(0, 500));
  const t0 = Date.now(); await page.getByTestId('restore-merge').click();
  check('the merge finishes', await until(async () => /Merged:/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 1_800_000, 2000), `${Math.round((Date.now() - t0) / 1000)} s`);
  out.merged = (await page.getByTestId('portable-message').innerText()).replace(/\s+/g, ' '); out.mergeSeconds = Math.round((Date.now() - t0) / 1000); console.log('  merged:', out.merged);
  await page.reload(); await page.getByTestId('library-001').waitFor({ timeout: 120_000 }); await sleep(8000);
  out.after = { health: await health(), rows: await rows() }; console.log('  after reload:', out.after.health);
  await show.nav('Sets'); await sleep(800); out.savedSets = await page.getByTestId('set-load').locator('option').allTextContents();
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  if ((await page.getByTestId('restore-input').count()) === 0) await page.getByTestId('portable-toggle').click().catch(() => undefined);
  const before2 = await health(); await page.getByTestId('restore-input').setInputFiles(BACKUP); await page.getByTestId('restore-preview').waitFor({ timeout: 600_000 });
  await page.getByTestId('restore-merge').click(); await until(async () => /Merged:/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 1_800_000, 2000);
  out.second = (await page.getByTestId('portable-message').innerText()).replace(/\s+/g, ' '); await sleep(3000);
  check('a second restore of the same file adds nothing', (await health()) === before2, `${before2} → ${await health()}`);
  const errs = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e)); check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / ')); }
finally { writeFileSync(join(work, 'owner-restore.json'), JSON.stringify(out, null, 1)); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); }
const failed = results.filter((r) => !r.ok); console.log(`\nowner restore: ${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
