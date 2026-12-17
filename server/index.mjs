// VeilCard paid-API server (x402-style) + static demo hosting.
//
// Flow: POST /api/:service without payment -> 402 + invoice.
//       Agent pays on-chain via ConfidentialAllowance.pay().
//       Retry with header X-Payment-Tx: <hash> -> server reads the vault receipt,
//       decrypts it as the provider (ACL), checks amount >= price, serves the answer.
import express from 'express';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256, toHex } from 'viem';
import { SERVICES, VAULT_ADDRESS, CUSDCMOCK, fmtUnits } from './config.mjs';
import { makeSdk, decryptUint64 } from './fhe.mjs';
import { runAi, PROMPTS } from './ai.mjs';
import { VAULT_ABI } from './abi.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);

const providerKey = process.env.PROVIDER_PRIVATE_KEY;
if (!providerKey) {
  console.error('PROVIDER_PRIVATE_KEY missing. Run: npm run demo (creates .env with demo keys) or set it in .env.');
  process.exit(1);
}
if (!VAULT_ADDRESS) {
  console.error('VAULT_ADDRESS missing. Deploy first (scripts/deploy-testnet.mjs) or set VAULT_ADDRESS in .env.');
  process.exit(1);
}

const { sdk, account: provider, publicClient } = makeSdk(providerKey);
console.log(`Provider: ${provider.address}`);
console.log(`Vault:    ${VAULT_ADDRESS}`);

const invoices = new Map(); // invoiceId -> { service, price, input, redeemed }

const app = express();
app.use(express.json({ limit: '64kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.static(join(root, 'docs')));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, provider: provider.address, vault: VAULT_ADDRESS, token: CUSDCMOCK });
});

app.get('/api/services', (req, res) => {
  res.json(
    Object.entries(SERVICES).map(([id, s]) => ({
      id,
      label: s.label,
      blurb: s.blurb,
      price: s.price.toString(),
      priceDisplay: fmtUnits(s.price),
    })),
  );
});

app.post('/api/:service', async (req, res) => {
  const service = SERVICES[req.params.service];
  if (!service) return res.status(404).json({ error: 'Unknown service' });
  const input = String(req.body?.input || '').slice(0, 4000);
  if (!input) return res.status(400).json({ error: 'Missing input' });

  const txHash = req.get('x-payment-tx');
  const invoiceId = req.get('x-invoice-id');

  if (!txHash || !invoiceId) {
    const id = `inv_${randomBytes(8).toString('hex')}`;
    const invoiceBytes32 = keccak256(toHex(id));
    invoices.set(invoiceBytes32, { id, service: req.params.service, price: service.price, input, redeemed: false });
    return res.status(402).json({
      error: 'Payment required',
      invoiceId: id,
      invoiceBytes32,
      price: service.price.toString(),
      priceDisplay: fmtUnits(service.price),
      currency: 'cUSDC (confidential)',
      provider: provider.address,
      vault: VAULT_ADDRESS,
      token: CUSDCMOCK,
      payFunction: 'ConfidentialAllowance.pay(provider, encryptedAmount, proof, invoiceBytes32)',
      accepts: [{ scheme: 'exact', network: 'bsc-testnet', asset: CUSDCMOCK, amount: service.price.toString() }],
    });
  }

  const invoice = invoices.get(invoiceId);
  if (!invoice) return res.status(400).json({ error: 'Unknown invoice' });
  if (invoice.redeemed) return res.status(409).json({ error: 'Invoice already redeemed' });
  if (invoice.service !== req.params.service) return res.status(400).json({ error: 'Invoice service mismatch' });

  try {
    const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') return res.status(402).json({ error: 'Payment transaction failed' });
    if (receipt.to?.toLowerCase() !== VAULT_ADDRESS.toLowerCase()) {
      return res.status(402).json({ error: 'Payment transaction was not sent to the vault' });
    }

    const handle = await publicClient.readContract({
      address: VAULT_ADDRESS,
      abi: VAULT_ABI,
      functionName: 'getReceipt',
      args: [invoiceId],
    });
    const paid = await decryptUint64(sdk, handle, VAULT_ADDRESS);
    if (paid < invoice.price) {
      return res.status(402).json({
        error: 'Payment below price (refused by vault caps or insufficient funds)',
        paid: paid.toString(),
        price: invoice.price.toString(),
      });
    }

    invoice.redeemed = true;
    const prompt = PROMPTS[invoice.service];
    const { text, backend } = await runAi(prompt.system, prompt.user(invoice.input));
    return res.json({
      answer: text,
      backend,
      invoiceId: invoice.id,
      paid: paid.toString(),
      paidDisplay: fmtUnits(paid),
      txHash,
    });
  } catch (e) {
    console.error('Payment verification failed:', e.message);
    return res.status(502).json({ error: 'Payment verification failed; payment proof remains redeemable', detail: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`VeilCard API server on http://localhost:${PORT}`);
});
