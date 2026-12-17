// E2E verification of the live VeilCard site with the demo wallet:
// connect demo wallet -> setup vault -> Autopilot -> decrypted owner view.
import { chromium } from 'playwright-core';

const URL = process.env.SITE_URL || 'https://ajfaysal.github.io/confidential-agent-allowance/';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] }).catch(async () => {
  const { execSync } = await import('node:child_process');
  const p = execSync('which chromium || which chromium-browser || which google-chrome').toString().trim();
  return chromium.launch({ executablePath: p, args: ['--no-sandbox'] });
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(3000);
console.log('title:', await page.title());

await page.click('#btnDemoWallet');
await page.waitForTimeout(4000);
console.log('walletStatus:', await page.textContent('#walletStatus'));
console.log('walletAddr:', await page.textContent('#walletAddr'));
console.log('walletGas:', await page.textContent('#walletGas'));

await page.click('#btnSetup');
console.log('setup clicked; waiting for vault ready (FHE encryption can take minutes)…');
await page.waitForFunction(() => document.querySelector('#vaultInfo')?.textContent?.includes('0x'), null, { timeout: 900000 });
console.log('vaultInfo:', (await page.textContent('#vaultInfo')).slice(0, 300));

await page.click('#btnAutopilot');
console.log('autopilot clicked; waiting for brief…');
await page.waitForFunction(() => document.querySelector('#apBrief')?.textContent?.includes('Total spent'), null, { timeout: 900000 });
console.log('brief:', (await page.textContent('#apBrief')).slice(0, 600));
console.log('log tail:', (await page.textContent('#apLog')).slice(-800));

await page.click('#btnDecrypt');
await page.waitForTimeout(20000);
console.log('viewCap:', await page.textContent('#viewCap'));
console.log('viewBudget:', await page.textContent('#viewBudget'));
console.log('viewSpent:', await page.textContent('#viewSpent'));
console.log('viewBalance:', await page.textContent('#viewBalance'));
await page.screenshot({ path: '/tmp/site-e2e.png', fullPage: false });
await browser.close();
console.log('E2E DONE');
