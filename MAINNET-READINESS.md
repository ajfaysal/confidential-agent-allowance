# VeilCard — Mainnet Readiness

How VeilCard moves from the BSC testnet demo to a production deployment on BNB Chain mainnet (aligned with Zama's BNB Chain mainnet launch), what it costs, and how it is secured.

## Measured gas (BSC testnet, chain 97 — same EVM cost schedule as mainnet)

All figures are from real transactions in [`proof.json`](../proof.json) and [`deployments.json`](../deployments.json), not estimates.

| Operation | Gas used | Cost @ 0.1 gwei (testnet) | Cost @ 1 gwei | Cost @ 3 gwei |
| --- | ---: | ---: | ---: | ---: |
| Deploy vault | 2,464,201 | 0.000246 BNB | 0.00246 BNB | 0.00739 BNB |
| Wrap 20 cUSDC into vault | 376,961 | 0.000038 BNB | 0.00038 BNB | 0.00113 BNB |
| Register agent (encrypted caps) | ~795,000 | 0.000080 BNB | 0.00080 BNB | 0.00239 BNB |
| Confidential payment (`pay`) | ~868,000 | 0.000087 BNB | 0.00087 BNB | 0.00260 BNB |

At BNB ≈ $600 and a typical 1–3 gwei mainnet gas price, one confidential payment costs roughly **$0.50–$1.60** in gas — dominated by the FHE operations and the ERC-7984 confidential transfer, not by VeilCard's own logic. That is the honest cost of on-chain encrypted enforcement today; it suits payments where the confidentiality is worth more than the fee (agent budgets, payroll, B2B API billing), and it falls as FHE coprocessor throughput improves. Batching multiple API calls per payment (prepaid credits) amortises the fee for micro-priced calls.

Cost levers already in the design:

- **Refusals are cheap to reason about:** an over-cap payment costs the same gas as a successful one (the clamp happens on ciphertext), so there is no gas-based oracle leaking whether a payment was refused.
- **No per-call owner transactions:** caps are set once; the agent transacts autonomously.
- **Day-window reset is lazy:** spend resets inside the next `pay` call — no keeper, no cron transaction.

## Upgrade path

The testnet vault is immutable by design (simpler to audit, nothing to rug). Production hardening, in order:

1. **Audit + formal review** of `ConfidentialAllowance` (small surface: one vault contract, one token interface) and the ACL grant matrix.
2. **Proxy deployment (UUPS)** behind a timelocked multisig, so FHE library upgrades and new token wrappers can be adopted without migrating balances; storage layout is append-only (`AgentRules` struct + mappings).
3. **Token generality:** the vault already speaks ERC-7984 through a minimal interface; production adds Zama's mainnet confidential USDT/USDC wrappers and per-token vaults (one vault per asset keeps accounting clean).
4. **Provider registry:** replace the owner-managed allowlist with a signed provider registry (provider publishes its invoice-signing key; owners subscribe to registries), keeping the on-chain check identical.
5. **Receipt persistence:** providers run the verifier server-side with the receipt handle stored per invoice; add an indexer for payment events so providers survive restarts without replay risk (invoice consumption is already on-chain).
6. **Key custody:** agent keys move to HSM/KMS-backed signers; the owner key becomes a multisig. The contract needs no change for either.
7. **Monitoring:** alerting on `Payment` events with encrypted-amount handles (amounts stay secret; anomaly detection runs on timing/counts, and owners decrypt their own spend for reconciliation).

## Threat model

**Assets:** vault funds (confidential tokens), agent budgets (availability), confidentiality of caps/spend/balances.

**Adversaries:** a compromised or prompt-injected agent; a malicious provider; a chain observer (competitor, MEV searcher); a compromised owner key (out of scope for contract defence — mitigated by multisig in production).

| Threat | Defence |
| --- | --- |
| Agent tries to overspend (bug, injection, runaway loop) | Caps enforced **on-chain on ciphertext** (`FHE.le` + `FHE.select` → pay 0). Client-side checks are only a mirror; bypassing the client changes nothing. |
| Agent pays a non-approved recipient | Provider allowlist checked in plaintext before any FHE work; non-allowlisted payment reverts. |
| Replay of a payment proof | Invoice ids are single-use on-chain; a refused payment also consumes its invoice, so proofs cannot be recycled. |
| Provider claims payment was short | Provider decrypts its own receipt handle (ACL) and verifies amount ≥ price before serving; receipts are immutable on-chain. |
| Observer infers budget from behaviour | Amounts, caps, spend and balances are ciphertexts. Refusals and successes are indistinguishable in gas and event shape. Timing and counterparties remain public (confidentiality, not anonymity) — stated plainly in the README. |
| One agent drains another agent's budget | Budgets are per-agent encrypted state; `pay` only ever reads the caller's rules. Verified by multi-agent isolation tests and a live ACL check (Scout cannot decrypt Research spend). |
| Stranger decrypts spend/caps | FHE ACL grants are per-value: owner + the owning agent for caps/spend; provider + owner for receipts. ACL isolation is covered by tests. |
| Owner key compromise | Contract cannot defend this; production uses a multisig + timelock for owner actions and HSM/KMS for agent keys. |
| FHE coprocessor/relayer downtime | Payments pause (no plaintext fallback exists to exploit); funds remain in the vault and owner withdrawal stays available once the relayer recovers. UI surfaces decryption latency honestly. |
| Token wrapper bug | Vault holds one ERC-7984 token through a minimal interface; production uses Zama's audited wrappers and per-asset vaults to contain blast radius. |

**What VeilCard does not claim:** anonymity of addresses or timing; protection against a compromised owner key; mainnet readiness of the underlying FHE stack beyond Zama's own launch state. Everything else above is enforced by the contract and covered by the test suite (`npm test`, 16 tests).
