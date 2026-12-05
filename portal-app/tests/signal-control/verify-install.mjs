// After an install: are Liquid Motion (001), Submerged (002) and Neo Tokyo (016) still there and playing, from the same
// library file the operator imports, with the Stage D build served by the operator's own server.mjs?
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE=http://localhost:<port>/portal SC_OVERLAY_FIXTURES
//   node --env-file=<.env.integration> tests/signal-control/verify-install.mjs
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
try {
  // openShow itself fails unless all three environments become "Video ready" from the library file and the linked folder.
  show = await openShow({ ids, name: 'verify-install', projectorWindow: true });
  check('Liquid Motion, Submerged and Neo Tokyo are all "Video ready" in the library', true);
  const { page, projector } = show;
  // During a crossfade the page holds several video elements, so each is followed by identity: the answer is the most any
  // single element that stayed in place and kept a picture moved forward in 0.7 s.
  const playing = async (p) => p.evaluate(async () => {
    const before = [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && v.videoWidth > 0).map((v) => ({ v, t: v.currentTime }));
    if (!before.length) return null;
    await new Promise((r) => setTimeout(r, 700));
    const moved = before.filter(({ v }) => v.isConnected && v.videoWidth > 0 && !v.paused).map(({ v, t }) => v.currentTime - t);
    return { moved: moved.length ? Math.max(...moved) : -1, videos: moved.length, width: before[0].v.videoWidth };
  });
  for (const [id, name] of [['001', 'Liquid Motion'], ['002', 'Submerged'], ['016', 'Neo Tokyo']]) {
    await show.take(id);
    await until(async () => (await page.locator('.sc-program__frame').count()) > 0, 5000);
    await sleep(6000); // the crossfade (4 s by default) has finished
    const a = await playing(page);
    const b = await playing(projector);
    check(`${name} (${id}) plays in both windows`, a && b && a.moved > 0.3 && b.moved > 0.3, JSON.stringify({ workstation: a, projector: b }));
  }
  const names = await page.evaluate(() => document.body.innerText);
  check('the build says nothing is wrong', !/could not|error/i.test((await page.getByTestId('notice').innerText().catch(() => '')) || ''));
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  void names;
} catch (error) {
  check('verification ran to the end', false, error.message.split('\n').slice(0, 3).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r).length;
console.log(`\nverify-install: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
