// Stage D → earlier build → Stage D, in ONE Chrome profile at ONE address (so one set of browser storage).
// Proves that using the earlier build does not destroy chains made in Stage D, and that its own changes are kept.
//   SC_STAGE_D=<built Stage D dir>  SC_INSTALLED=<the rehearsal folder holding server.mjs and site/, read only>
//   SC_WORK=<scratch>  [SC_ROLLBACK_PORT=4291]
//   node --env-file=<.env.integration> tests/signal-control/d1-rollback.mjs
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { identities, sleep, until } from './d0-harness.mjs';
import { supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const { SC_STAGE_D: stageD, SC_INSTALLED: installed, SC_WORK: work } = process.env;
const port = Number(process.env.SC_ROLLBACK_PORT ?? 4291);
if (!stageD || !installed || !work) throw new Error('Set SC_STAGE_D, SC_INSTALLED and SC_WORK.');
const BASE = `http://localhost:${port}/portal`;
const here = import.meta.dirname;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

async function serve(kind) {
  const child = kind === 'stage-d'
    ? spawn('node', [join(here, 'pages-server.mjs'), stageD, String(port)], { stdio: 'ignore' })
    : spawn('node', [join(installed, 'server.mjs')], { env: { ...process.env, SC_LOCAL_PORT: String(port) }, stdio: 'ignore' });
  const up = await until(async () => (await fetch(`${BASE}/signal-control`, { redirect: 'manual' }).catch(() => null))?.status > 0, 15_000, 200);
  if (!up) { child.kill(); throw new Error(`The ${kind} server did not start on ${port}`); }
  return { stop: async () => { child.kill(); await sleep(600); } };
}

const { ids, cleanup } = await identities(work);
const profile = join(work, `rollback-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;

/** One browser session of the named build, in the shared profile. */
async function visit(kind, label, steps) {
  const server = await serve(kind);
  const context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1440, height: 900 } });
  try {
    await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
    await answerConfirms(context);
    await scopedStorage(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const raw = (name) => page.evaluate((n) => window.localStorage.getItem(window.scName(n)), name);
    const json = async (name) => JSON.parse((await raw(name)) ?? 'null');
    await page.goto(`${BASE}/signal-control/library`);
    await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
    await sleep(1200);
    const tools = {
      page, raw, json,
      goFx: async () => { await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name: 'Engine', exact: true }).click(); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-rack').waitFor(); await sleep(400); },
      goLibrary: async () => { await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name: 'Library', exact: true }).click(); await page.getByTestId('library-001').waitFor(); await sleep(300); },
      ownPart: async (id, label, on) => {
        const row = page.getByTestId(`library-${id}`);
        if ((await row.getAttribute('data-open')) !== 'yes') await row.getByRole('button', { name: /^Manage / }).click();
        await row.locator('summary', { hasText: 'own look' }).click().catch(() => undefined);
        await row.getByLabel(new RegExp(`uses its own ${label}`)).setChecked(on);
        await sleep(400);
      },
      saveChain: async (name) => { await page.getByLabel('FX configuration name').fill(name); await page.getByTestId('fx-save').click(); await sleep(400); },
      savedNames: async () => page.getByLabel('Load a saved FX configuration').locator('option').allTextContents(),
      effectKeys: (rack) => (rack?.effects ?? []).map((e) => e.uid ?? e.id),
    };
    try { await steps(tools); } catch (error) {
      await page.screenshot({ path: join(work, `rollback-failed-${label.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
      console.log(`${label} stopped at: ${error.message.split('\n').slice(0, 4).join(' / ')} (page ${page.url()})`);
      throw error;
    }
    const bad = errors.filter((m) => !/ResizeObserver/.test(m));
    check(`${label}: no page errors`, bad.length === 0, bad.slice(0, 2).join(' | '));
  } finally {
    await context.close().catch(() => undefined);
    await server.stop();
  }
}

