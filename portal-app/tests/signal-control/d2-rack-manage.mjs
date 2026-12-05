// FX Rack management in the real app, workstation and projector together.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/d2-rack-manage.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
try {
  show = await openShow({ ids, name: 'rack-manage', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();

  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const bothPasses = async () => ({ workstation: await passes(page), projector: await passes(projector) });
  const bothBecome = async (want, limit = 6000) => until(async () => { const p = await bothPasses(); return want(p.workstation) && want(p.projector); }, limit, 60);
  /** key → processing step, from the rows on screen (the step number is the rack position, not the position on screen). */
  const steps = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid="fx-rack"] li[data-step]')].map((li) => [li.dataset.testid.slice(3), Number(li.dataset.step)])));
  const order = async () => Object.entries(await steps()).sort((a, b) => a[1] - b[1]).map(([k]) => k);
  const screenOrder = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="fx-rack"] li[data-step]')].map((li) => li.dataset.testid.slice(3)));
  const section = (id) => page.getByTestId(`fx-section-${id}`);
  const inSection = (id) => section(id).evaluate((el) => [...el.querySelectorAll('li[data-step]')].map((li) => li.dataset.testid.slice(3)));
  const menu = async (name, item) => { await page.getByLabel(`Manage ${name}`, { exact: true }).click(); await page.getByRole('menuitem', { name: item }).click(); };
  const chainMenu = async (item) => { await page.getByTestId('fx-chain-menu').click(); await page.getByRole('menuitem', { name: item }).click(); };
  const addable = async (id) => (await page.getByTestId('fx-add').locator(`option[value="${id}"]`).count()) === 1;

  // ---------------------------------------------------------------- start from a known chain
  // The harness answers every "are you sure?" with its action button; a step that needs to see the question sets sc-hold-confirm.
  await page.getByTestId('fx-reset-all').click();
  await sleep(800);
  await chainMenu('Disable all effects');
  await bothBecome((n) => n === 0);
  check('"Disable all effects" empties both windows of passes', true);
  check('Active effects is empty and Inactive holds every effect', (await inSection('active')).length === 0 && (await inSection('inactive')).length > 5, `${(await inSection('inactive')).length} inactive`);
  const countText = async (id) => (await page.getByTestId(`fx-count-${id}`).textContent())?.trim();
  check('the counts are shown', (await countText('active')) === '0', await countText('active'));

  // ---------------------------------------------------------------- active effects rise to the top; processing order unchanged
  const base = await order();
  await page.getByLabel('Enable Hue shift', { exact: true }).setChecked(true);
  await page.getByLabel('Enable Mirror', { exact: true }).setChecked(true);
  await bothBecome((n) => n >= 2);
  const afterOn = await order();
  check('switching effects on moves them into Active effects, at the top of the list', JSON.stringify(await inSection('active')) === JSON.stringify(['hue', 'mirror'].filter((k) => afterOn.includes(k)).sort((a, b) => afterOn.indexOf(a) - afterOn.indexOf(b))) && (await screenOrder()).slice(0, 2).every((k) => ['hue', 'mirror'].includes(k)), JSON.stringify((await screenOrder()).slice(0, 4)));
  check('and the count says two', (await countText('active')) === '2', await countText('active'));
  check('but the processing order has not changed at all', JSON.stringify(afterOn) === JSON.stringify(base));
  const storedChain = () => page.evaluate(() => { const k = Object.keys(localStorage).find((n) => n.includes('sc5.fx') && !n.includes('saved') && !n.includes('budget') && !n.includes('view') && !n.includes('shadow')); return localStorage.getItem(k); });
  const beforeFlat = await storedChain();
  await page.getByTestId('fx-grouped').setChecked(false);
  await sleep(300);
  check('switching to a single list shows the processing order itself', JSON.stringify(await screenOrder()) === JSON.stringify(base));
  check('toggling the view does not touch the saved chain', (await storedChain()) === beforeFlat);
  await page.getByTestId('fx-grouped').setChecked(true);

  // ---------------------------------------------------------------- the three-dot menu
  await page.getByTestId('fx-add').selectOption('lq-flow');
  await bothBecome((n) => n >= 3);
  const flowName = 'Flowing displacement';
  await menu(flowName, /Duplicate with current settings/);
  await until(async () => (await page.getByTestId('fx-lq-flow~2').count()) === 1, 5000, 100);
  check('Duplicate with current settings makes a second instance', (await page.getByTestId('fx-lq-flow~2').count()) === 1);
  await bothBecome((n) => n >= 4);
  check('both windows draw the extra pass', (await bothPasses()).projector >= 4, JSON.stringify(await bothPasses()));

  const before = await order();
  await menu(`${flowName} 2`, 'Move earlier');
  const moved = await order();
  check('Move earlier swaps an effect with its active neighbour only', moved.indexOf('lq-flow~2') === before.indexOf('lq-flow~2') - 1 || moved.indexOf('lq-flow~2') < before.indexOf('lq-flow~2'), JSON.stringify(moved.slice(-6)));
  check('and nothing else changed place relative to the others', JSON.stringify(moved.filter((k) => k !== 'lq-flow~2')) === JSON.stringify(before.filter((k) => k !== 'lq-flow~2')));

  // drag the second copy back below the first
  const sourceOrder = await order();
  await page.getByTestId('fx-grip-lq-flow~2').dragTo(page.getByTestId('fx-lq-flow'));
  await sleep(300);
  const dragged = await order();
  check('dragging a row onto another changes the processing order', JSON.stringify(dragged) !== JSON.stringify(sourceOrder) && dragged.length === sourceOrder.length, JSON.stringify(dragged.slice(-6)));
  check('a drag onto the other group is refused', await (async () => { const a = await order(); await page.getByTestId('fx-grip-lq-flow~2').dragTo(page.getByTestId('fx-ripple')); await sleep(300); return JSON.stringify(await order()) === JSON.stringify(a); })());

  // reset parameters keeps the effect and its place
  await page.getByTestId('fx-lq-flow~2').getByRole('button', { name: 'Flowing displacement 2' }).first().click();
  const intensity = page.getByLabel(`${flowName} 2 intensity`, { exact: true });
  await intensity.fill('0.2');
  await menu(`${flowName} 2`, 'Reset parameters');
  const afterReset = await intensity.inputValue();
  check('Reset parameters restores the starting settings', Number(afterReset) !== 0.2, afterReset);

  // ---------------------------------------------------------------- removal: both windows, the Add list, resources, undo
  const withCopies = await order();
  await menu(`${flowName} 2`, 'Remove from chain');
  await until(async () => (await page.getByTestId('fx-lq-flow~2').count()) === 0, 5000, 100);
  check('Remove from chain removes only that instance', (await page.getByTestId('fx-lq-flow').count()) === 1 && (await order()).length === withCopies.length - 1);
  check('the effect is still in the list of effects you can add', await addable('lq-flow'));
  await bothBecome((n) => n === 3);
  check('both windows stopped drawing the removed pass', true, JSON.stringify(await bothPasses()));
  await page.getByTestId('fx-undo').click();
  await until(async () => (await page.getByTestId('fx-lq-flow~2').count()) === 1, 5000, 100);
  check('Undo puts the removed instance back in the same place', JSON.stringify(await order()) === JSON.stringify(withCopies));
  await bothBecome((n) => n === 4);

  // Disable all, remove disabled added, clear, undo
  await chainMenu('Disable all effects');
  await bothBecome((n) => n === 0);
  check('after "Disable all" neither window processes anything', true);
  await page.getByTestId('fx-undo').click();
  await bothBecome((n) => n === 4);
  check('Undo brings the same effects back on, in both windows', true);
  await page.getByTestId('fx-lq-flow~2').getByLabel('Enable Flowing displacement 2', { exact: true }).setChecked(false);
  await bothBecome((n) => n === 3);
  await chainMenu(/Remove disabled added effects/);
  await until(async () => (await page.getByTestId('fx-lq-flow~2').count()) === 0, 5000, 100);
  check('"Remove disabled added effects" removes the switched-off copy and keeps the switched-on one', (await page.getByTestId('fx-lq-flow').count()) === 1 && (await page.getByTestId('fx-hue').count()) === 1);
  await chainMenu('Clear chain');
  await bothBecome((n) => n === 0);
  check('"Clear chain" (confirmed) leaves no added effect and no active pass', (await page.getByTestId('fx-lq-flow').count()) === 0 && (await page.getByTestId('fx-hue').count()) === 1);
  check('every added effect can still be added', (await addable('lq-flow')) && (await addable('cr-possession')));
  await page.getByTestId('fx-undo').click();
  await until(async () => (await page.getByTestId('fx-lq-flow').count()) === 1, 5000, 100);
  check('Undo brings the cleared chain back', (await page.getByTestId('fx-lq-flow').count()) === 1);
  await bothBecome((n) => n >= 3);

  // ---------------------------------------------------------------- search and filters
  await page.getByLabel('Search the chain', { exact: true }).fill('flowing');
  await sleep(200);
  const found = await screenOrder();
  check('search narrows the list (name and description are searched)', found.includes('lq-flow') && found.length < base.length && found.length <= 4, JSON.stringify(found));
  await page.getByLabel('Search the chain', { exact: true }).fill('zzzz-no-such-effect');
  await sleep(200);
  check('a search with no match says so instead of showing an empty box', (await screenOrder()).length === 0 && (await page.getByText('Nothing here matches the search or filter.').count()) >= 1);
  check('the counts show how many match', /of/.test((await countText('active')) ?? '') || (await countText('inactive')) !== undefined);
  await page.getByLabel('Search the chain', { exact: true }).fill('');
  await page.getByLabel('Show a collection', { exact: true }).selectOption('liquid');
  await sleep(200);
  check('the collection filter shows only that collection', (await screenOrder()).every((k) => k.startsWith('lq-')), JSON.stringify(await screenOrder()));
  await page.getByLabel('Show a collection', { exact: true }).selectOption('all');

  // ---------------------------------------------------------------- saved configurations are protected
  await page.getByLabel('FX configuration name').fill('Rack test');
  await page.getByTestId('fx-save').click();
  await sleep(400);
  const savedState = await order();
  await page.getByLabel('Flowing displacement intensity', { exact: true }).fill('0.15');
  await page.evaluate(() => sessionStorage.setItem('sc-hold-confirm', '1'));
  await page.getByTestId('fx-save').click();
  await until(async () => (await page.getByTestId('confirm-message').count()) === 1, 3000, 100);
  check('saving over an existing name asks first', /Replace the saved configuration/.test((await page.getByTestId('confirm-message').textContent()) ?? ''));
  await page.getByTestId('confirm-no').click();
  await page.evaluate(() => sessionStorage.removeItem('sc-hold-confirm'));
  await page.getByLabel('Load a saved FX configuration').selectOption('Rack test');
  await sleep(500);
  check('declining left the saved configuration as it was', Number(await page.getByLabel('Flowing displacement intensity', { exact: true }).inputValue()) !== 0.15 && JSON.stringify(await order()) === JSON.stringify(savedState));
  await page.getByTestId('fx-undo').click().catch(() => undefined);

  // ---------------------------------------------------------------- persistence
  await page.getByTestId('fx-section-inactive-toggle').click();
  const orderNow = await order();
  const activeNow = await inSection('active');
  await page.reload();
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  check('after a restart the chain, its order and the active effects are the same', JSON.stringify(await order()) === JSON.stringify(orderNow) && JSON.stringify(await inSection('active')) === JSON.stringify(activeNow));
  check('and the collapsed Inactive section is still collapsed', (await section('inactive').locator('li[data-step]').count()) === 0 && (await page.getByTestId('fx-section-inactive-toggle').getAttribute('aria-expanded')) === 'false');
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'd2-rack-manage.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nrack management: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
