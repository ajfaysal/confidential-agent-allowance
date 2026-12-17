// Live proof run: starts the paid-API server, runs the full Autopilot flow on
// BSC testnet, independently re-verifies every payment on-chain, and writes proof.json.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2];
}

const { VAULT_ADDRESS, DEFAULT_CAP, DEFAULT_BUDGET, EXPLORER, fmtUnits } = await import('../server/config.mjs');
const { makeSdk, decryptUint64 } = await import('../server/fhe.mjs');
const { VAULT_ABI } = await import('../server/abi.mjs');
const { VeilAgent } = await import('../server/agent.mjs');

if (!VAULT_ADDRESS) {
  console.error('No vault deployed yet (deployments.json missing).');
  process.exit(1);
}

const deployments = JSON.parse(readFileSync(join(root, 'deployments.json'), 'utf8'));
console.log(`Vault: ${VAULT_ADDRESS}`);

const server = spawn('node', ['server/index.mjs'], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
await new Promise((r) => setTimeout(r, 3000));

const steps = [];
try {
  const agent = new VeilAgent({ privateKey: process.env.AGENT_PRIVATE_KEY, cap: DEFAULT_CAP, budget: DEFAULT_BUDGET });
  console.log(`Agent ${agent.account.address} — Autopilot start\n`);

  const ask = await agent.buy('ask', 'In two sentences: why do AI agents need spending limits when they pay for API calls?');
  steps.push({ step: 'ask', ...ask, paid: String(ask.paid ?? 0n) });
  const sum = await agent.buy('summarize', ask.answer || 'AI agents need spending limits to prevent runaway costs and abuse.');
  steps.push({ step: 'summarize', ...sum, paid: String(sum.paid ?? 0n) });
  const over = await agent.buy('summarize', 'This call is priced above the cap on purpose.', { amountOverride: 2_000_000n });
  steps.push({ step: 'over-cap-refusal', ...over, paid: String(over.paid ?? 0n) });
  const tr = await agent.buy('translate', 'Confidential payments keep budgets private.');
  steps.push({ step: 'translate', ...tr, paid: String(tr.paid ?? 0n) });
  const se = await agent.buy('sentiment', 'This agent paid for four API calls and the chain never saw a single amount. Brilliant.');
  steps.push({ step: 'sentiment', ...se, paid: String(se.paid ?? 0n) });

  // Independent re-verification straight from chain state.
  console.log('\n--- Independent on-chain verification ---');
  const { sdk: ownerSdk, publicClient } = makeSdk(process.env.OWNER_PRIVATE_KEY);
  const verified = [];
  for (const s of steps) {
    const receipt = await publicClient.getTransactionReceipt({ hash: s.txHash });
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    verified.push({ step: s.step, txHash: s.txHash, status: receipt.status, blockNumber: String(receipt.blockNumber), gasUsed: String(receipt.gasUsed), timestamp: String(block.timestamp) });
    console.log(`${s.step}: tx ${s.txHash} status=${receipt.status} block=${receipt.blockNumber} gas=${receipt.gasUsed}`);
  }
  // Owner decrypts final spend + balance from chain handles.
  const spendHandle = await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getSpentToday' });
  const spentToday = await decryptUint64(ownerSdk, spendHandle, VAULT_ADDRESS);
  const balHandle = await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getVaultBalance' });
  const vaultBalance = await decryptUint64(ownerSdk, balHandle, VAULT_ADDRESS);
  console.log(`Owner-decrypted spentToday: ${fmtUnits(spentToday)} cUSDC`);
  console.log(`Owner-decrypted vaultBalance: ${fmtUnits(vaultBalance)} cUSDC`);

  const proof = {
    network: 'bsc-testnet',
    chainId: 97,
    vault: VAULT_ADDRESS,
    token: deployments.token,
    owner: deployments.owner,
    agent: deployments.agent,
    provider: deployments.provider,
    deployTxs: deployments.txs,
    autopilot: steps.map((s) => ({ step: s.step, invoiceId: s.invoiceId, paidBaseUnits: s.paid, paidDisplay: fmtUnits(BigInt(s.paid)), txHash: s.txHash, explorer: `${EXPLORER}/tx/${s.txHash}`, refused: !!s.refused, answerPreview: (s.answer || '').slice(0, 160) })),
    verified,
    ownerDecrypted: { spentTodayBaseUnits: String(spentToday), vaultBalanceBaseUnits: String(vaultBalance) },
    ranAt: new Date().toISOString(),
  };
  writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log('\nproof.json written.');
  console.log(JSON.stringify(proof, null, 2));
} finally {
  server.kill();
}
