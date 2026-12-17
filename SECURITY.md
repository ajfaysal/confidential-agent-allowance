# Security Policy

## Scope

VeilCard is a testnet demonstration of confidential agent payments. The contracts in `contracts/` are unaudited and must not hold mainnet funds.

## Key handling

- All demo keys are **BSC testnet only** and hold no real value.
- The website stores the visitor's testnet key in browser `localStorage` so the demo works without a wallet extension. This is acceptable for testnet demonstration only. **Never enter a mainnet private key on the demo page.**
- The instant demo wallet key embedded in the published demo configuration controls a small, refillable pool of testnet gas. It must never be funded with real assets.
- Server keys (`.env`) are gitignored. If you fork this project, generate your own keys and never commit them.

## Confidentiality model

- Amounts, balances, caps and spend are FHE ciphertexts (`euint64`). Plaintext amounts are never emitted in events or stored on-chain.
- Decryption access is granted per value with FHE ACLs: the owner can decrypt caps, spend, balances (after `grantBalanceView`) and receipts; a provider can decrypt only its own receipt; no other account can decrypt vault values.
- Addresses, timing and invoice ids are public. VeilCard provides confidentiality of amounts, not anonymity of participants.

## Enforcement properties

- Over-cap and over-budget payments transfer zero (branchless `FHE.select` clamp) and consume their invoice id, preventing retry/replay under the same invoice.
- Payments are additionally clamped to the vault balance by the ERC-7984 token transfer.
- Only the configured agent address can request payments; only allowlisted providers can receive them; only the owner can change caps, the agent, or the allowlist, or withdraw funds.

## Known demo limitations

- The paid-API server keeps invoice state in memory and decrypts receipts with a demo provider key. Production use requires persistent invoice storage, hardened key custody, rate limiting, and an independent audit.
- FHE input encryption latency (zero-knowledge proof generation) is user-visible on first use.
- The mock token in `contracts/mocks/` exists for local tests only; the live deployment uses Zama's cUSDCMock.

## Reporting

Please report suspected vulnerabilities privately to the repository owner via GitHub (security advisories) rather than opening a public issue with exploit details.
