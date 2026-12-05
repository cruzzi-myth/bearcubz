// LIBRARY MIGRATION between two different origins (two ports = two browser-storage origins), each with its own clean scratch profile. Legacy media that the old
// backup left out: videos copied into the browser as a preset's own master ("Copy into browser") and a picture converted to a video, plus thumbnails.
// SC_PHASE=export (origin A) builds the library through the operator screen and makes a Complete backup; SC_PHASE=import (origin B, another port) restores it
// and compares everything with what A recorded. Nothing here touches the owner's browser or library.
//   SC_PHASE=export|import SC_BASE=http://localhost:<port>/portal SC_FIXTURES SC_WORK ...   node --env-file=<.env.integration> tests/signal-control/e1-migration.mjs
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env(); const FIX = process.env.SC_FIXTURES; const PHASE = process.env.SC_PHASE ?? 'export';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL did not finish within 15 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 900_000); watchdog.unref?.();
const SPEC = [
  { name: 'Legacy One', category: 'Legacy', file: { name: 'clip_alpha.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(FIX, 'test-clip-a.mp4')) } },
  { name: 'Legacy Two', category: 'Legacy', file: { name: 'clip_beta.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(FIX, 'test-clip-b.mp4')) } },
  { name: 'Legacy Gif', category: 'Animations', file: { name: 'loop_gamma.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 10, { delaysCs: [8] })) } },
];
// a real (tiny, valid) PNG, used as the operator's own thumbnail for the first preset
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEklEQVR4nGP8z8Dwn4EIwDiqEQCnTwP9Uo+M3wAAAABJRU5ErkJggg==', 'base64');
const BACKUP = join(work, 'migration.scbackup'); const FACTS = join(work, 'migration-facts.json');
/** What the projector is playing: duration and size of the running short video. */
const playing = async (projector) => { await sleep(2500); return projector.evaluate(() => [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && !v.paused && v.duration < 60).map((v) => `${Math.round(v.duration * 10) / 10}|${v.videoWidth}x${v.videoHeight}`)); };
const rowOf = (page, id) => page.getByTestId(`library-${id}`);
const status = async (page, id) => ((await page.getByTestId(`library-status-${id}`).textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ');
try {
  show = await openShow({ ids, name: `e1-migration-${PHASE}`, projectorWindow: true, media: 'none' });
  let { page, projector } = show;
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(800);
  if (PHASE === 'export') {
    const facts = [];
    for (const [i, spec] of SPEC.entries()) {
      await page.getByTestId('add-preset').click(); await page.getByLabel('New preset name').fill(spec.name); await page.getByLabel('New preset category').fill(spec.category);
      await page.getByTestId('create-preset').click();
      const id = await until(async () => { const last = await page.locator('[data-testid="library-list"] > li').last().getAttribute('data-testid'); return last && last !== 'library-001' && (await rowOf(page, last.replace('library-', '')).textContent()).includes(spec.name) ? last.replace('library-', '') : null; }, 20_000, 300).then(async (ok) => ok ? (await page.locator('[data-testid="library-list"] > li').last().getAttribute('data-testid')).replace('library-', '') : '');
      check(`preset “${spec.name}” is created`, /^\d{3}$/.test(id), id);
      const row = rowOf(page, id); if ((await row.getAttribute('data-open')) !== 'yes') await row.getByRole('button', { name: /^Manage / }).click().catch(() => undefined);
      await page.getByTestId(`import-${id}`).setInputFiles(spec.file); // "Copy into browser": the preset's own master, stored in this browser
      const stored = await until(async () => /stored in this browser|copy/i.test(await status(page, id)), 120_000, 500);
      check(`“${spec.name}” holds a browser-stored copy`, stored, await status(page, id));
      if (i === 0) { await page.getByTestId(`thumbnail-${id}`).setInputFiles({ name: 'thumb.png', mimeType: 'image/png', buffer: PNG }); await sleep(1200); }
      await page.getByTestId(`library-${id}`).getByRole('button', { name: /^Send to program/ }).click().catch(() => undefined);
      facts.push({ ...spec, file: undefined, id, status: await status(page, id), played: await playing(projector) });
    }
    // an added preset that is still AWAITING MEDIA (no file at all): it must travel too
    await page.getByTestId('add-preset').click(); await page.getByLabel('New preset name').fill('Awaiting One'); await page.getByLabel('New preset category').fill('Later'); await page.getByTestId('create-preset').click(); await sleep(1500);
    check('an added preset awaiting media exists before the backup', ((await page.locator('[data-testid="library-list"]').textContent()) ?? '').includes('Awaiting One'));
    // settings that are not media: a preset's own reactive settings (a per-preset profile) and the Performance rendering profile
    const firstId = facts[0].id; const r0 = rowOf(page, firstId); if ((await r0.getAttribute('data-open')) !== 'yes') await r0.getByRole('button', { name: /^Manage / }).click().catch(() => undefined);
    await page.getByLabel(`${SPEC[0].name} uses its own reactive settings`).evaluate((el) => el.click()); await sleep(800);
    const ownSet = await page.getByLabel(`${SPEC[0].name} uses its own reactive settings`).isChecked().catch(() => false);
    await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('workload-performance').check(); await sleep(600); const perfSet = await page.getByTestId('workload-performance').isChecked(); await show.nav('Library');
    check('before the backup: the first preset has its own reactive settings and the Performance profile is chosen', ownSet && perfSet, `own ${ownSet}, performance ${perfSet}`);
    check('each legacy preset plays on the projector before the backup', facts.every((f) => f.played.length > 0), JSON.stringify(facts.map((f) => f.played)));
    await page.getByTestId('portable-toggle').click(); await page.getByTestId('backup-complete').click();
    const est = await page.getByTestId('backup-estimate').innerText(); console.log('  estimate:', est.replace(/\s+/g, ' ').slice(0, 160));
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('backup-start').click()]); await download.saveAs(BACKUP);
    await until(async () => /Complete backup with/.test((await page.getByTestId('portable-message').innerText().catch(() => '')) ?? ''), 120_000, 400);
    const msg = (await page.getByTestId('portable-message').innerText()).replace(/\s+/g, ' ');
    check('the Complete backup carries the legacy media (at least the 3 files) and reports nothing missing', /Complete backup with [3-9] media file/.test(msg) && !/missing|could not/i.test(msg), msg.slice(0, 200));
    writeFileSync(FACTS, JSON.stringify(facts, null, 1));
    check('the backup file is larger than the two video files together (the converted picture is stored smaller than its GIF) (the media really is inside)', statSync(BACKUP).size > SPEC.filter((s) => /mp4$/.test(s.file.name)).reduce((n, s) => n + s.file.buffer.length, 0), `${statSync(BACKUP).size} bytes`);
  } else {
    const facts = JSON.parse(readFileSync(FACTS, 'utf8'));
    check('this is a different origin with a clean library (none of the legacy presets exist)', (await page.locator('[data-testid="library-list"] > li').count()) > 0 && !((await page.locator('[data-testid="library-list"]').textContent()) ?? '').includes('Legacy One'), page.url());
    await page.getByTestId('portable-toggle').click(); await page.getByTestId('restore-input').setInputFiles(BACKUP); await page.getByTestId('restore-preview').waitFor({ timeout: 30_000 });
    console.log('  preview:', (await page.getByTestId('restore-preview').innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await page.getByTestId('restore-merge').click();
    await until(async () => /Merged:/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 180_000, 400);
    console.log('  merged:', (await page.getByTestId('portable-message').innerText()).replace(/\s+/g, ' ').slice(0, 260));
    await sleep(2500);
    const listText = (await page.locator('[data-testid="library-list"]').textContent()) ?? ''; // textContent: rows off screen are not laid out, so innerText would skip them
    for (const f of facts) check(`“${f.name}” came back by name`, listText.includes(f.name));
    check('the added preset that was awaiting media came back too (by name)', listText.includes('Awaiting One'));
    const newIds = await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.getAttribute('data-testid').replace('library-', '')));
    const byName = {}; for (const id of newIds) { const t = (await rowOf(page, id).textContent()) ?? ''; for (const f of facts) if (t.includes(f.name)) byName[f.name] = id; }
    for (const f of facts) {
      const id = byName[f.name]; if (!id) { check(`“${f.name}” can be played`, false, 'not found'); continue; }
      if ((await rowOf(page, id).getAttribute('data-open')) !== 'yes') await rowOf(page, id).getByRole('button', { name: /^Manage / }).click().catch(() => undefined);
      const cat = await page.getByTestId(`category-${id}`).inputValue().catch(() => '');
      check(`“${f.name}” kept its category (${f.category})`, cat === f.category, cat);
      await rowOf(page, id).getByRole('button', { name: /^Send to program/ }).click().catch(() => undefined);
      const got = await playing(projector);
      check(`“${f.name}” plays on the projector with the same duration and size as before`, got.length > 0 && JSON.stringify(got) === JSON.stringify(f.played), `${JSON.stringify(got)} vs ${JSON.stringify(f.played)}`);
    }
    check('the merge report says settings were restored and asks for a reload', /setting/.test(await page.getByTestId('portable-message').innerText()), (await page.getByTestId('portable-message').innerText()).replace(/\s+/g, ' ').slice(120, 330));
    await page.reload(); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
    const idOne = byName['Legacy One']; const r1 = rowOf(page, idOne); if ((await r1.getAttribute('data-open')) !== 'yes') await r1.getByRole('button', { name: /^Manage / }).click().catch(() => undefined);
    check('after the reload the restored preset has its own reactive settings (its profile came back, under the new preset number)', await page.getByLabel('Legacy One uses its own reactive settings').isChecked().catch(() => false), idOne);
    await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
    check('…and the Performance rendering profile is the one chosen', await page.getByTestId('workload-performance').isChecked().catch(() => false));
    await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 30_000 });
    // restoring the same backup again changes nothing (duplicate detection)
    const before = await page.locator('[data-testid="library-list"] > li').count();
    await page.getByTestId('restore-input').setInputFiles(BACKUP); await page.getByTestId('restore-preview').waitFor({ timeout: 30_000 }); await page.getByTestId('restore-merge').click();
    await sleep(8000);
    check('restoring the same backup a second time adds no duplicates', (await page.locator('[data-testid="library-list"] > li').count()) === before, `${before} → ${await page.locator('[data-testid="library-list"] > li').count()}`);
  }
  const errs = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e)); check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / ')); }
finally { await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); }
const failed = results.filter((r) => !r.ok); console.log(`\nmigration ${PHASE}: ${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
