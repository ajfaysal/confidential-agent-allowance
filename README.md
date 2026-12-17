# VeilCard — Confidential Agent Allowance

**Give your AI agent a card. Keep the limits secret.**

VeilCard is a budget-capped payment vault for autonomous AI agents on BNB Chain. An owner funds the vault with confidential stablecoins (ERC-7984) and sets an encrypted per-call cap and encrypted daily budget. The agent buys AI API calls autonomously — and the contract itself refuses over-limit payments using fully homomorphic encryption (FHE), without ever seeing the amounts.

The chain sees that payments happened. It never sees how much, what the balance is, or what your limits are.

**Live demo:** https://ajfaysal.github.io/confidential-agent-allowance/
**Network:** BNB Smart Chain testnet (chain 97) · **Token:** Zama cUSDCMock (ERC-7984)

---

## Why this exists

AI agents that pay for API calls need two things that public blockchains make hard to combine:

1. **Autonomy with a hard budget.** An uncapped agent wallet can be drained by a bug, a prompt injection, or a runaway loop. A human-approved wallet cannot work while you sleep.
2. **Confidentiality.** On a public chain, every payment amount, balance and budget is visible to competitors, providers and attackers. An agent whose budget is public can be priced against, probed, and drained to the cap.

VeilCard solves both at once: the budget cap becomes the privacy feature. Caps, spend and balances are ciphertexts; the contract enforces `spend ≤ cap` with FHE comparisons (`FHE.le`) and branchless refusal (`FHE.select` → pay zero), so enforcement never requires revealing the numbers.

A normal wallet is cash in your pocket. VeilCard is a company card with secret limits that your agent carries.

## How it works

```
Owner ── wrap USDC ──▶ ConfidentialAllowance vault (encrypted caps + balance)
Agent ── POST /api/ask ──▶ Paid API server ── 402 + invoice
Agent ── pay(provider, encryptedAmount, invoice) ──▶ Vault
Vault: withinCap = FHE.le(amount, cap)          (on ciphertext)
       withinBudget = FHE.le(spent + amount, dailyBudget)
       payable = FHE.select(withinCap AND withinBudget, amount, 0)
       confidentialTransfer(provider, payable)  (clamped to balance by token)
Agent ── retry with tx hash ──▶ Server decrypts its receipt (ACL), checks ≥ price
Server ──▶ AI answer
```

- **Invoices are single-use.** A refused payment consumes its invoice, so it cannot be retried or replayed.
- **Providers are allowlisted.** The agent can only pay addresses the owner approved.
- **Daily windows reset spend.** The reset reveals timing only, never amounts.
- **Receipts are selectively decryptable.** The provider can decrypt only its own receipt amount; the owner can decrypt caps, spend, balances and all receipts; everyone else can decrypt nothing.

## Confidentiality design

| Data | Visibility |
| --- | --- |
| Payment amounts | Encrypted (ERC-7984) |
| Vault & wallet balances | Encrypted |
| Per-call cap, daily budget, daily spend | Encrypted (FHE `euint64`) |
| Wallet & provider addresses | Public |
| Token contract, timing, invoice ids | Public |

This is **confidentiality, not anonymity** — address-level compliance screening (KYT/AML) keeps working, while the money itself stays private. Access is granted per value with FHE ACLs (`FHE.allow`), so selective disclosure (for example an auditor view-key) can be added without moving funds.

## Repository layout

```
contracts/
  ConfidentialAllowance.sol     The vault: encrypted caps, FHE enforcement, receipts
  interfaces/IERC7984.sol       Minimal confidential-token interface used by the vault
  mocks/MockConfidentialToken.sol  Local-test token with identical semantics
test/ConfidentialAllowance.ts   13 FHEVM mock tests (caps, budget, replay, ACL, day rollover…)
server/
  index.mjs    Paid-API server (x402-style 402 → pay → verify → answer)
  agent.mjs    Agent client with client-side budget mirror + decision log
  demo.mjs     One-command end-to-end Autopilot demo
  ai.mjs       Free AI backends with model rotation and retries
  fhe.mjs      Zama SDK helpers (encrypt / decrypt / clients)
web/           Website source (bundled into docs/ for GitHub Pages)
scripts/       Testnet deployment + website build
docs/          Published website (GitHub Pages)
```

## Run it

Requirements: Node.js ≥ 22.23.4.

```bash
npm install
npm test            # 13 contract tests on the local FHEVM mock
npm run demo        # full Autopilot demo against BSC testnet
npm start           # paid-API server + website at http://localhost:3000
```

`npm run demo` creates testnet demo keys in `.env` if needed, deploys the vault if needed, starts the API server, and runs the agent: **Ask → Summarize → deliberate over-cap attempt (refused on-chain) → Translate → Sentiment**, ending with an assembled brief and BscScan links. The owner wallet needs a small amount of free BSC testnet tBNB for gas (the script prints the address and faucet links if the balance is zero).

