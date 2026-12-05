// Visual review launcher: opens a visible Google Chrome, signed in to the DEV project as a temporary administrator,
// on the local Signal Control workstation. Close the browser (or press Ctrl+C) and the temporary account is deleted.
// The linked media folder and loaded artwork stay in the review profile (~/.signal-control-review), so set them up once.
//   1) in one terminal:  (set -a; . <dev .env.local>; set +a; npx vite --port 5173 --strictPort)
//   2) in another:       node --env-file=<dev .env.integration> tests/signal-control/review.mjs
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:5173';
const manifestPath = join(tmpdir(), `sc5-review-manifest-${process.pid}.json`);
const ids = await createIdentities(manifestPath);
let context;
let finished = false;
async function finish() {
  if (finished) return;
  finished = true;
  await context?.close().catch(() => undefined);
  const problems = await destroy(ids.manifest, manifestPath);
  console.log(problems.length ? `CLEANUP PROBLEMS (manifest kept at ${manifestPath}): ${problems.join(' | ')}` : 'Temporary review account removed.');
  process.exit(problems.length ? 1 : 0);
}
process.on('SIGINT', () => void finish());
process.on('uncaughtException', (error) => { console.error(error.message); void finish(); });

context = await chromium.launchPersistentContext(join(homedir(), '.signal-control-review'), { channel: 'chrome', headless: false, viewport: null, args: ['--window-size=1920,1080'] });
context.on('close', () => void finish());
const key = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
await context.addInitScript(([k, v]) => { try { if (!window.sessionStorage.getItem('sc-review')) { window.localStorage.setItem(k, v); window.sessionStorage.setItem('sc-review', '1'); } } catch { /* blank page */ } }, [key, JSON.stringify(ids.identities.admin.session)]);
const page = await context.newPage(); // not the initial tab: Chrome refuses fullscreen there under automation
await Promise.all(context.pages().filter((p) => p !== page).map((p) => p.close()));
await page.goto(`${BASE}/signal-control`);
console.log(`Review window open. In Library:
  1. “Link media folder” and choose the folder that holds your original masters (the original 1129.mov plays as it is);
  2. under artwork, load the numbered files (001.jpg … 015.jpg) from your local artwork folder.
Close the browser when done.`);