const state = {};
const hasLiquid = (rack) => (rack?.effects ?? []).some((e) => /^lq-/.test(e.id));
try {
  // ---- A: Stage D makes chains an earlier build cannot hold.
  await visit('stage-d', 'A Stage D', async (t) => {
    await t.goFx();
    for (const id of ['lq-flow', 'lq-chrome']) await t.page.getByTestId('fx-add').selectOption(id);
    await t.saveChain('Rehearsal A');
    await t.saveChain('Remove me');
    await t.goLibrary();
    await t.ownPart('001', 'effect chain', true);
    state.a = { fx: await t.json('sc5.fx'), saved: await t.json('sc5.fx-saved'), profiles: await t.json('sc5.preset-profiles'), shadow: await t.raw('sc5.d-shadow') };
    check('A: the live chain holds the two Liquid effects', hasLiquid(state.a.fx));
    check('A: a saved chain holds them', hasLiquid(state.a.saved?.['Rehearsal A']));
    check('A: preset 001 took its own chain with them', hasLiquid(state.a.profiles?.['001']?.fx));
    const shadow = JSON.parse(state.a.shadow ?? 'null');
    check('A: a complete copy is kept under its own name', shadow?.v === 1 && hasLiquid(shadow.fx) && hasLiquid(shadow.saved?.['Rehearsal A']) && hasLiquid(shadow.profiles?.['001']));
  });

  // ---- B: the earlier build (your installed copy) is used and changes things.
  await visit('installed', 'B earlier build', async (t) => {
    await t.goFx();
    // Loading a saved chain replaces the live one, so delete first, then change the live chain and save it.
    await t.page.getByLabel('Load a saved FX configuration').selectOption('Remove me');
    await sleep(300);
    await t.page.getByRole('button', { name: /^Delete/ }).click();
    await sleep(500);
    await t.page.getByTestId('fx-vignette').getByLabel('Enable Vignette').setChecked(true);
    await sleep(400);
    await t.saveChain('Made in Stage C');
    await t.goLibrary();
    await t.ownPart('002', 'colour palette', true);
    state.b = { fx: await t.json('sc5.fx'), saved: await t.json('sc5.fx-saved'), profiles: await t.json('sc5.preset-profiles'), shadow: await t.raw('sc5.d-shadow') };
    check('B: the earlier build rewrote the live chain without the Liquid effects (it really does drop them)', !hasLiquid(state.b.fx));
    check('B: it rewrote preset 001’s chain without them too', !hasLiquid(state.b.profiles?.['001']?.fx));
    check('B: it did not touch the complete copy', state.b.shadow === state.a.shadow);
    check('B: its own changes are stored', state.b.fx.effects.find((e) => e.id === 'vignette')?.enabled === true && Boolean(state.b.profiles?.['002']?.palette) && 'Made in Stage C' in state.b.saved && !('Remove me' in state.b.saved));
  });

  // ---- C: Stage D again.
  await visit('stage-d', 'C Stage D again', async (t) => {
    const notice = await t.page.getByTestId('notice').innerText().catch(() => '');
    check('C: it says the chains were restored', /restored/i.test(notice), notice.slice(0, 140));
    await t.goFx();
    for (const id of ['lq-flow', 'lq-chrome']) check(`C: ${id} is back in the live chain`, await t.page.getByTestId(`fx-${id}`).count() === 1);
    check('C: the earlier build’s change (Vignette on) is kept', await t.page.getByTestId('fx-vignette').getByLabel('Enable Vignette').isChecked());
    const names = await t.savedNames();
    check('C: saved chains: the one from Stage D is there, the one made in the earlier build is there, the one it deleted stays deleted', names.includes('Rehearsal A') && names.includes('Made in Stage C') && !names.includes('Remove me'), names.join(', '));
    await t.page.getByLabel('Load a saved FX configuration').selectOption('Rehearsal A');
    await sleep(500);
    check('C: loading “Rehearsal A” brings back both Liquid effects', await t.page.getByTestId('fx-lq-flow').count() === 1 && await t.page.getByTestId('fx-lq-chrome').count() === 1);
    await t.goLibrary();
    await t.ownPart('003', 'colour palette', true); // a Stage D write of the preset settings
    const profiles = await t.json('sc5.preset-profiles');
    check('C: preset 001’s own chain has its Liquid effects again once saved', hasLiquid(profiles?.['001']?.fx));
    check('C: preset 002 keeps the palette set in the earlier build', Boolean(profiles?.['002']?.palette));
    const fx = await t.json('sc5.fx');
    check('C: the live chain, saved by Stage D, holds the Liquid effects', hasLiquid(fx));
    const shadow = JSON.parse((await t.raw('sc5.d-shadow')) ?? 'null');
    check('C: the complete copy follows: it has the chain, the saved chain and preset 001, and not the deleted one', hasLiquid(shadow?.fx) && hasLiquid(shadow?.saved?.['Rehearsal A']) && !('Remove me' in (shadow?.saved ?? {})) && hasLiquid(shadow?.profiles?.['001']));
    state.c = { fx, profiles };
  });

  // ---- D: a second trip through the earlier build, then back, must end the same.
  await visit('installed', 'D earlier build again', async (t) => {
    await t.goFx();
    // The chain loaded in C had Vignette off, so switching it ON is a real change that the earlier build will save.
    await t.page.getByTestId('fx-vignette').getByLabel('Enable Vignette').setChecked(true);
    await sleep(400);
    await t.goLibrary();
    await t.ownPart('003', 'colour palette', false);
    check('D: the earlier build dropped them again', !hasLiquid(await t.json('sc5.fx')) && !hasLiquid((await t.json('sc5.preset-profiles'))?.['001']?.fx));
  });
  await visit('stage-d', 'E Stage D once more', async (t) => {
    await t.goFx();
    check('E: both Liquid effects are back once more', await t.page.getByTestId('fx-lq-flow').count() === 1 && await t.page.getByTestId('fx-lq-chrome').count() === 1);
    check('E: the earlier build’s second change (Vignette on) is kept', await t.page.getByTestId('fx-vignette').getByLabel('Enable Vignette').isChecked());
    const names = await t.savedNames();
    check('E: the saved chains are unchanged', names.includes('Rehearsal A') && names.includes('Made in Stage C'));
  });
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n')[0]);
} finally {
  await cleanup();
  rmSync(profile, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
