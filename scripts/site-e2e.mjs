// E2E verification of the live VeilCard site with the demo wallet:
// connect demo wallet -> setup vault -> Autopilot -> decrypted owner view.
import { chromium } from 'playwright-core';

const SITE = process.env.SITE_URL || 'https://ajfaysal.github.io/confidential-agent-allowance/';
const launchOpts = { args: ['--no-sandbox'] };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, ...launchOpts }).catch(async () => {
  const { execSync } = await import('node:child_process');
  const p = execSync('which chromium || which chromium-browser || which google-chrome').toString().trim();
  return chromium.launch({ executablePath: p, ...launchOpts });
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
// Relay external requests through Node fetch (the VM egress proxy blocks Chromium CONNECT).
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
  } catch (e) {
    await route.abort();
  }
});
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });

await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(3000);
console.log('title:', await page.title());

await page.click('#btnDemoWallet');
await page.waitForTimeout(4000);
console.log('walletStatus:', await page.textContent('#walletStatus'));
console.log('walletAddr:', await page.textContent('#walletAddr'));
console.log('walletGas:', await page.textContent('#walletGas'));

await page.click('#btnSetup');
console.log('setup clicked; waiting for vault ready (FHE encryption can take minutes)…');
await page.waitForFunction(() => !document.querySelector('#btnAutopilot')?.disabled, null, { timeout: 900000 });
console.log('vaultInfo:', (await page.textContent('#vaultInfo')).slice(0, 300));

await page.waitForTimeout(8000);
await page.evaluate(() => document.querySelector('#btnAutopilot').click());
console.log('autopilot clicked; waiting for brief…');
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
    console.log('[apLog]', log.slice(lastLog.length).trim().slice(0, 500));
    lastLog = log;
  }
  if (brief?.includes('Total spent')) break;
  if (state === 'Stopped') throw new Error('Autopilot stopped: ' + log.slice(-400));
  await page.waitForTimeout(15000);
}
console.log('brief:', (await page.textContent('#apBrief')).slice(0, 600));
console.log('log tail:', (await page.textContent('#apLog')).slice(-800));

console.log('cmpPaid:', await page.textContent('#cmpPaid'));
console.log('cmpTx:', await page.textContent('#cmpTx'));
console.log('spentResearch:', await page.textContent('#spentResearch'));

// Switch to Scout and run its Autopilot (isolation check).
await page.evaluate(() => document.querySelector('#agentCardScout').click());
await page.waitForTimeout(15000);
console.log('viewCap after switch:', await page.textContent('#viewCap'));
await page.evaluate(() => document.querySelector('#btnAutopilot').click());
const deadline2 = Date.now() + 1200000;
let lastLog2 = '';
while (Date.now() < deadline2) {
  const snap = await page.evaluate(() => ({
    state: document.querySelector('#apState')?.textContent || '',
    brief: document.querySelector('#apBrief')?.textContent || '',
    log: document.querySelector('#apLog')?.textContent || '',
  })).catch(() => null);
  if (!snap) { await page.waitForTimeout(10000); continue; }
  if (snap.log !== lastLog2) { console.log('[scoutLog]', snap.log.slice(lastLog2.length).trim().slice(0, 400)); lastLog2 = snap.log; }
  if (snap.brief?.includes('Scout Agent')) break;
  if (snap.state === 'Stopped') throw new Error('Scout autopilot stopped: ' + snap.log.slice(-400));
  await page.waitForTimeout(12000);
}
console.log('scout brief:', (await page.textContent('#apBrief')).slice(0, 400));
console.log('spentScout:', await page.textContent('#spentScout'));
console.log('spentResearch after scout:', await page.textContent('#spentResearch'));

await page.click('#btnDecrypt');
await page.waitForTimeout(20000);
console.log('viewCap:', await page.textContent('#viewCap'));
console.log('viewBudget:', await page.textContent('#viewBudget'));
console.log('viewSpent:', await page.textContent('#viewSpent'));
console.log('viewBalance:', await page.textContent('#viewBalance'));
await page.screenshot({ path: '/tmp/site-e2e.png', fullPage: false });
await browser.close();
console.log('E2E DONE');
