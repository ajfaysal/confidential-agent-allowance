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
  const [owner, agent, provider, stranger, agentB] = await viem.getWalletClients();

  async function addAgentWithCaps(
    vault: Awaited<ReturnType<typeof setup>>['vault'],
    agentAddr: `0x${string}`,
    capValue: bigint,
    budgetValue: bigint,
  ) {
    const cap = await fhevm.helpers.encryptUint64({
      value: capValue,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    const budget = await fhevm.helpers.encryptUint64({
      value: budgetValue,
      contractAddress: vault.address,
      userAddress: owner.account.address,
    });
    await vault.write.addAgent([agentAddr, cap.externalEuint64, cap.inputProof, budget.externalEuint64, budget.inputProof]);
  }

  async function setup() {
    const token = await viem.deployContract('MockConfidentialToken');
    const vault = await viem.deployContract('ConfidentialAllowance', [token.address]);
    await token.write.mint([vault.address, 20n * UNIT]);
    await vault.write.setProvider([provider.account.address, true]);
    await addAgentWithCaps(vault, agent.account.address, CAP, BUDGET);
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
    assert.equal(await decrypt(await vault.read.getPerCallCap([agent.account.address]), vault.address, owner.account.address), CAP);
    assert.equal(await decrypt(await vault.read.getDailyBudget([agent.account.address]), vault.address, owner.account.address), BUDGET);
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), 0n);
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
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), PRICE);
    // The provider can decrypt its own receipt to verify the amount.
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), PRICE);
  });

  void it('refuses an over-cap payment on-chain (transfers zero)', async function () {
    const { token, vault } = await setup();
    const invoiceId = await payAsAgent(vault, 2n * UNIT, 'inv-over-cap');

    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), 0n);
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), 0n);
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
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), BUDGET);
    const invoiceId = await payAsAgent(vault, PRICE, 'inv-budget-over');
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), 0n);
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), BUDGET);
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
      vault.write.setAgentCaps([agent.account.address, cap.externalEuint64, cap.inputProof, cap.externalEuint64, cap.inputProof], {
        account: stranger.account,
      }),
    );
  });

  void it('keeps spend undecryptable for strangers (ACL)', async function () {
    const { vault } = await setup();
    await payAsAgent(vault, PRICE, 'inv-acl');
    await assert.rejects(decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, stranger.account.address));
    await assert.rejects(decrypt(await vault.read.getPerCallCap([agent.account.address]), vault.address, stranger.account.address));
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
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), PRICE);
  });

  void it('clamps payments to the vault balance', async function () {
    const token = await viem.deployContract('MockConfidentialToken');
    const vault = await viem.deployContract('ConfidentialAllowance', [token.address]);
    await token.write.mint([vault.address, 50_000n]); // only 0.05 available
    await vault.write.setProvider([provider.account.address, true]);
    await addAgentWithCaps(vault, agent.account.address, CAP, BUDGET);

    const invoiceId = await payAsAgent(vault, PRICE, 'inv-low-balance');
    assert.equal(await decrypt(await vault.read.getReceipt([invoiceId]), vault.address, provider.account.address), 0n);
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), 0n);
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

  void it('isolates budgets between agents (multi-agent)', async function () {
    const { vault } = await setup();
    // Agent B: tighter rules — 0.10 per call, 0.25 per day.
    await addAgentWithCaps(vault, agentB.account.address, 100_000n, 250_000n);

    const payAs = async (who: typeof agent, amount: bigint, invoice: string) => {
      const enc = await fhevm.helpers.encryptUint64({
        value: amount,
        contractAddress: vault.address,
        userAddress: who.account.address,
      });
      const invoiceId = keccak256(toHex(invoice));
      await vault.write.pay([provider.account.address, enc.externalEuint64, enc.inputProof, invoiceId], { account: who.account });
      return invoiceId;
    };

    // 0.30 fits agent A's 0.50 cap but exceeds agent B's 0.10 cap.
    const aReceipt = await payAs(agent, 300_000n, 'inv-multi-a');
    assert.equal(await decrypt(await vault.read.getReceipt([aReceipt]), vault.address, provider.account.address), 300_000n);
    const bReceipt = await payAs(agentB, 300_000n, 'inv-multi-b');
    assert.equal(await decrypt(await vault.read.getReceipt([bReceipt]), vault.address, provider.account.address), 0n);

    // Spend is tracked separately per agent.
    await payAs(agentB, 100_000n, 'inv-multi-b2');
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, owner.account.address), 300_000n);
    assert.equal(await decrypt(await vault.read.getSpentToday([agentB.account.address]), vault.address, owner.account.address), 100_000n);

    // Agent B exhausts its own 0.25 budget without affecting agent A.
    await payAs(agentB, 100_000n, 'inv-multi-b3');
    const bOver = await payAs(agentB, 100_000n, 'inv-multi-b4');
    assert.equal(await decrypt(await vault.read.getReceipt([bOver]), vault.address, provider.account.address), 0n);
    const aStill = await payAs(agent, 100_000n, 'inv-multi-a2');
    assert.equal(await decrypt(await vault.read.getReceipt([aStill]), vault.address, provider.account.address), 100_000n);
  });

  void it('keeps each agent spend undecryptable for other agents (ACL isolation)', async function () {
    const { vault } = await setup();
    await addAgentWithCaps(vault, agentB.account.address, 100_000n, 250_000n);
    await payAsAgent(vault, PRICE, 'inv-acl-multi');
    // Agent B cannot decrypt agent A's spend or caps; agent A can decrypt its own.
    await assert.rejects(decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, agentB.account.address));
    await assert.rejects(decrypt(await vault.read.getPerCallCap([agent.account.address]), vault.address, agentB.account.address));
    assert.equal(await decrypt(await vault.read.getSpentToday([agent.account.address]), vault.address, agent.account.address), PRICE);
  });

  void it('rejects payments from a removed agent', async function () {
    const { vault } = await setup();
    await vault.write.removeAgent([agent.account.address]);
    await assert.rejects(payAsAgent(vault, PRICE, 'inv-removed'));
  });
});
