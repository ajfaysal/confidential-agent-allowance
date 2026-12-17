// One-command demo: creates demo keys (.env) if missing, deploys the vault if
// needed, starts the paid-API server, and runs the Autopilot agent end-to-end.
// Requires the owner wallet to hold a little BSC testnet tBNB for gas.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey } from 'viem/accounts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, '.env');

// 1. Ensure demo keys exist (reuse the project deployer key as owner when present).
import { homedir } from 'node:os';
const deployerKeyPath = join(homedir(), '.config', 'bnb-privacy', 'deployer.key');
if (!existsSync(envPath) || !readFileSync(envPath, 'utf8').includes('OWNER_PRIVATE_KEY')) {
  const ownerKey = existsSync(deployerKeyPath) ? readFileSync(deployerKeyPath, 'utf8').trim() : generatePrivateKey();
  const lines = [
    `OWNER_PRIVATE_KEY=${ownerKey}`,
    `AGENT_PRIVATE_KEY=${generatePrivateKey()}`,
    `AGENT_B_PRIVATE_KEY=${generatePrivateKey()}`,
    `PROVIDER_PRIVATE_KEY=${generatePrivateKey()}`,
    'PORT=3000',
    '',
  ];
  writeFileSync(envPath, lines.join('\n'), { mode: 0o600 });
  console.log('Created .env with testnet demo keys (owner = project deployer wallet).');
}

// Reload config now that .env exists.
const { VAULT_ADDRESS, AGENTS, EXPLORER, fmtUnits } = await import('./config.mjs');
const { makeClients } = await import('./fhe.mjs');
const { privateKeyToAccount } = await import('viem/accounts');

const owner = privateKeyToAccount(process.env.OWNER_PRIVATE_KEY);
const { publicClient } = makeClients(process.env.OWNER_PRIVATE_KEY);
const balance = await publicClient.getBalance({ address: owner.address });
console.log(`Owner ${owner.address} — tBNB: ${Number(balance) / 1e18}`);
if (balance === 0n) {
  console.error(`\nFund the owner wallet with free BSC testnet tBNB, then re-run npm run demo.`);
  console.error(`Faucets: https://testnet.bnbchain.org/faucet-smart  |  Telegram: @bnbchain_official_bot`);
  console.error(`Address: ${owner.address}`);
  process.exit(1);
}

// 2. Deploy if needed.
if (!VAULT_ADDRESS) {
  console.log('Deploying vault to BSC testnet…');
  await new Promise((resolve, reject) => {
    const p = spawn('node', ['scripts/deploy-testnet.mjs'], { cwd: root, stdio: 'inherit', env: process.env });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`deploy exited ${code}`))));
  });
}

// 3. Start API server.
console.log('Starting paid-API server…');
const server = spawn('node', ['server/index.mjs'], { cwd: root, stdio: 'inherit', env: process.env });
await new Promise((r) => setTimeout(r, 2500));

// 4. Autopilot run.
try {
  const { VeilAgent } = await import('./agent.mjs');
  const research = AGENTS.find((a) => a.id === 'research');
  const agent = new VeilAgent({
    privateKey: process.env.AGENT_PRIVATE_KEY,
    cap: research.cap,
    budget: research.budget,
  });
  console.log(`\n${research.name} ${agent.account.address} — Autopilot start (one start, no further clicks)\n`);

  const brief = [];
  const ask = await agent.buy('ask', 'In two sentences: why do AI agents need spending limits when they pay for API calls?');
  if (ask.answer) brief.push(`Ask: ${ask.answer}`);

  const sum = await agent.buy('summarize', ask.answer || 'AI agents need spending limits to prevent runaway costs and abuse.');
  if (sum.answer) brief.push(`Summary: ${sum.answer}`);

  const over = await agent.buy('summarize', 'This call is priced above the cap on purpose.', { amountOverride: 2_000_000n });
  brief.push(over.refused ? 'Over-cap attempt: refused on-chain (0 transferred)' : 'Over-cap attempt: unexpectedly paid');

  const tr = await agent.buy('translate', 'Confidential payments keep budgets private.');
  if (tr.answer) brief.push(`Translate: ${tr.answer}`);

  const se = await agent.buy('sentiment', 'This agent paid for four API calls and the chain never saw a single amount. Brilliant.');
  if (se.answer) brief.push(`Sentiment: ${se.answer}`);

  console.log('\n===== AUTOPILOT BRIEF =====');
  for (const line of brief) console.log(line);
  console.log(`\nSpent ${fmtUnits(agent.spent)} / ${fmtUnits(research.budget)} cUSDC across ${agent.payments.filter((p) => p.paid > 0n).length} paid calls.`);

  const scoutPreset = AGENTS.find((a) => a.id === 'scout');
  const scout = new VeilAgent({
    privateKey: process.env.AGENT_B_PRIVATE_KEY,
    cap: scoutPreset.cap,
    budget: scoutPreset.budget,
  });
  console.log(`\n${scoutPreset.name} ${scout.account.address} — tighter secret limits (cap ${fmtUnits(scoutPreset.cap)}, budget ${fmtUnits(scoutPreset.budget)})\n`);
  const sAsk = await scout.buy('ask', 'In one sentence: what is a confidential payment?');
  const sOver = await scout.buy('summarize', 'Scout over-cap attempt.', { amountOverride: 500_000n });
  console.log(`Scout spent ${fmtUnits(scout.spent)} / ${fmtUnits(scoutPreset.budget)} cUSDC; over-cap refused: ${!!sOver.refused}. Budgets are isolated per agent.`);
  for (const p of agent.payments) console.log(`- ${p.service}: ${fmtUnits(p.paid)} cUSDC — ${EXPLORER}/tx/${p.txHash}`);
} finally {
  server.kill();
}
