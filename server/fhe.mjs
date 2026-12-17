// FHE helpers: SDK client creation, encrypted inputs, user decryption.
import { createPublicClient, createWalletClient, http } from 'viem';
import { bscTestnet as viemBscTestnet } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { createConfig } from '@zama-fhe/sdk/viem';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { node } from '@zama-fhe/sdk/node';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import { RPC_URL } from './config.mjs';

export function makeClients(privateKey) {
  const account = privateKeyToAccount(privateKey);
  const publicClient = createPublicClient({ chain: viemBscTestnet, transport: http(RPC_URL) });
  const walletClient = createWalletClient({ account, chain: viemBscTestnet, transport: http(RPC_URL) });
  return { account, publicClient, walletClient };
}

export function makeSdk(privateKey) {
  const { account, publicClient, walletClient } = makeClients(privateKey);
  const chain = { ...bscTestnet, network: RPC_URL };
  const config = createConfig({
    chains: [chain],
    publicClient,
    walletClient,
    storage: memoryStorage,
    relayers: { [chain.id]: node() },
  });
  const sdk = new ZamaSDK(config);
  return { sdk, account, publicClient, walletClient };
}

/** Encrypts one euint64 value for a contract call. Returns { external, proof }. */
export async function encryptUint64(sdk, value, contractAddress, userAddress) {
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [{ value: BigInt(value), type: 'euint64' }],
    contractAddress,
    userAddress,
  });
  return { external: encryptedValues[0], proof: inputProof };
}

/** Decrypts one encrypted handle as the connected signer. Returns BigInt. */
export async function decryptUint64(sdk, handle, contractAddress) {
  if (!handle || /^0x0+$/.test(handle)) return 0n;
  const values = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
  const clear = values[handle];
  return typeof clear === 'bigint' ? clear : BigInt(clear);
}

export async function waitTx(publicClient, hash) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
  return receipt;
}
