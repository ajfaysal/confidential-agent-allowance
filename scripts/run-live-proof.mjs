// Multi-agent live proof: Research Agent + Scout Agent run against the deployed
// vault on BSC testnet; every payment is independently re-verified on-chain,
// per-agent spend isolation is decrypted and checked, and proof.json is written.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2];
}

const { VAULT_ADDRESS, AGENTS, EXPLORER, fmtUnits } = await import('../server/config.mjs');
const { makeSdk, decryptUint64 } = await import('../server/fhe.mjs');
const { VAULT_ABI } = await import('../server/abi.mjs');
const { VeilAgent } = await import('../server/agent.mjs');
const { keccak256, toHex } = await import('viem');

if (!VAULT_ADDRESS) {
  console.error('No vault deployed yet (deployments.json missing).');
  process.exit(1);
}
const deployments = JSON.parse(readFileSync(join(root, 'deployments.json'), 'utf8'));
console.log(`Vault: ${VAULT_ADDRESS}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function decryptRetry(sdk, handle, tries = 8) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await decryptUint64(sdk, handle, VAULT_ADDRESS);
    } catch (e) {
      last = e;
      await sleep(5000);
    }
  }
  throw last;
}

// Fund Scout agent gas if needed.
const { sdk: ownerSdk, publicClient, walletClient: ownerWallet } = makeSdk(process.env.OWNER_PRIVATE_KEY);
const scout = deployments.agents.find((a) => a.id === 'scout');
const scoutBal = await publicClient.getBalance({ address: scout.address });
if (scoutBal < 10n ** 16n) {
  const h = await ownerWallet.sendTransaction({ to: scout.address, value: 2n * 10n ** 16n });
  await publicClient.waitForTransactionReceipt({ hash: h });
  console.log(`Scout funded 0.02 tBNB (${h})`);
}

const server = spawn('node', ['server/index.mjs'], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
await new Promise((r) => setTimeout(r, 3000));

const runs = [];
async function runAgent(preset, key, plan) {
  const agent = new VeilAgent({ privateKey: key, cap: preset.cap, budget: preset.budget });
  console.log(`\n=== ${preset.name} ${agent.account.address} (cap ${fmtUnits(preset.cap)}, budget ${fmtUnits(preset.budget)}) ===`);
  const steps = [];
  for (const [service, input, opts] of plan) {
    let r = await agent.buy(service, input, opts || {});
    if (!r.answer && !r.refused) {
      console.log('AI answer missing; retrying purchase once…');
      await sleep(10000);
      r = await agent.buy(service, input, opts || {});
    }
    steps.push({ agent: preset.id, step: service + (opts?.amountOverride ? '-overcap' : ''), invoiceId: r.invoiceId, txHash: r.txHash, paid: String(r.paid ?? 0n), refused: !!r.refused, answerPreview: (r.answer || '').slice(0, 160) });
  }
  runs.push({ preset, agent, steps });
  return steps;
}

try {
  const research = AGENTS.find((a) => a.id === 'research');
  const scoutPreset = AGENTS.find((a) => a.id === 'scout');

  await runAgent(research, process.env.AGENT_PRIVATE_KEY, [
    ['ask', 'In two sentences: why do AI agents need spending limits when they pay for API calls?'],
    ['summarize', 'AI agents need spending limits to prevent runaway costs, prompt-injection drains, and unpredictable bills. Encrypted caps enforce the limit without revealing the budget.'],
    ['summarize', 'This call is priced above the cap on purpose.', { amountOverride: 2_000_000n }],
    ['translate', 'Confidential payments keep budgets private.'],
    ['sentiment', 'This agent paid for four API calls and the chain never saw a single amount. Brilliant.'],
  ]);

  await runAgent(scoutPreset, process.env.AGENT_B_PRIVATE_KEY, [
    ['ask', 'In one sentence: what is a confidential payment?'],
    ['summarize', 'Scout agents scan cheaply: small caps, small budgets, many tiny checks.'],
    ['summarize', 'Scout over-cap attempt.', { amountOverride: 500_000n }],
    ['sentiment', 'Tiny budgets, total privacy. Excellent.'],
  ]);

  console.log('\n--- Independent on-chain verification ---');
  const verified = [];
  for (const run of runs) {
    for (const s of run.steps) {
      const receipt = await publicClient.getTransactionReceipt({ hash: s.txHash });
      const handle = await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getReceipt', args: [keccak256(toHex(s.invoiceId))] });
      const paid = await decryptRetry(ownerSdk, handle);
      const priceByStep = { ask: 50000n, summarize: 100000n, translate: 50000n, sentiment: 30000n };
      const baseStep = s.step.replace('-overcap', '');
      const expected = s.step.endsWith('-overcap') ? 0n : priceByStep[baseStep];
      const ok = receipt.status === 'success' && paid === expected;
      verified.push({ agent: s.agent, step: s.step, invoiceId: s.invoiceId, txHash: s.txHash, explorer: `${EXPLORER}/tx/${s.txHash}`, status: receipt.status, blockNumber: String(receipt.blockNumber), gasUsed: String(receipt.gasUsed), paidBaseUnits: String(paid), paidDisplay: fmtUnits(paid), verified: ok, answerPreview: s.answerPreview });
      console.log(`${s.agent}/${s.step}: status=${receipt.status} paid=${fmtUnits(paid)} verified=${ok}`);
      if (!ok) throw new Error(`Verification failed for ${s.agent}/${s.step}`);
    }
  }

  const agentViews = {};
  for (const preset of AGENTS) {
    const addr = deployments.agents.find((a) => a.id === preset.id).address;
    const cap = await decryptRetry(ownerSdk, await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getPerCallCap', args: [addr] }));
    const budget = await decryptRetry(ownerSdk, await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getDailyBudget', args: [addr] }));
    const spent = await decryptRetry(ownerSdk, await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getSpentToday', args: [addr] }));
    agentViews[preset.id] = { address: addr, capBaseUnits: String(cap), budgetBaseUnits: String(budget), spentTodayBaseUnits: String(spent) };
    console.log(`${preset.name}: cap ${fmtUnits(cap)}, budget ${fmtUnits(budget)}, spent ${fmtUnits(spent)}`);
  }

  // Isolation check: Scout must NOT be able to decrypt Research spend.
  const { sdk: scoutSdk } = makeSdk(process.env.AGENT_B_PRIVATE_KEY);
  const researchAddr = deployments.agents.find((a) => a.id === 'research').address;
  const researchSpendHandle = await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getSpentToday', args: [researchAddr] });
  let isolationOk = false;
  try {
    await decryptUint64(scoutSdk, researchSpendHandle, VAULT_ADDRESS);
    console.log('ISOLATION FAILED: Scout decrypted Research spend');
  } catch {
    isolationOk = true;
    console.log('Isolation verified: Scout cannot decrypt Research spend (ACL denied).');
  }

  const proof = {
    network: 'bsc-testnet',
    chainId: 97,
    vault: VAULT_ADDRESS,
    vaultExplorer: `${EXPLORER}/address/${VAULT_ADDRESS}`,
    token: deployments.token,
    underlying: deployments.underlying,
    owner: deployments.owner,
    agents: deployments.agents,
    provider: deployments.provider,
    deployTxs: Object.fromEntries(Object.entries(deployments.txs).map(([k, v]) => [k, { txHash: v, explorer: `${EXPLORER}/tx/${v}` }])),
    autopilot: verified,
    ownerDecrypted: agentViews,
    isolation: { scoutCanDecryptResearchSpend: !isolationOk, verified: isolationOk },
    verifiedAt: new Date().toISOString(),
  };
  writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log('\nproof.json written — multi-agent run verified.');
} finally {
  server.kill();
}
