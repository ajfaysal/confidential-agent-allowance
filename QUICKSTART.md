# VeilCard — Developer Quick-Start

Give your AI agent a confidential, budget-capped payment card on BNB Chain in about five minutes. Everything below runs against BSC testnet with free test funds.

## 1. Install

```bash
git clone https://github.com/ajfaysal/confidential-agent-allowance
cd confidential-agent-allowance
npm install
```

## 2. Run the full demo (no code)

```bash
npm run demo
```

This creates testnet demo keys, deploys the vault if needed, starts the paid-API server, and runs two agents (Research + Scout) through paid API calls, an on-chain over-cap refusal, and an assembled brief. The owner wallet needs a little free BSC testnet tBNB — the script prints the address and faucet links if the balance is zero.

## 3. Integrate in your own agent (copy-paste)

```js
// pay-with-veilcard.mjs — pay a provider through the confidential vault.
import { createPublicClient, createWalletClient, http, keccak256, toHex } from 'viem';
import { bscTestnet } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { createConfig } from '@zama-fhe/sdk/viem';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { node } from '@zama-fhe/sdk/node';
import { bscTestnet as zamaBscTestnet } from '@zama-fhe/sdk/chains';

const RPC = 'https://bsc-testnet-dataseed.bnbchain.org';
const VAULT = '0x56348a8bf4f82c1290cc6f041b6beb6182f2cafb'; // live demo vault
const VAULT_ABI = [/* pay + getters — full ABI in server/abi.mjs */];

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);
const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC) });
const walletClient = createWalletClient({ account, chain: bscTestnet, transport: http(RPC) });
const sdk = new ZamaSDK(createConfig({
  chains: [{ ...zamaBscTestnet, network: RPC }],
  publicClient, walletClient, storage: memoryStorage,
  relayers: { 97: node() },
}));

// 1. Encrypt the amount — the chain never sees the value.
const { encryptedValues, inputProof } = await sdk.encrypt({
  values: [{ value: 50_000n, type: 'euint64' }], // 0.05 cUSDC (6 decimals)
  contractAddress: VAULT,
  userAddress: account.address,
});

// 2. Pay. The vault checks your encrypted cap + daily budget on ciphertext
//    and transfers 0 if you are over either limit.
const invoiceId = keccak256(toHex(`inv_${Date.now()}`));
const hash = await walletClient.writeContract({
  address: VAULT, abi: VAULT_ABI, functionName: 'pay',
  args: [PROVIDER_ADDRESS, encryptedValues[0], inputProof, invoiceId],
});
await publicClient.waitForTransactionReceipt({ hash });

// 3. Read your encrypted spend back (only you and the owner can decrypt it).
const spentHandle = await publicClient.readContract({
  address: VAULT, abi: VAULT_ABI, functionName: 'getSpentToday', args: [account.address],
});
const spent = await sdk.decryption.decryptValues([{ encryptedValue: spentHandle, contractAddress: VAULT }]);
console.log('Spent today (decrypted by you):', spent[spentHandle]);
```

A runnable version of this snippet ships in [`examples/quickstart.mjs`](examples/quickstart.mjs).

## 4. Register your own agent (owner side)

```solidity
// Owner: register an agent with secret limits (amounts arrive encrypted).
vault.addAgent(agentAddress, encryptedCap, capProof, encryptedBudget, budgetProof);
vault.setProvider(providerAddress, true); // allowlist a payee
```

Caps and budgets are `euint64` ciphertexts produced by the Zama SDK (`sdk.encrypt`), exactly as in step 3. From then on the agent pays autonomously; the contract refuses over-limit payments by transferring zero.

## 5. Verify a payment (provider side)

```js
// Provider: decrypt only your own receipt to confirm the amount covers the price.
const handle = await publicClient.readContract({
  address: VAULT, abi: VAULT_ABI, functionName: 'getReceipt', args: [invoiceId],
});
const paid = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: VAULT }]);
if (paid[handle] >= price) serveTheAnswer();
```

## Notes

- Testnet only in this demo: never enter a mainnet key. Faucets: https://testnet.bnbchain.org/faucet-smart or the Telegram bot @bnbchain_official_bot.
- Amounts are token base units (6 decimals): 1.00 cUSDC = `1_000_000n`.
- Full architecture, confidentiality design and proof transactions: see the [README](README.md). Production path: [MAINNET-READINESS.md](MAINNET-READINESS.md).
