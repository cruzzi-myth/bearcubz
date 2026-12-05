// Launches the installed Google Chrome the way a user would — WITHOUT the automation flags that switch off background
// timer throttling, occluded-window handling and renderer backgrounding — and attaches to it over CDP.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function launchRealChrome({ profile, port = 9333, headless = false, extraArgs = [] }) {
  mkdirSync(profile, { recursive: true });
  const args = [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check', '--window-size=1920,1080', ...(headless ? ['--headless=new'] : []), ...extraArgs, 'about:blank'];
  const child = spawn(CHROME, args, { stdio: 'ignore' });
  let browser = null;
  for (let attempt = 0; attempt < 60 && !browser; attempt += 1) {
    await new Promise((r) => setTimeout(r, 500));
    // noDefaults: without it Playwright turns on focus emulation, and every page then claims to be visible and runs
    // unthrottled however it is covered or minimised.
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true }).catch(() => null);
  }
  if (!browser) { child.kill(); throw new Error('Chrome did not start'); }
  return {
    browser,
    context: browser.contexts()[0],
    args,
    async close() {
      const session = await browser.newBrowserCDPSession().catch(() => null);
      await session?.send('Browser.close').catch(() => undefined);
      await new Promise((r) => setTimeout(r, 1500));
      child.kill();
    },
  };
}

/** Resident memory and CPU of every process belonging to one browser profile. */
export function processTotals(profile) {
  const rows = execFileSync('ps', ['-axo', 'rss=,%cpu=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n').filter((l) => l.includes(profile));
  let rss = 0;
  let cpu = 0;
  // The same numbers split by what each process is: the browser itself, each renderer (a page: the workstation, the projector), the
  // graphics process, and utility processes by kind (network, video decoding, audio…). Resident size, so shared pages count in each.
  const byType = {};
  const renderers = [];
  for (const row of rows) {
    const [r, c] = row.trim().split(/\s+/); rss += Number(r) || 0; cpu += Number(c) || 0;
    const type = /--type=([a-z-]+)/.exec(row)?.[1] ?? 'browser';
    const sub = /--utility-sub-type=([A-Za-z0-9._]+)/.exec(row)?.[1];
    const key = type === 'utility' && sub ? `utility:${sub.split('.').pop()}` : type === 'gpu-process' ? 'gpu' : type;
    byType[key] = (byType[key] ?? 0) + (Number(r) || 0) / 1024;
    if (type === 'renderer') renderers.push(Math.round((Number(r) || 0) / 1024));
  }
  for (const k of Object.keys(byType)) byType[k] = Math.round(byType[k]);
  return { processes: rows.length, rssMB: Math.round(rss / 1024), cpuPercent: Math.round(cpu), byType, rendererMB: renderers.sort((a, b) => b - a) };
}

/** Moves / minimises / full-screens the native window that holds `page`. */
export async function setWindow(page, bounds) {
  const session = await page.context().newCDPSession(page);
  const { windowId } = await session.send('Browser.getWindowForTarget');
  if (bounds.windowState && bounds.windowState !== 'normal') await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => undefined);
  await session.send('Browser.setWindowBounds', { windowId, bounds });
  await session.detach();
}

/** Fills a file input with real files from disk (any size): the File objects stay backed by those paths, not copied. */
export async function setFiles(page, selector, files) {
  const session = await page.context().newCDPSession(page);
  const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`no element ${selector}`);
  await session.send('DOM.setFileInputFiles', { files, nodeId });
  await session.detach();
}
