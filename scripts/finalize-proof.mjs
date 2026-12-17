// Finalizes live proof: completes the sentiment purchase (its first payment
// succeeded on-chain but the free AI backends briefly failed), then verifies
// every transaction and decryption on-chain and writes proof.json.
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
const { keccak256, toHex } = await import('viem');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function decryptRetry(sdk, handle, tries = 6) {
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

// Canonical Autopilot run of 2026-12-17 (tx hashes from the live run log).
const canonical = [
  { step: 'ask', invoiceId: 'inv_3fe20296ee97448a', txHash: '0x837116044b1dc019ba2d01623860ec3a7f682998122c326fb3171670329b04a6', expectedPaid: 50000n },
  { step: 'summarize', invoiceId: 'inv_097603f73d777ebd', txHash: '0xfdead81d51499afe413b37cb7b9a47990d17eb4063dca074fb6f6d3a6dfdf7ae', expectedPaid: 100000n },
  { step: 'over-cap-refusal', invoiceId: 'inv_d786d67670cc9bb7', txHash: '0x05c587572ee30f01d150051e91c765bc3295f4db0bac16b8ca0368809b17f4be', expectedPaid: 0n },
  { step: 'translate', invoiceId: 'inv_e671102852ccfd65', txHash: '0x03656014320fdc79629c9fd087b504f68205752bacca79a10dfda484885af71d', expectedPaid: 50000n },
  { step: 'sentiment', invoiceId: 'inv_5ab2beb415396b78', txHash: '0x9967ace06855326cf7832c7f0fad0e37008ababee8ff0b1962e4bcf1194cf804', expectedPaid: 30000n },
];

const server = spawn('node', ['server/index.mjs'], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
await new Promise((r) => setTimeout(r, 3000));

try {
  const agent = new VeilAgent({ privateKey: process.env.AGENT_PRIVATE_KEY, cap: DEFAULT_CAP, budget: DEFAULT_BUDGET });
  console.log('Completing sentiment purchase (fresh invoice; first payment proof remains on-chain)…');
  let completion;
  for (let attempt = 1; attempt <= 3 && !completion?.answer; attempt++) {
    completion = await agent.buy('sentiment', 'This agent paid for four API calls and the chain never saw a single amount. Brilliant.');
    if (!completion.answer) {
      console.log(`Attempt ${attempt} did not return an answer; waiting before retry…`);
      await sleep(15000);
    }
  }
  if (!completion?.answer) throw new Error('Sentiment completion failed after retries');
  console.log(`Sentiment answer: ${completion.answer}`);

  const { sdk: ownerSdk, publicClient } = makeSdk(process.env.OWNER_PRIVATE_KEY);
  const deployments = JSON.parse(readFileSync(join(root, 'deployments.json'), 'utf8'));

  const all = [
    ...canonical,
    { step: 'sentiment-completion', invoiceId: completion.invoiceId, txHash: completion.txHash, expectedPaid: 30000n },
  ];
  const verified = [];
  for (const s of all) {
    const receipt = await publicClient.getTransactionReceipt({ hash: s.txHash });
    const handle = await publicClient.readContract({
      address: VAULT_ADDRESS,
      abi: VAULT_ABI,
      functionName: 'getReceipt',
      args: [keccak256(toHex(s.invoiceId))],
    });
    const paid = await decryptRetry(ownerSdk, handle);
    const ok = receipt.status === 'success' && paid === s.expectedPaid;
    verified.push({ step: s.step, invoiceId: s.invoiceId, txHash: s.txHash, explorer: `${EXPLORER}/tx/${s.txHash}`, status: receipt.status, blockNumber: String(receipt.blockNumber), gasUsed: String(receipt.gasUsed), paidBaseUnits: String(paid), paidDisplay: fmtUnits(paid), verified: ok });
    console.log(`${s.step}: status=${receipt.status} paid=${fmtUnits(paid)} verified=${ok}`);
    if (!ok) throw new Error(`Verification failed for ${s.step}`);
  }

  const spent = await decryptRetry(ownerSdk, await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getSpentToday' }));
  const cap = await decryptRetry(ownerSdk, await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getPerCallCap' }));
  const budget = await decryptRetry(ownerSdk, await publicClient.readContract({ address: VAULT_ADDRESS, abi: VAULT_ABI, functionName: 'getDailyBudget' }));
  console.log(`Owner view — cap ${fmtUnits(cap)}, budget ${fmtUnits(budget)}, spentToday ${fmtUnits(spent)}`);

  const proof = {
    network: 'bsc-testnet',
    chainId: 97,
    vault: VAULT_ADDRESS,
    vaultExplorer: `${EXPLORER}/address/${VAULT_ADDRESS}`,
    token: deployments.token,
    underlying: deployments.underlying,
    owner: deployments.owner,
    agent: deployments.agent,
    provider: deployments.provider,
    deployTxs: Object.fromEntries(Object.entries(deployments.txs).map(([k, v]) => [k, { txHash: v, explorer: `${EXPLORER}/tx/${v}` }])),
    autopilot: verified,
    sentimentAnswer: completion.answer,
    ownerDecrypted: { perCallCapBaseUnits: String(cap), dailyBudgetBaseUnits: String(budget), spentTodayBaseUnits: String(spent) },
    note: 'The first sentiment payment (step "sentiment") succeeded on-chain while free AI backends briefly failed; "sentiment-completion" is a fresh purchase that delivered the answer. All amounts verified by owner decryption of on-chain receipt handles.',
    verifiedAt: new Date().toISOString(),
  };
  writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log('\nproof.json written — all steps verified.');
} finally {
  server.kill();
}
