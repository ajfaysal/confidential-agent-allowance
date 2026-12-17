// Deploys ConfidentialAllowance to BSC testnet and wires the demo setup:
// mint USDCMock -> approve -> wrap into the vault -> set encrypted caps -> allowlist provider.
// Keys come from .env (OWNER_PRIVATE_KEY, AGENT_PRIVATE_KEY, PROVIDER_PRIVATE_KEY).
// Writes deployments.json with addresses and transaction hashes.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAbi } from 'viem';
import { CUSDCMOCK, USDCMOCK, DEFAULT_CAP, DEFAULT_BUDGET, DEFAULT_FUND, fmtUnits, EXPLORER } from '../server/config.mjs';
import { makeSdk, encryptUint64, waitTx } from '../server/fhe.mjs';
import { VAULT_ABI, VAULT_BYTECODE } from '../server/abi.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const ownerKey = process.env.OWNER_PRIVATE_KEY;
const agentKey = process.env.AGENT_PRIVATE_KEY;
const providerKey = process.env.PROVIDER_PRIVATE_KEY;
if (!ownerKey || !agentKey || !providerKey) {
  console.error('Set OWNER_PRIVATE_KEY, AGENT_PRIVATE_KEY, PROVIDER_PRIVATE_KEY in .env (npm run demo creates them).');
  process.exit(1);
}

const { sdk, account: owner, publicClient, walletClient } = makeSdk(ownerKey);
const { account: agent } = makeSdk(agentKey);
const { account: provider } = makeSdk(providerKey);

console.log(`Owner:    ${owner.address}`);
console.log(`Agent:    ${agent.address}`);
console.log(`Provider: ${provider.address}`);

const balance = await publicClient.getBalance({ address: owner.address });
console.log(`Owner tBNB balance: ${Number(balance) / 1e18}`);
if (balance === 0n) {
  console.error('Owner has no tBNB. Claim from a BSC testnet faucet first, then re-run.');
  process.exit(1);
}

const txs = {};

// 1. Deploy vault.
const deployHash = await walletClient.deployContract({
  abi: VAULT_ABI,
  bytecode: VAULT_BYTECODE,
  args: [CUSDCMOCK, agent.address],
});
const deployReceipt = await waitTx(publicClient, deployHash);
const vault = deployReceipt.contractAddress;
txs.deploy = deployHash;
console.log(`Vault deployed: ${vault} (${EXPLORER}/tx/${deployHash})`);

// 2. Mint USDCMock, approve wrapper, wrap directly into the vault.
const erc20Abi = parseAbi(['function mint(address to, uint256 amount)', 'function approve(address spender, uint256 amount) returns (bool)']);
const wrapperAbi = parseAbi(['function wrap(address to, uint256 amount) returns (bytes32)']);

let hash = await walletClient.writeContract({ address: USDCMOCK, abi: erc20Abi, functionName: 'mint', args: [owner.address, DEFAULT_FUND] });
await waitTx(publicClient, hash);
txs.mint = hash;
console.log(`Minted ${fmtUnits(DEFAULT_FUND)} USDCMock (${EXPLORER}/tx/${hash})`);

hash = await walletClient.writeContract({ address: USDCMOCK, abi: erc20Abi, functionName: 'approve', args: [CUSDCMOCK, DEFAULT_FUND] });
await waitTx(publicClient, hash);
txs.approve = hash;

hash = await walletClient.writeContract({ address: CUSDCMOCK, abi: wrapperAbi, functionName: 'wrap', args: [vault, DEFAULT_FUND] });
await waitTx(publicClient, hash);
txs.wrap = hash;
console.log(`Wrapped ${fmtUnits(DEFAULT_FUND)} cUSDC into the vault (${EXPLORER}/tx/${hash})`);

// 3. Encrypted caps.
const cap = await encryptUint64(sdk, DEFAULT_CAP, vault, owner.address);
const budget = await encryptUint64(sdk, DEFAULT_BUDGET, vault, owner.address);
hash = await walletClient.writeContract({
  address: vault,
  abi: VAULT_ABI,
  functionName: 'setCaps',
  args: [cap.external, cap.proof, budget.external, budget.proof],
});
await waitTx(publicClient, hash);
txs.setCaps = hash;
console.log(`Encrypted caps set: per-call ${fmtUnits(DEFAULT_CAP)}, daily ${fmtUnits(DEFAULT_BUDGET)} (${EXPLORER}/tx/${hash})`);

// 4. Allowlist provider.
hash = await walletClient.writeContract({ address: vault, abi: VAULT_ABI, functionName: 'setProvider', args: [provider.address, true] });
await waitTx(publicClient, hash);
txs.setProvider = hash;
console.log(`Provider allowlisted (${EXPLORER}/tx/${hash})`);

const deployments = {
  network: 'bsc-testnet',
  chainId: 97,
  vault,
  token: CUSDCMOCK,
  underlying: USDCMOCK,
  owner: owner.address,
  agent: agent.address,
  provider: provider.address,
  txs,
  deployedAt: new Date().toISOString(),
};
writeFileSync(join(root, 'deployments.json'), JSON.stringify(deployments, null, 2));
console.log('\ndeployments.json written.');
console.log(JSON.stringify(deployments, null, 2));
