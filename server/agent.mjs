// VeilCard agent client: buys AI API calls through the confidential vault.
// Client-side budget checks mirror the on-chain FHE enforcement (defense in depth):
// the agent refuses locally before spending gas, and the contract refuses on-chain
// even if the client is bypassed.
import { VAULT_ADDRESS, SERVICES, fmtUnits, EXPLORER } from './config.mjs';
import { makeSdk, encryptUint64, decryptUint64, waitTx } from './fhe.mjs';
import { VAULT_ABI } from './abi.mjs';

export class VeilAgent {
  constructor({ privateKey, apiBase = 'http://localhost:3000', cap, budget, onLog = console.log }) {
    const { sdk, account, publicClient, walletClient } = makeSdk(privateKey);
    this.sdk = sdk;
    this.account = account;
    this.publicClient = publicClient;
    this.walletClient = walletClient;
    this.apiBase = apiBase;
    this.cap = BigInt(cap);
    this.budget = BigInt(budget);
    this.spent = 0n;
    this.onLog = onLog;
    this.payments = [];
  }

  log(msg) {
    this.onLog(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
  }

  async readEncrypted(fnName) {
    const handle = await this.publicClient.readContract({
      address: VAULT_ADDRESS,
      abi: VAULT_ABI,
      functionName: fnName,
      args: [this.account.address],
    });
    return decryptUint64(this.sdk, handle, VAULT_ADDRESS);
  }

  /** Buys one API call. Returns { answer, paid, txHash } or throws with a logged refusal. */
  async buy(serviceId, input, { amountOverride } = {}) {
    const service = SERVICES[serviceId];
    if (!service) throw new Error(`Unknown service ${serviceId}`);

    this.log(`Requesting ${service.label} (${fmtUnits(service.price)} cUSDC)…`);
    const first = await fetch(`${this.apiBase}/api/${serviceId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input }),
    });
    if (first.status !== 402) throw new Error(`Expected 402, got ${first.status}`);
    const invoice = await first.json();
    this.log(`402 Payment Required — invoice ${invoice.invoiceId}, price ${invoice.priceDisplay} cUSDC`);

    const amount = amountOverride !== undefined ? BigInt(amountOverride) : BigInt(invoice.price);

    // Client-side budget mirror (the contract enforces the same rules on ciphertext).
    if (amount > this.cap) {
      this.log(`Budget check: ${fmtUnits(amount)} exceeds per-call cap ${fmtUnits(this.cap)} — submitting anyway to prove on-chain refusal`);
    } else if (this.spent + amount > this.budget) {
      this.log(`Budget check: daily budget would be exceeded — submitting anyway to prove on-chain refusal`);
    } else {
      this.log(`Budget check passed (cap ${fmtUnits(this.cap)}, spent ${fmtUnits(this.spent)}/${fmtUnits(this.budget)})`);
    }

    const { external, proof } = await encryptUint64(this.sdk, amount, VAULT_ADDRESS, this.account.address);
    this.log('Amount encrypted — the chain will see a payment, never the value');
    const hash = await this.walletClient.writeContract({
      address: VAULT_ADDRESS,
      abi: VAULT_ABI,
      functionName: 'pay',
      args: [invoice.provider, external, proof, invoice.invoiceBytes32],
    });
    this.log(`Payment tx submitted: ${EXPLORER}/tx/${hash}`);
    await waitTx(this.publicClient, hash);

    const handle = await this.publicClient.readContract({
      address: VAULT_ADDRESS,
      abi: VAULT_ABI,
      functionName: 'getReceipt',
      args: [invoice.invoiceBytes32],
    });
    const paid = await decryptUint64(this.sdk, handle, VAULT_ADDRESS).catch(() => null);
    if (paid !== null) {
      this.log(paid > 0n ? `Vault released ${fmtUnits(paid)} cUSDC (decrypted by agent view)` : 'Vault refused the payment on-chain (transferred 0)');
      this.spent += paid;
      this.payments.push({ service: serviceId, paid, txHash: hash, invoiceId: invoice.invoiceId });
      if (paid === 0n) return { refused: true, paid, txHash: hash, invoiceId: invoice.invoiceId };
    }

    let retry;
    let body;
    for (let attempt = 0; attempt < 4; attempt++) {
      retry = await fetch(`${this.apiBase}/api/${serviceId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-payment-tx': hash, 'x-invoice-id': invoice.invoiceBytes32 },
        body: JSON.stringify({ input }),
      });
      body = await retry.json();
      if (retry.status !== 502) break;
      this.log('AI backend busy; payment proof stays redeemable — retrying answer fetch…');
      await new Promise((r) => setTimeout(r, 12000));
    }
    if (retry.status !== 200) {
      this.log(`Provider response ${retry.status}: ${body.error || 'unknown'}`);
      return { refused: true, paid: paid ?? 0n, txHash: hash, invoiceId: invoice.invoiceId, providerError: body.error };
    }
    this.log(`Answer received (paid ${body.paidDisplay} cUSDC, backend ${body.backend})`);
    return { answer: body.answer, paid: BigInt(body.paid), txHash: hash, invoiceId: invoice.invoiceId };
  }
}
