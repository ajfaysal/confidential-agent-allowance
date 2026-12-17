// Records the VeilCard demo video: live site walkthrough with real on-chain
// Autopilot run. Writes markers.json with segment timestamps for editing.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'demo-work');
mkdirSync(outDir, { recursive: true });
const SITE = process.env.SITE_URL || 'https://ajfaysal.github.io/confidential-agent-allowance/';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: { dir: outDir, size: { width: 1920, height: 1080 } },
});
const page = await context.newPage();
await page.route('**/*', async (route) => {
  const req = route.request();
  const u = new URL(req.url());
  if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return route.continue();
  try {
    const fwdHeaders = { ...req.headers(), origin: 'https://ajfaysal.github.io', referer: 'https://ajfaysal.github.io/confidential-agent-allowance/' };
    const res = await fetch(req.url(), {
      method: req.method(),
      headers: fwdHeaders,
      body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer(),
    });
    const body = Buffer.from(await res.arrayBuffer());
    const headers = {};
    res.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'content-length'].includes(k)) headers[k] = v; });
    headers['access-control-allow-origin'] = '*';
    headers['access-control-allow-headers'] = '*';
    headers['access-control-allow-methods'] = '*';
    await route.fulfill({ status: res.status, headers, body });
  } catch {
    await route.abort();
  }
});

const t0 = Date.now();
const markers = [];
const mark = (name) => {
  const t = (Date.now() - t0) / 1000;
  markers.push({ name, t });
  console.log(`[marker] ${name} @ ${t.toFixed(1)}s`);
};
const scrollTo = async (sel, wait = 2500) => {
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), sel);
  await page.waitForTimeout(wait);
};

mark('hero');
await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4500);
await page.evaluate(() => window.scrollBy({ top: 500, behavior: 'smooth' }));
await page.waitForTimeout(3000);
await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
await page.waitForTimeout(1500);

mark('wallet');
await scrollTo('#demo', 1500);
await page.evaluate(() => document.querySelector('#btnDemoWallet').click());
await page.waitForTimeout(3500);

mark('setup');
await page.evaluate(() => document.querySelector('#btnSetup').click());
await page.waitForFunction(() => !document.querySelector('#btnAutopilot')?.disabled, null, { timeout: 900000 });
mark('setup-done');
await page.waitForTimeout(3000);

mark('autopilot');
await scrollTo('#autopilot', 1500);
await page.evaluate(() => document.querySelector('#btnAutopilot').click());
const deadline = Date.now() + 1500000;
let lastLog = '';
while (Date.now() < deadline) {
  const snap = await page.evaluate(() => ({
    state: document.querySelector('#apState')?.textContent || '',
    brief: document.querySelector('#apBrief')?.textContent || '',
    log: document.querySelector('#apLog')?.textContent || '',
  })).catch(() => null);
  if (!snap) { await page.waitForTimeout(10000); continue; }
  const { state, brief, log } = snap;
  if (log !== lastLog) {
    console.log('[apLog]', log.slice(lastLog.length).trim().slice(0, 300));
    lastLog = log;
  }
  if (brief?.includes('Total spent')) break;
  if (state === 'Stopped') throw new Error('Autopilot stopped: ' + log.slice(-400));
  await page.waitForTimeout(10000);
}
mark('brief');
await scrollTo('#apBrief', 3500);

mark('decrypt');
await page.evaluate(() => document.querySelector('#btnDecrypt').click());
await page.waitForTimeout(25000);
await scrollTo('#viewSpent', 3000);

mark('chain-proof');
const txHref = await page.getAttribute('#chainLink', 'href');
console.log('chainLink:', txHref);
if (txHref) {
  const p2 = await context.newPage();
  await p2.goto(txHref, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await p2.waitForTimeout(6000);
  await p2.evaluate(() => window.scrollBy({ top: 600, behavior: 'smooth' }));
  await p2.waitForTimeout(4000);
  await p2.close();
}
mark('roadmap');
await page.evaluate(() => document.querySelector('#roadmap')?.scrollIntoView({ behavior: 'smooth' }) || window.scrollTo({ top: document.body.scrollHeight * 0.75, behavior: 'smooth' }));
await page.waitForTimeout(4000);
await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
await page.waitForTimeout(2500);
mark('end');

const videoPath = await page.video().path();
await context.close();
await browser.close();
writeFileSync(join(outDir, 'markers.json'), JSON.stringify({ markers, videoPath }, null, 2));
console.log('video:', videoPath);
console.log(JSON.stringify(markers, null, 2));