Manual deployment:

```bash
node scripts/deploy-testnet.mjs   # writes deployments.json with addresses + tx hashes
npm run build:web                 # rebuilds docs/ with the deployed addresses
```

## Live deployment (BSC testnet)

Deployed and verified end-to-end on BSC testnet (chain 97) on 2026-12-17. Machine-readable records: [`deployments.json`](deployments.json) (addresses + setup transactions) and [`proof.json`](proof.json) (Autopilot run, independently re-verified).

- **ConfidentialAllowance vault:** [`0x14762b345b45089cfdf00b42daf22a8a26074b68`](https://testnet.bscscan.com/address/0x14762b345b45089cfdf00b42daf22a8a26074b68)
- Deploy: [tx](https://testnet.bscscan.com/tx/0x6f05a2e39de65c6876db85bcd4d3e59763dd5b89be66bb9471d380f9f38f6cb2) · Wrap 20 cUSDC into vault: [tx](https://testnet.bscscan.com/tx/0x319742da2163d5ffbb626abda70c437ac6b7c2290ca5d896b47217f1fc164de6) · Encrypted caps set (0.50/call, 5.00/day): [tx](https://testnet.bscscan.com/tx/0x34e34045ce5c0f18091e584d1de66fa7935e99728e3823fe9b08c76f845dfa22)

### Autopilot proof run (all amounts encrypted on-chain; verified by owner decryption of receipt handles)

| Step | Paid | Transaction |
| --- | --- | --- |
| Ask | 0.05 cUSDC | [tx](https://testnet.bscscan.com/tx/0x837116044b1dc019ba2d01623860ec3a7f682998122c326fb3171670329b04a6) |
| Summarize | 0.10 cUSDC | [tx](https://testnet.bscscan.com/tx/0xfdead81d51499afe413b37cb7b9a47990d17eb4063dca074fb6f6d3a6dfdf7ae) |
| Over-cap attempt (2.00 vs 0.50 cap) | **0 — refused on-chain** | [tx](https://testnet.bscscan.com/tx/0x05c587572ee30f01d150051e91c765bc3295f4db0bac16b8ca0368809b17f4be) |
| Translate | 0.05 cUSDC | [tx](https://testnet.bscscan.com/tx/0x03656014320fdc79629c9fd087b504f68205752bacca79a10dfda484885af71d) |
| Sentiment | 0.03 cUSDC | [tx](https://testnet.bscscan.com/tx/0x9967ace06855326cf7832c7f0fad0e37008ababee8ff0b1962e4bcf1194cf804) |

Open any transaction on BscScan: you will see a payment to the vault, but no amount, no balance and no cap anywhere — those exist only as ciphertext. The paid amounts above were recovered by decrypting the on-chain receipt handles with the owner's key.

Zama's published BSC testnet tokens are used throughout:

- cUSDCMock (confidential token): `0xbD875FBC6048461f703691793049Da082CeF9e78`
- USDCMock (underlying, public test mint): `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`
- Wrappers registry: `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`

## Tests

13 tests cover: encrypted cap storage and owner decryption; in-cap payment with spend tracking and provider receipt decryption; on-chain over-cap refusal (zero transferred); daily-budget exhaustion; invoice replay rejection; non-allowlisted provider rejection; non-agent and non-owner rejection; ACL isolation (strangers cannot decrypt spend or caps); day-window spend reset; balance clamping; owner balance view grant; owner withdrawal.

```bash
npm test
# 13 passing
```

## Honest limitations (demo scope)

- **Testnet only.** The website demo wallet and all keys on the demo page hold testnet funds only. Never enter a mainnet key.
- **Single-node demo server.** Invoices and redemption state live in server memory; a production deployment would persist them and run the provider decryption behind proper key custody.
- **Encryption latency.** FHE input encryption generates a zero-knowledge proof in the browser/server; the first call downloads key material and can take seconds. The UI surfaces progress states honestly.
- **Confidentiality ≠ anonymity.** Addresses and timing remain public by design (see the table above).
- **Prior concept work, disclosed:** the budget-capped agent-payment concept was prototyped earlier by the same builder on Stellar (OrbitPay Agent). This repository is a fresh implementation for BNB Chain with FHE-encrypted enforcement; no code is shared.

## Roadmap

- **Now:** live testnet demo (this repository).
- **Q1:** mainnet launch aligned with Zama's BNB Chain mainnet; audited contracts; real wallet signing.
- **Q2:** standard x402 facilitator support; confidential USDC/USDT; streaming micropayments.
- **Q3:** provider marketplace; one-line SDK for agent frameworks; team budgets and approval policies.
- **Q4:** recurring confidential allowances; multi-token budgets; auditor view-keys.

## License

MIT — see [LICENSE](LICENSE).
