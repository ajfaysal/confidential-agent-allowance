# VeilCard — Confidential Agent Allowance

**Give your AI agent a card. Keep the limits secret.**

VeilCard is a budget-capped payment vault for autonomous AI agents on BNB Chain. An owner funds the vault with confidential stablecoins (ERC-7984) and registers one or more agents, each with its own encrypted per-call cap and encrypted daily budget. Agents buy AI API calls autonomously — and the contract itself refuses over-limit payments using fully homomorphic encryption (FHE), without ever seeing the amounts. Budgets are isolated per agent: one agent's spend never touches another's limits, and no agent can decrypt another's numbers.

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
Owner ── wrap USDC ──▶ ConfidentialAllowance vault (per-agent encrypted caps + balance)
Owner ── addAgent(agent, encryptedCap, encryptedBudget) ──▶ vault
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
- **Multi-agent isolation.** Each agent has separate encrypted caps, budget and spend state. An agent can decrypt only its own numbers; the owner sees all. The live demo ships two presets — Research Agent (0.50/call, 5.00/day) and Scout Agent (0.10/call, 1.00/day) — switchable in the browser.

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
test/ConfidentialAllowance.ts   16 FHEVM mock tests (caps, budget, replay, ACL, day rollover, multi-agent isolation…)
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

`npm run demo` creates testnet demo keys in `.env` if needed, deploys the vault if needed, starts the API server, and runs both agents: Research (**Ask → Summarize → deliberate over-cap attempt (refused on-chain) → Translate → Sentiment**) and Scout (tighter limits, its own refusal), ending with an assembled brief and BscScan links. Developers: see [QUICKSTART.md](QUICKSTART.md) for a five-minute integration and [MAINNET-READINESS.md](MAINNET-READINESS.md) for measured gas costs, the upgrade path and the threat model. The owner wallet needs a small amount of free BSC testnet tBNB for gas (the script prints the address and faucet links if the balance is zero).

Manual deployment:

```bash
node scripts/deploy-testnet.mjs   # writes deployments.json with addresses + tx hashes
npm run build:web                 # rebuilds docs/ with the deployed addresses
```

## Live deployment (BSC testnet)

Deployed and verified end-to-end on BSC testnet (chain 97) on 2026-12-17. Machine-readable records: [`deployments.json`](deployments.json) (addresses + setup transactions) and [`proof.json`](proof.json) (Autopilot run, independently re-verified).

- **ConfidentialAllowance vault (multi-agent):** [`0x56348a8bf4f82c1290cc6f041b6beb6182f2cafb`](https://testnet.bscscan.com/address/0x56348a8bf4f82c1290cc6f041b6beb6182f2cafb)
- Deploy: [tx](https://testnet.bscscan.com/tx/0xaf2e0ad8f4ef0798065954a09e9dc9abb70268277359d088d580a83111c51f2c) · Wrap 20 cUSDC: [tx](https://testnet.bscscan.com/tx/0xa7b13cb3ef4b9e05d485c87745ebc82a1e07dbb5e2b80fd8165b2fac40173dd0) · Research Agent registered (0.50/5.00): [tx](https://testnet.bscscan.com/tx/0xdacc3edd1761bc34182e68d941d4f5d1a46ffb2877d11175effebe40df421cbe) · Scout Agent registered (0.10/1.00): [tx](https://testnet.bscscan.com/tx/0x9753a1bbc63206223908d1673494e0182398fb67ff55d2c5a4e909341aa81ef5)

### Multi-agent Autopilot proof (all amounts encrypted on-chain; verified by owner decryption of receipt handles)

| Agent | Step | Paid | Transaction |
| --- | --- | --- | --- |
| Research | Ask | 0.05 cUSDC | [tx](https://testnet.bscscan.com/tx/0x126ac9b1352ee6039ea1692118eb5bb1d69b6486953933411e1a121e18c9f647) |
| Research | Summarize | 0.10 cUSDC | [tx](https://testnet.bscscan.com/tx/0x1434b458df54e5195fbdb3fb61d6b0016c077aacf5c03793f1b3da8da64d12c7) |
| Research | Over-cap attempt (2.00 vs 0.50 cap) | **0 — refused on-chain** | [tx](https://testnet.bscscan.com/tx/0xa3ef4e61b6713055fc2ba3985292002e8bd8f004a8cc1ce41f43aa77249804b9) |
| Research | Translate | 0.05 cUSDC | [tx](https://testnet.bscscan.com/tx/0x69ab74a8d6b78c7ba22a880727bb4d876c582b7c8d4b2437998e7c3d9bc70d0a) |
| Research | Sentiment | 0.03 cUSDC | [tx](https://testnet.bscscan.com/tx/0xc5cf66f1c7bc3c2f3b790a73b7570d90426f0d8315ec039d622d03a94518055c) |
| Scout | Ask | 0.05 cUSDC | [tx](https://testnet.bscscan.com/tx/0xfb843dde07b09e66c0dfde45a52bb2ec8e61ee230198d947c2cbb06fe9b4048a) |
| Scout | Summarize | 0.10 cUSDC | [tx](https://testnet.bscscan.com/tx/0x46dec69945ed28d110df47ef786ee67eaf07cb0caaf6115fde8c21470048b1f7) |
| Scout | Over-cap attempt (0.50 vs 0.10 cap) | **0 — refused on-chain** | [tx](https://testnet.bscscan.com/tx/0x2fe4ac5dd46b4f6c474a0bbd09e41ce38f8ca011fc05046b2ec443502234bbcd) |
| Scout | Sentiment | 0.03 cUSDC | [tx](https://testnet.bscscan.com/tx/0x5d870b3d933ce729aa51285eb1e908d6ee3c53a35e2646de2a589520ca4c358f) |

Per-agent spend isolation was verified live: after both runs the owner decrypted Research spend and Scout spend separately, and Scout's attempt to decrypt Research's spend was denied by the on-chain ACL (recorded in [`proof.json`](proof.json)).

Open any transaction on BscScan: you will see a payment to the vault, but no amount, no balance and no cap anywhere — those exist only as ciphertext. The paid amounts above were recovered by decrypting the on-chain receipt handles with the owner's key.

Zama's published BSC testnet tokens are used throughout:

- cUSDCMock (confidential token): `0xbD875FBC6048461f703691793049Da082CeF9e78`
- USDCMock (underlying, public test mint): `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`
- Wrappers registry: `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`

## Tests

16 tests cover: encrypted cap storage and owner decryption; in-cap payment with spend tracking and provider receipt decryption; on-chain over-cap refusal (zero transferred); daily-budget exhaustion; invoice replay rejection; non-allowlisted provider rejection; non-agent and non-owner rejection; ACL isolation (strangers cannot decrypt spend or caps); day-window spend reset; balance clamping; owner balance view grant; owner withdrawal.

```bash
npm test
# 16 passing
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
