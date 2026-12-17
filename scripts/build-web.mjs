// Builds the static website into docs/ (GitHub Pages).
// - bundles web/app.mjs with esbuild -> docs/app.js
// - copies index.html, styles.css, assets
// - writes docs/config.js from deployments.json + local demo-wallet key (testnet only)
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const docs = join(root, 'docs');
mkdirSync(join(docs, 'assets'), { recursive: true });

// Regenerate web/contract.mjs from artifacts so the bundle always matches the contracts.
const artifact = JSON.parse(readFileSync(join(root, 'artifacts/contracts/ConfidentialAllowance.sol/ConfidentialAllowance.json'), 'utf8'));
writeFileSync(
  join(root, 'web/contract.mjs'),
  `// Generated from compiled artifacts by scripts/build-web.mjs — do not edit by hand.\nexport const VAULT_ABI = ${JSON.stringify(artifact.abi)};\nexport const VAULT_BYTECODE = ${JSON.stringify(artifact.bytecode)};\n`,
);

await build({
  entryPoints: [join(root, 'web/app.mjs')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  outfile: join(docs, 'app.js'),
  logLevel: 'info',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"', global: 'window' },
  alias: {
    'node:url': join(root, 'web/stubs/node-url.js'),
    'node:crypto': join(root, 'web/stubs/empty.js'),
    'node:fs': join(root, 'web/stubs/empty.js'),
    'node:path': join(root, 'web/stubs/empty.js'),
    'node:os': join(root, 'web/stubs/empty.js'),
    'node:util': join(root, 'web/stubs/empty.js'),
    'node:events': join(root, 'web/stubs/empty.js'),
    'node:stream': join(root, 'web/stubs/empty.js'),
    'node:worker_threads': join(root, 'web/stubs/empty.js'),
  },
});

copyFileSync(join(root, 'web/index.html'), join(docs, 'index.html'));
copyFileSync(join(root, 'web/styles.css'), join(docs, 'styles.css'));
copyFileSync(join(root, 'web/assets/logo.svg'), join(docs, 'assets/logo.svg'));

// Config: provider + reference vault from deployments.json; demo wallet key from local store.
let deployments = {};
const depPath = join(root, 'deployments.json');
if (existsSync(depPath)) deployments = JSON.parse(readFileSync(depPath, 'utf8'));
const demoKeyPath = join(homedir(), '.config', 'bnb-privacy', 'demo-wallet.key');
const demoWalletKey = existsSync(demoKeyPath) ? readFileSync(demoKeyPath, 'utf8').trim() : '';
const config = {
  rpcUrl: 'https://bsc-testnet-dataseed.bnbchain.org',
  providerAddress: deployments.provider || '',
  vaultAddress: deployments.vault || '',
  demoWalletKey,
};
writeFileSync(join(docs, 'config.js'), `// VeilCard demo configuration (BSC testnet only — demo wallet holds testnet funds only).\nwindow.VEILCARD_CONFIG = ${JSON.stringify(config, null, 2)};\n`);
console.log('docs/config.js written:', { provider: config.providerAddress, vault: config.vaultAddress, demoWallet: demoWalletKey ? 'set' : 'missing' });
console.log('Website built into docs/');
