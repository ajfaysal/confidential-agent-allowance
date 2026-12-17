import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { keccak256, toHex } from 'viem';

// Amounts are token base units (6 decimals): 1.00 = 1_000_000.
const UNIT = 1_000_000n;
const CAP = 500_000n; // 0.50 per call
const BUDGET = 5n * UNIT; // 5.00 per day
const PRICE = 100_000n; // 0.10 per API call

void describe('ConfidentialAllowance', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [owner, agent, provider, stranger] = await viem.getWalletClients();

  async function setup() {
    const token = await viem.deployContract('MockConfidentialToken');
    const vault = await viem.deployContract('ConfidentialAllowance', [token.address, agent.account.address]);
    await token.write.mint([vault.address, 20n * UNIT]);
    await vault.write.setProvider([provider.account.address, true]);
    const cap = await fhevm.helpers.encryptUint64({
      value: CAP,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    const budget = await fhevm.helpers.encryptUint64({
      value: BUDGET,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    await vault.write.setCaps([cap.externalEuint64, cap.inputProof, budget.externalEuint64, budget.inputProof]);
    return { token, vault };
  }

  async function decrypt(handle: `0x${string}`, contractAddress: `0x${string}`, userAddress: `0x${string}`) {
    return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress, userAddress });
  }

  async function payAsAgent(
    vault: Awaited<ReturnType<typeof setup>>['vault'],
    amount: bigint,
    invoice: string,
    to: `0x${string}` = provider.account.address,
  ) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount,
      contractAddress: vault.address,
      userAddress: agent.account.address,
    });
    const invoiceId = keccak256(toHex(invoice));
    await vault.write.pay([to, enc.externalEuint64, enc.inputProof, invoiceId], { account: agent.account });
    return invoiceId;
  }

  void it('stores encrypted caps the owner can decrypt', async function () {
    const { vault } = await setup();
    assert.equal(await decrypt(await vault.read.getPerCallCap(), vault.address, owner.account.address), CAP);
    assert.equal(await decrypt(await vault.read.getDailyBudget(), vault.address, owner.account.address), BUDGET);
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), 0n);
  });

  void it('pays an allowlisted provider within caps and tracks encrypted spend', async function () {
    const { token, vault } = await setup();
    const invoiceId = await payAsAgent(vault, PRICE, 'inv-1');

    const providerBalance = await decrypt(
      await token.read.confidentialBalanceOf([provider.account.address]),
      token.address,
      provider.account.address,
    );
    assert.equal(providerBalance, PRICE);
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), PRICE);
    // The provider can decrypt its own receipt to verify the amount.
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), PRICE);
  });

  void it('refuses an over-cap payment on-chain (transfers zero)', async function () {
    const { token, vault } = await setup();
    const invoiceId = await payAsAgent(vault, 2n * UNIT, 'inv-over-cap');

    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), 0n);
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), 0n);
    assert.equal(
      await decrypt(await token.read.confidentialBalanceOf([provider.account.address]), token.address, provider.account.address),
      0n,
    );
  });

  void it('refuses payments beyond the daily budget', async function () {
    const { vault } = await setup();
    // 10 calls at the cap consume the full 5.00 budget.
    for (let i = 0; i < 10; i++) {
      await payAsAgent(vault, CAP, `inv-budget-${i}`);
    }
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), BUDGET);
    const invoiceId = await payAsAgent(vault, PRICE, 'inv-budget-over');
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), 0n);
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), BUDGET);
  });

  void it('rejects replayed invoice ids', async function () {
    const { vault } = await setup();
    await payAsAgent(vault, PRICE, 'inv-replay');
    await assert.rejects(payAsAgent(vault, PRICE, 'inv-replay'));
  });

  void it('rejects payments to non-allowlisted providers', async function () {
    const { vault } = await setup();
    await assert.rejects(payAsAgent(vault, PRICE, 'inv-stranger', stranger.account.address));
  });

  void it('rejects payments from non-agent callers', async function () {
    const { vault } = await setup();
    const enc = await fhevm.helpers.encryptUint64({
      value: PRICE,
      contractAddress: vault.address,
      userAddress: stranger.account.address,
    });
    await assert.rejects(
      vault.write.pay([provider.account.address, enc.externalEuint64, enc.inputProof, keccak256(toHex('inv-x'))], {
        account: stranger.account,
      }),
    );
  });

  void it('rejects cap changes from non-owners', async function () {
    const { vault } = await setup();
    const cap = await fhevm.helpers.encryptUint64({
      value: 1n,
      contractAddress: vault.address,
      userAddress: stranger.account.address,
    });
    await assert.rejects(
      vault.write.setCaps([cap.externalEuint64, cap.inputProof, cap.externalEuint64, cap.inputProof], {
        account: stranger.account,
      }),
    );
  });

  void it('keeps spend undecryptable for strangers (ACL)', async function () {
    const { vault } = await setup();
    await payAsAgent(vault, PRICE, 'inv-acl');
    await assert.rejects(decrypt(await vault.read.getSpentToday(), vault.address, stranger.account.address));
    await assert.rejects(decrypt(await vault.read.getPerCallCap(), vault.address, stranger.account.address));
  });

  void it('resets encrypted spend on a new day window', async function () {
    const { vault } = await setup();
    for (let i = 0; i < 10; i++) {
      await payAsAgent(vault, CAP, `inv-day-${i}`);
    }
    const testClient = await viem.getTestClient();
    await testClient.increaseTime({ seconds: 86_400 });
    await testClient.mine({ blocks: 1 });
    const invoiceId = await payAsAgent(vault, PRICE, 'inv-next-day');
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), PRICE);
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), PRICE);
  });

  void it('clamps payments to the vault balance', async function () {
    const token = await viem.deployContract('MockConfidentialToken');
    const vault = await viem.deployContract('ConfidentialAllowance', [token.address, agent.account.address]);
    await token.write.mint([vault.address, 50_000n]); // only 0.05 available
    await vault.write.setProvider([provider.account.address, true]);
    const cap = await fhevm.helpers.encryptUint64({
      value: CAP,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    const budget = await fhevm.helpers.encryptUint64({
      value: BUDGET,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    await vault.write.setCaps([cap.externalEuint64, cap.inputProof, budget.externalEuint64, budget.inputProof]);

    const invoiceId = await payAsAgent(vault, PRICE, 'inv-low-balance');
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), 0n);
    assert.equal(await decrypt(await vault.read.getSpentToday(), vault.address, owner.account.address), 0n);
  });

  void it('lets the owner view the vault balance after a view grant', async function () {
    const { vault } = await setup();
    await vault.write.grantBalanceView();
    assert.equal(
      await decrypt(await vault.read.getVaultBalance(), vault.address, owner.account.address),
      20n * UNIT,
    );
    await payAsAgent(vault, PRICE, 'inv-view');
    await vault.write.grantBalanceView();
    assert.equal(
      await decrypt(await vault.read.getVaultBalance(), vault.address, owner.account.address),
      20n * UNIT - PRICE,
    );
  });

  void it('lets the owner withdraw vault funds', async function () {
    const { token, vault } = await setup();
    const enc = await fhevm.helpers.encryptUint64({
      value: 3n * UNIT,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    await vault.write.withdraw([enc.externalEuint64, enc.inputProof]);
    assert.equal(
      await decrypt(await token.read.confidentialBalanceOf([owner.account.address]), token.address, owner.account.address),
      3n * UNIT,
    );
  });
});
