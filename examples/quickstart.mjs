// VeilCard quick-start example: the Research Agent buys one API call through
// the live BSC testnet vault and reads back its encrypted spend.
// Run: AGENT_PRIVATE_KEY=0x... node examples/quickstart.mjs
// (Use the demo agent key from your .env after `npm run demo`.)
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256, toHex } from 'viem';
import { VAULT_ABI } from '../server/abi.mjs';
import { VAULT_ADDRESS, SERVICES, fmtUnits, EXPLORER } from '../server/config.mjs';
import { makeSdk, encryptUint64, decryptUint64, waitTx } from '../server/fhe.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.AGENT_PRIVATE_KEY && existsSync(join(root, '.env'))) {
  for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) process.env[m[1]] = m[2];
  }
}
if (!process.env.AGENT_PRIVATE_KEY) {
  console.error('Set AGENT_PRIVATE_KEY (run `npm run demo` once to create demo keys).');
  process.exit(1);
}

const deployments = JSON.parse(readFileSync(join(root, 'deployments.json'), 'utf8'));
const provider = deployments.provider;
const { sdk, account, publicClient, walletClient } = makeSdk(process.env.AGENT_PRIVATE_KEY);
console.log(`Agent: ${account.address}`);
console.log(`Vault: ${VAULT_ADDRESS}`);

// 1. Encrypt the Ask price (0.05 cUSDC) — the chain never sees the value.
const price = SERVICES.ask.price;
const { external, proof } = await encryptUint64(sdk, price, VAULT_ADDRESS, account.address);
console.log(`Encrypted ${fmtUnits(price)} cUSDC payment…`);

// 2. Pay through the vault (caps enforced on ciphertext).
const invoiceId = keccak256(toHex(`inv_quickstart_${Date.now()}`));
const hash = await walletClient.writeContract({
  address: VAULT_ADDRESS,
  abi: VAULT_ABI,
  functionName: 'pay',
  args: [provider, external, proof, invoiceId],
});
await waitTx(publicClient, hash);
console.log(`Payment settled: ${EXPLORER}/tx/${hash}`);

// 3. Decrypt the receipt and today's spend (agent + owner only).
const receiptHandle = await publicClient.readContract({
  address: VAULT_ADDRESS,
  abi: VAULT_ABI,
  functionName: 'getReceipt',
  args: [invoiceId],
});
const paid = await decryptUint64(sdk, receiptHandle, VAULT_ADDRESS);
const spentHandle = await publicClient.readContract({
  address: VAULT_ADDRESS,
  abi: VAULT_ABI,
  functionName: 'getSpentToday',
  args: [account.address],
});
const spent = await decryptUint64(sdk, spentHandle, VAULT_ADDRESS);
console.log(`Receipt: ${fmtUnits(paid)} cUSDC paid. Spent today: ${fmtUnits(spent)} cUSDC.`);
console.log('Open the transaction on BscScan — no amount appears anywhere.');
