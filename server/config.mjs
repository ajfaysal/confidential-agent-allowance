// Shared configuration for the VeilCard demo stack (BSC testnet, chain 97).
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (KEY=VALUE lines) so the demo runs without extra deps.
const envPath = join(root, '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

export const CHAIN_ID = 97;
export const RPC_URL = process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-dataseed.bnbchain.org';
export const EXPLORER = 'https://testnet.bscscan.com';

// Zama-published BSC testnet token addresses.
export const USDCMOCK = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
export const CUSDCMOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';

// Deployed vault address: set in .env after deployment, or read from deployments.json.
let deployedVault = process.env.VAULT_ADDRESS || '';
const deploymentsPath = join(root, 'deployments.json');
if (!deployedVault && existsSync(deploymentsPath)) {
  try {
    deployedVault = JSON.parse(readFileSync(deploymentsPath, 'utf8')).vault || '';
  } catch {
    deployedVault = '';
  }
}
export const VAULT_ADDRESS = deployedVault;

// Prices in cUSDC base units (6 decimals): 1.00 = 1_000_000.
export const UNIT = 1_000_000n;
export const SERVICES = {
  summarize: { price: 100_000n, label: 'Summarize', blurb: 'Condense any text into a crisp brief' },
  ask: { price: 50_000n, label: 'Ask', blurb: 'Answer a question with a researched reply' },
  translate: { price: 50_000n, label: 'Translate', blurb: 'Translate text between languages' },
  sentiment: { price: 30_000n, label: 'Sentiment', blurb: 'Score the tone of a piece of text' },
};

export const DEFAULT_CAP = 500_000n; // 0.50 per call
export const DEFAULT_BUDGET = 5_000_000n; // 5.00 per day
export const DEFAULT_FUND = 20_000_000n; // 20.00 vault funding

// Multi-agent presets: separate encrypted caps/budgets per agent.
export const AGENTS = [
  { id: 'research', name: 'Research Agent', cap: 500_000n, budget: 5_000_000n, blurb: 'Deep research runs — higher per-call cap' },
  { id: 'scout', name: 'Scout Agent', cap: 100_000n, budget: 1_000_000n, blurb: 'Cheap scanning tasks — tight limits' },
];

export function fmtUnits(v) {
  const n = typeof v === 'bigint' ? v : BigInt(v);
  const whole = n / UNIT;
  const frac = (n % UNIT).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}
