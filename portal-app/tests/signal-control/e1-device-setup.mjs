// DEVICE SETUP in the djay Link window, in the real app (dev project, test accounts, no Link helper running).
// Checks: status indicators are shown and never claim "not installed" from "not running"; both guides are collapsed by default and open on click;
// every command shown is exactly the tested one (deviceSetupText.ts) and the Copy buttons put exactly that text on the clipboard; the workflow has
// its 9 steps and the routing guide its 16; the BlackHole link is the official page; no personal path or private address appears; the library is
// unchanged and there are no page errors.
//   SC_DEV_PORTAL=<dev build> SC_BASE=http://localhost:<port>/portal SC_WORK=<dir> node --env-file=<.env.integration> tests/signal-control/e1-device-setup.mjs
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { service } from '../integration/signal-control-identities.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, identities, openShow, sleep } from './d0-harness.mjs';
import * as T from '../../src/features/signal-control/ui/deviceSetupText.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const { work } = env(); const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const PAGE_PORT = Number(new URL(process.env.SC_BASE).port);
const { ids, cleanup } = await identities(work);
let show = null; let pageServer = null;
try {
  pageServer = spawn(process.execPath, [join(HERE, 'pages-server.mjs'), process.env.SC_DEV_PORTAL, String(PAGE_PORT)], { stdio: 'ignore' }); await sleep(1500);
  show = await openShow({ ids, name: 'e1-device-setup', projectorWindow: false });
  const { page, context } = show;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://localhost:${PAGE_PORT}` });
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  const lib0 = ((await page.getByTestId('media-health').textContent()) ?? '').replace(/\s+/g, ' ').replace(/Re-check.*$/, '').trim();
  await show.nav('Performance');
  await page.getByRole('button', { name: 'djay Link', exact: true }).click();
  const setup = page.getByTestId('device-setup'); await setup.waitFor({ timeout: 10_000 });
  check('the djay Link window shows the device setup with its status indicators', await setup.isVisible());
  const status = (id) => page.getByTestId(id).innerText();
  await sleep(2500);
  const helper = await status('dev-helper');
  check('helper status without a helper says not running, and does not claim it is not installed', /not running/.test(helper) && /unknown/.test(helper) && !/not installed\b(?!,)/.test(helper), helper);
  check('Ableton Link session is unknown while the helper is not connected', /unknown/.test(await status('dev-session')), await status('dev-session'));
  for (const id of ['dev-source', 'dev-mic', 'dev-input', 'dev-activity']) check(`status "${id}" is shown`, (await status(id)).trim().length > 0, await status(id));
  check('no audio input running is reported as such', /no input running/.test(await status('dev-activity')) && /none/.test(await status('dev-input')));
  await page.getByRole('dialog').screenshot({ path: join(work, 'device-setup-closed.png') }).catch(() => undefined);
  const link = page.getByTestId('setup-link'); const audio = page.getByTestId('setup-audio');
  check('both guides are collapsed by default', !(await link.evaluate((d) => d.open)) && !(await audio.evaluate((d) => d.open)));
  await page.getByTestId('setup-link-summary').click(); await page.getByTestId('setup-audio-summary').click();
  await page.getByRole('dialog').screenshot({ path: join(work, 'device-setup-open.png') }).catch(() => undefined);
  check('both guides open on click', (await link.evaluate((d) => d.open)) && (await audio.evaluate((d) => d.open)));
  check('the summaries are titled as specified', (await page.getByTestId('setup-link-summary').innerText()) === 'ABLETON LINK // TEMPO SYNCHRONIZATION' && (await page.getByTestId('setup-audio-summary').innerText()) === 'BLACKHOLE // AUDIO REACTIVITY');
  check('the performance workflow has 9 steps', (await page.getByTestId('setup-link-workflow').locator('> li').count()) === 9);
  check('the routing guide has 16 steps', (await page.getByTestId('setup-audio-routing').locator('> li').count()) === 16);
  const cmds = { 'link-install': T.LINK_INSTALL_COMMAND, 'link-uninstall': T.LINK_UNINSTALL_COMMAND, 'link-open': T.LINK_OPEN_APP_COMMAND, 'node-check': T.NODE_CHECK_COMMAND, 'node-brew': T.NODE_BREW_COMMAND, 'blackhole-brew': T.BLACKHOLE_BREW_COMMAND };
  for (const [id, text] of Object.entries(cmds)) {
    const shown = await page.getByTestId(`cmd-${id}`).innerText();
    await page.getByTestId(`copy-${id}`).click(); await sleep(200);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check(`command ${id} is shown and copied exactly`, shown === text && clip === text, shown);
  }
  check('ad-hoc signing and no notarisation are stated, with no bypass', /ad-hoc signed and not notarised/.test(await page.getByTestId('setup-signing').innerText()) && /never removes that protection/.test(await page.getByTestId('setup-signing').innerText()));
  // Administrator download: real function on the development project, the package placed in the private bucket for this test only
  const ZIP = process.env.SC_PACKAGE; let placed = false;
  if (ZIP) {
    check('the test package is the one whose SHA-256 the site trusts', createHash('sha256').update(readFileSync(ZIP)).digest('hex') === T.LINK_PACKAGE_SHA256);
    const up = await service.storage.from('signal-control-installers').upload(T.LINK_PACKAGE_ZIP, readFileSync(ZIP), { contentType: 'application/zip', upsert: true }); placed = !up.error;
    await page.getByTestId('installer-get').click();
    const cmdEl = page.getByTestId('cmd-link-download'); await cmdEl.waitFor({ timeout: 20_000 });
    const cmd = await cmdEl.innerText();
    check('administrator gets a download command with a signed link, the trusted SHA-256 and a 10-minute countdown', cmd.includes(`echo '${T.LINK_PACKAGE_SHA256}  ${T.LINK_PACKAGE_ZIP}' | shasum -a 256 -c -`) && /\/storage\/v1\/object\/sign\/signal-control-installers\//.test(cmd) && /within (9|10):/.test(await page.getByTestId('installer-expiry').innerText()), cmd.replace(/token=[^']+/, 'token=<hidden>'));
    check('the download command never pipes into a shell and runs nothing it downloaded', !/\|\s*(ba|z)?sh\b/.test(cmd) && !/install\.sh|unzip/.test(cmd));
    await page.getByTestId('copy-link-download').click(); await sleep(200);
    check('Copy puts exactly that command on the clipboard', (await page.evaluate(() => navigator.clipboard.readText())) === cmd);
    const home = join(work, 'clean-home'); mkdirSync(join(home, 'Downloads'), { recursive: true });
    let out1 = ''; try { out1 = execFileSync('/bin/zsh', ['-c', cmd], { env: { ...process.env, HOME: home }, encoding: 'utf8' }); } catch (e) { out1 = String(e.stdout ?? '') + String(e.message); }
    check('step 1 in Terminal downloads and verifies (prints OK)', out1.includes(`${T.LINK_PACKAGE_ZIP}: OK`), out1.trim().slice(-80));
    let ok2 = false; try { execFileSync('/bin/zsh', ['-c', T.LINK_INSTALL_COMMAND], { env: { ...process.env, HOME: home, SCL_NO_REGISTER: '1' }, encoding: 'utf8' }); ok2 = true; } catch { /* reported */ }
    const helper = join(home, 'Library', 'Application Support', 'Signal Control Link', 'Link helper', 'linkhelper');
    let q = 'none'; try { q = execFileSync('xattr', ['-p', 'com.apple.quarantine', helper], { encoding: 'utf8' }); } catch { /* no mark */ }
    check('step 2 installs; the installed helper carries no download mark (nothing removed it: curl never set one)', ok2 && existsSync(helper) && q === 'none');
    let ok3 = false; try { execFileSync('/bin/zsh', ['-c', T.LINK_UNINSTALL_COMMAND], { env: { ...process.env, HOME: home }, encoding: 'utf8' }); ok3 = !existsSync(helper); } catch { /* reported */ }
    check('the uninstall command removes it', ok3);
  }
  if (placed) await service.storage.from('signal-control-installers').remove([T.LINK_PACKAGE_ZIP]);
  check('BlackHole links to the official page', (await audio.locator(`a[href="${T.BLACKHOLE_URL}"]`).count()) === 1);
  check('the BlackHole Homebrew command is exactly "brew install blackhole-2ch"', T.BLACKHOLE_BREW_COMMAND === 'brew install blackhole-2ch');
  const all = await page.getByRole('dialog').innerText();
  check('no personal path, repository or worktree appears', !/\/Users\/|\.claude|worktree|signal-control-local/.test(all));
  check('no Intel or Windows support is advertised', /Intel Macs and Windows are not supported/.test(all) && !/supports? (Intel|Windows)/i.test(all));
  check('existing Link controls are still there', await page.getByTestId('djay-start-helper').isVisible() && await page.getByTestId('djay-retry').isVisible() && await page.getByTestId('djay-use-link').isVisible());
  await page.keyboard.press('Escape'); await sleep(500);
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  const lib1 = ((await page.getByTestId('media-health').textContent()) ?? '').replace(/\s+/g, ' ').replace(/Re-check.*$/, '').trim();
  check('the library summary is unchanged', lib0 === lib1, `${lib0} → ${lib1}`);
  const errs = show.pageErrors.filter((e) => !/Failed to load resource|WebSocket connection to/i.test(e));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / ')); }
finally { try { pageServer?.kill('SIGKILL'); } catch { /* gone */ } await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); }
const failed = results.filter((r) => !r.ok); console.log(`\nDevice setup: ${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
