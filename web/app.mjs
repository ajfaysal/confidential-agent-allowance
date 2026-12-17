// VeilCard web demo: browser wallet, vault setup, Autopilot agent, manual payments.
// All FHE encryption/decryption happens in this browser via the Zama SDK.
import { createPublicClient, createWalletClient, http, keccak256, toHex, parseAbi, formatEther } from 'viem';
import { bscTestnet as viemChain } from 'viem/chains';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createConfig } from '@zama-fhe/sdk/viem';
import { ZamaSDK } from '@zama-fhe/sdk';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import { VAULT_ABI, VAULT_BYTECODE } from './contract.mjs';

const CFG = window.VEILCARD_CONFIG || {};
const RPC = CFG.rpcUrl || 'https://bsc-testnet-dataseed.bnbchain.org';
const EXPLORER = 'https://testnet.bscscan.com';
const USDCMOCK = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
const CUSDCMOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const UNIT = 1_000_000n;
const CAP = 500_000n;
const BUDGET = 5_000_000n;
const FUND = 20_000_000n;
const SERVICES = {
  ask: { price: 50_000n, label: 'Ask' },
  summarize: { price: 100_000n, label: 'Summarize' },
  translate: { price: 50_000n, label: 'Translate' },
  sentiment: { price: 30_000n, label: 'Sentiment' },
};
const ERC20_ABI = parseAbi(['function mint(address to, uint256 amount)', 'function approve(address spender, uint256 amount) returns (bool)']);
const WRAPPER_ABI = parseAbi(['function wrap(address to, uint256 amount) returns (bytes32)', 'function confidentialBalanceOf(address account) view returns (bytes32)']);

const $ = (id) => document.getElementById(id);
const fmt = (v) => {
  const n = BigInt(v);
  const whole = n / UNIT;
  const frac = (n % UNIT).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
};
const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : '—');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let toastTimer;
function toast(msg, kind = '') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5200);
}

// ---------- chain / sdk ----------
const publicClient = createPublicClient({ chain: viemChain, transport: http(RPC) });
let account = null;
let walletClient = null;
let sdk = null;
let vaultAddress = localStorage.getItem('veilcard:vault') || '';
let spentLocal = 0n;
let apRunning = false;
let apStop = false;

function initSdk() {
  const chain = { ...bscTestnet, network: RPC };
  const config = createConfig({
    chains: [chain],
    publicClient,
    walletClient,
    relayers: { [chain.id]: web({ offloadEncrypt: false }) },
  });
  sdk = new ZamaSDK(config);
}

async function encrypt64(value, contractAddress) {
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [{ value: BigInt(value), type: 'euint64' }],
    contractAddress,
    userAddress: account.address,
  });
  return { external: encryptedValues[0], proof: inputProof };
}

async function decrypt64(handle, contractAddress) {
  if (!handle || /^0x0+$/.test(handle)) return 0n;
  const values = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
  const clear = values[handle];
  return typeof clear === 'bigint' ? clear : BigInt(clear);
}

// Fresh ACL grants can take a few blocks to propagate to the decryption
// service; retry briefly instead of failing the flow.
async function decrypt64Retry(handle, contractAddress, tries = 8) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await decrypt64(handle, contractAddress);
    } catch (e) {
      last = e;
      await sleep(6000);
    }
  }
  throw last;
}

async function sendTx(fn) {
  const hash = await fn();
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 240_000 });
  if (receipt.status !== 'success') throw new Error(`Transaction reverted (${short(hash)})`);
  return { hash, receipt };
}

// ---------- wallet ----------
async function refreshWallet() {
  if (!account) return;
  $('walletAddr').textContent = account.address;
  $('cardLast4').textContent = account.address.slice(-4).toUpperCase();
  try {
    const bal = await publicClient.getBalance({ address: account.address });
    $('walletGas').textContent = `${Number(formatEther(bal)).toFixed(4)} tBNB`;
    $('walletStatus').textContent = bal > 0n ? 'Ready' : 'Needs tBNB for gas';
    $('btnSetup').disabled = bal === 0n;
  } catch {
    $('walletStatus').textContent = 'RPC unreachable';
  }
  updateVaultInfo();
}

function setKey(pk, label) {
  localStorage.setItem('veilcard:key', pk);
  account = privateKeyToAccount(pk);
  walletClient = createWalletClient({ account, chain: viemChain, transport: http(RPC) });
  initSdk();
  toast(`${label}: ${short(account.address)}`, 'success');
  refreshWallet();
}

function updateVaultInfo() {
  const el = $('vaultInfo');
  if (vaultAddress) {
    el.innerHTML = `Vault: <a href="${EXPLORER}/address/${vaultAddress}" target="_blank" rel="noopener">${short(vaultAddress)}</a>`;
    const ready = localStorage.getItem('veilcard:ready') === vaultAddress;
    $('btnAutopilot').disabled = !ready;
    $('btnManualPay').disabled = !ready;
    $('btnDecrypt').disabled = !ready;
    const pv = $('proofVault');
    pv.href = `${EXPLORER}/address/${vaultAddress}`;
    pv.hidden = false;
  } else {
    el.textContent = 'Vault: not deployed yet';
  }
}

function setStep(name, state, text) {
  const li = document.querySelector(`#setupSteps li[data-step="${name}"]`);
  if (!li) return;
  li.className = state;
  li.querySelector('.step-state').textContent = text;
}

// ---------- setup ----------
async function setupVault() {
  if (!account) return toast('Connect a wallet first', 'error');
  const provider = CFG.providerAddress;
  if (!provider) return toast('Demo provider not configured', 'error');
  $('btnSetup').disabled = true;
  try {
    setStep('deploy', 'doing', 'Deploying…');
    const { receipt } = await sendTx(() =>
      walletClient.deployContract({ abi: VAULT_ABI, bytecode: VAULT_BYTECODE, args: [CUSDCMOCK, account.address] }),
    );
    vaultAddress = receipt.contractAddress;
    localStorage.setItem('veilcard:vault', vaultAddress);
    setStep('deploy', 'done', 'Deployed');
    updateVaultInfo();

    setStep('fund', 'doing', 'Minting…');
    await sendTx(() => walletClient.writeContract({ address: USDCMOCK, abi: ERC20_ABI, functionName: 'mint', args: [account.address, FUND] }));
    setStep('fund', 'doing', 'Approving…');
    await sendTx(() => walletClient.writeContract({ address: USDCMOCK, abi: ERC20_ABI, functionName: 'approve', args: [CUSDCMOCK, FUND] }));
    setStep('fund', 'doing', 'Wrapping…');
    await sendTx(() => walletClient.writeContract({ address: CUSDCMOCK, abi: WRAPPER_ABI, functionName: 'wrap', args: [vaultAddress, FUND] }));
    setStep('fund', 'done', 'Funded 20.00');

    setStep('caps', 'doing', 'Encrypting…');
    const cap = await encrypt64(CAP, vaultAddress);
    const budget = await encrypt64(BUDGET, vaultAddress);
    setStep('caps', 'doing', 'Submitting…');
    await sendTx(() =>
      walletClient.writeContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'setCaps', args: [cap.external, cap.proof, budget.external, budget.proof] }),
    );
    setStep('caps', 'done', 'Limits sealed');

    setStep('provider', 'doing', 'Allowlisting…');
    await sendTx(() => walletClient.writeContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'setProvider', args: [provider, true] }));
    setStep('provider', 'done', 'Allowlisted');

    localStorage.setItem('veilcard:ready', vaultAddress);
    updateVaultInfo();
    toast('Vault ready — start Autopilot', 'success');
    await refreshDecrypted();
  } catch (e) {
    toast(`Setup failed: ${e.shortMessage || e.message}`, 'error');
    document.querySelectorAll('#setupSteps li.doing').forEach((li) => {
      li.className = 'error';
      li.querySelector('.step-state').textContent = 'Failed';
    });
  } finally {
    $('btnSetup').disabled = false;
    refreshWallet();
  }
}

// ---------- decrypted view ----------
async function refreshDecrypted() {
  if (!vaultAddress || !sdk) return;
  try {
    const [capH, budH, spentH] = await Promise.all([
      publicClient.readContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'getPerCallCap' }),
      publicClient.readContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'getDailyBudget' }),
      publicClient.readContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'getSpentToday' }),
    ]);
    const [cap, bud, spent] = await Promise.all([decrypt64Retry(capH, vaultAddress), decrypt64Retry(budH, vaultAddress), decrypt64Retry(spentH, vaultAddress)]);
    $('viewCap').textContent = `${fmt(cap)} cUSDC`;
    $('viewBudget').textContent = `${fmt(bud)} cUSDC`;
    $('viewSpent').textContent = `${fmt(spent)} cUSDC`;
    spentLocal = spent;
    await sendTx(() => walletClient.writeContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'grantBalanceView', args: [] }));
    const balH = await publicClient.readContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'getVaultBalance' });
    const bal = await decrypt64Retry(balH, vaultAddress);
    $('viewBalance').textContent = `${fmt(bal)} cUSDC`;
  } catch (e) {
    toast(`Decrypt failed: ${e.shortMessage || e.message}`, 'error');
  }
}

// ---------- AI (browser-side, free backends) ----------
const OVH_MODELS = ['Meta-Llama-3_3-70B-Instruct', 'Mistral-Small-3.2-24B-Instruct-2506', 'Qwen3-32B', 'gpt-oss-120b', 'Meta-Llama-3_1-8B-Instruct'];
const PROMPTS = {
  summarize: { system: 'You are a precise summarization engine. Reply with a summary of at most 3 sentences. No preamble.', user: (i) => `Summarize this text:\n\n${i}` },
  ask: { system: 'You are a knowledgeable assistant. Answer concisely in at most 4 sentences. No preamble.', user: (i) => i },
  translate: { system: 'You are a translator. Translate the user text into Bengali if it is English, otherwise into English. Reply with the translation only.', user: (i) => i },
  sentiment: { system: 'You are a sentiment analyzer. Reply with exactly two lines: "Sentiment: <Positive|Negative|Neutral>" and "Confidence: <0-100>%".', user: (i) => `Analyze the sentiment of this text:\n\n${i}` },
};
async function runAi(serviceId, input) {
  const p = PROMPTS[serviceId];
  const models = ['Qwen2.5-VL-72B-Instruct', 'Meta-Llama-3_3-70B-Instruct', 'Mistral-Small-3.2-24B-Instruct-2506', 'Qwen3-32B', 'gpt-oss-120b', 'Mistral-7B-Instruct-v0.3', 'deepseek-r1-distill-llama-70b'];
  let lastError;
  for (let round = 0; round < 3; round++) {
    // Pollinations OpenAI-compatible POST is the most reliable free route.
    try {
      const res = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'openai', messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user(input) }] }),
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content?.trim();
        if (text) return { text, backend: 'pollinations' };
      }
      lastError = new Error(`Pollinations HTTP ${res.status}`);
    } catch (e) { lastError = e; }
    const order = [...models].sort(() => Math.random() - 0.5);
    for (const model of order) {
      try {
        const res = await fetch('https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user(input) }], max_tokens: 400, temperature: 0.4 }),
          signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) { lastError = new Error(`OVH ${model} HTTP ${res.status}`); continue; }
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content?.trim();
        if (text) return { text, backend: model };
      } catch (e) { lastError = e; }
    }
    await sleep(round === 0 ? 4000 : 12000);
  }
  throw lastError || new Error('AI backends unavailable right now');
}

// ---------- payments ----------
function logLine(msg, cls = '') {
  const log = $('apLog');
  const p = document.createElement('p');
  const t = new Date().toISOString().slice(11, 19);
  p.innerHTML = `<span class="lt">${t}</span> <span class="${cls}">${msg}</span>`;
  log.appendChild(p);
  log.scrollTop = log.scrollHeight;
}

async function payFor(serviceId, input, amountOverride, log) {
  const service = SERVICES[serviceId];
  const invoiceId = `inv_${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16)}`;
  const invoiceBytes32 = keccak256(toHex(invoiceId));
  log(`402 Payment Required — ${service.label} costs ${fmt(service.price)} cUSDC (invoice ${invoiceId})`);
  const amount = amountOverride !== undefined ? BigInt(amountOverride) : service.price;
  if (amount > CAP) log(`Budget check: ${fmt(amount)} exceeds the secret per-call cap — submitting to prove on-chain refusal`, 'info');
  else if (spentLocal + amount > BUDGET) log('Budget check: daily budget would be exceeded — submitting to prove on-chain refusal', 'info');
  else log(`Budget check passed (spent ${fmt(spentLocal)} / ${fmt(BUDGET)} today)`, 'good');

  log('Encrypting amount in your browser…');
  const { external, proof } = await encrypt64(amount, vaultAddress);
  log('Submitting confidential payment — the chain sees a transaction, never the value');
  const { hash } = await sendTx(() =>
    walletClient.writeContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'pay', args: [CFG.providerAddress, external, proof, invoiceBytes32] }),
  );
  log(`Payment settled: <a href="${EXPLORER}/tx/${hash}" target="_blank" rel="noopener">${short(hash)}</a>`);
  const chainLink = $('chainLink');
  chainLink.href = `${EXPLORER}/tx/${hash}`;
  chainLink.hidden = false;

  const handle = await publicClient.readContract({ address: vaultAddress, abi: VAULT_ABI, functionName: 'getReceipt', args: [invoiceBytes32] });
  log('Verifying the encrypted receipt — decryption can take a moment…');
  const paid = await decrypt64Retry(handle, vaultAddress);
  spentLocal += paid;
  if (paid === 0n) {
    log('Vault refused on-chain: transferred 0. Caps and balance stayed secret.', 'bad');
    return { refused: true, paid, hash, invoiceId };
  }
  log(`Provider receipt verified: ${fmt(paid)} cUSDC (decrypted by you, the owner)`, 'good');
  log('Calling the AI service…');
  try {
    const { text, backend } = await runAi(serviceId, input);
    log(`Answer received via ${backend}`, 'good');
    return { answer: text, paid, hash, invoiceId };
  } catch (e) {
    log('AI backends are busy right now — the payment proof stands on-chain; continuing the run.', 'info');
    return { answer: null, aiError: e.message, paid, hash, invoiceId };
  }
}

async function runAutopilot() {
  if (apRunning) return;
  apRunning = true;
  apStop = false;
  $('btnAutopilot').disabled = true;
  $('btnStop').hidden = false;
  $('apBrief').hidden = true;
  $('apLog').innerHTML = '';
  $('apState').textContent = 'Running';
  const steps = 5;
  let done = 0;
  const progress = () => ($('apProgress').style.width = `${(done / steps) * 100}%`);
  const brief = [];
  let paidCalls = 0;
  try {
    logLine(`Agent ${short(account.address)} online. Vault ${short(vaultAddress)}. One start — no further clicks.`, 'info');
    const ask = await payFor('ask', 'In two sentences: why do AI agents need spending limits when they pay for API calls?', undefined, logLine);
    done++; progress();
    if (ask.answer) { brief.push(['Ask', ask.answer]); paidCalls++; }
    if (apStop) throw new Error('Stopped by you');

    const sum = await payFor('summarize', ask.answer || 'AI agents need spending limits to prevent runaway costs.', undefined, logLine);
    done++; progress();
    if (sum.answer) { brief.push(['Summary', sum.answer]); paidCalls++; }
    if (apStop) throw new Error('Stopped by you');

    const over = await payFor('summarize', 'Deliberate over-cap attempt.', 2_000_000n, logLine);
    done++; progress();
    brief.push(['Over-cap attempt (2.00)', over.refused ? 'Refused on-chain — 0 transferred, limits stayed secret.' : 'Unexpectedly paid.']);
    if (apStop) throw new Error('Stopped by you');

    const tr = await payFor('translate', 'Confidential payments keep budgets private.', undefined, logLine);
    done++; progress();
    if (tr.answer) { brief.push(['Translate', tr.answer]); paidCalls++; }
    if (apStop) throw new Error('Stopped by you');

    const se = await payFor('sentiment', 'This agent paid for four API calls and the chain never saw a single amount. Brilliant.', undefined, logLine);
    done++; progress();
    if (se.answer) { brief.push(['Sentiment', se.answer]); paidCalls++; }

    $('apState').textContent = 'Complete';
    const box = $('apBrief');
    box.innerHTML = `<h4>Autopilot brief</h4>${brief.map(([k, v]) => `<p><strong>${k}:</strong> ${v.replace(/</g, '&lt;')}</p>`).join('')}<p><strong>Total spent:</strong> ${fmt(spentLocal)} / ${fmt(BUDGET)} cUSDC across ${paidCalls} paid calls. Every amount above was encrypted on-chain.</p>`;
    box.hidden = false;
    logLine('Autopilot complete. Brief assembled.', 'good');
    await refreshDecrypted();
  } catch (e) {
    $('apState').textContent = 'Stopped';
    logLine(`Stopped: ${e.shortMessage || e.message}`, 'bad');
  } finally {
    apRunning = false;
    $('btnAutopilot').disabled = false;
    $('btnStop').hidden = true;
    refreshWallet();
  }
}

async function manualPay() {
  const serviceId = $('svcSelect').value;
  const input = $('svcInput').value.trim();
  const amountText = $('svcAmount').value.trim();
  const out = $('manualResult');
  if (!input) return toast('Write an input first', 'error');
  let amount;
  try {
    const [w, f = ''] = amountText.split('.');
    amount = BigInt(w || '0') * UNIT + BigInt((f + '000000').slice(0, 6) || '0');
  } catch {
    return toast('Amount must look like 0.05', 'error');
  }
  $('btnManualPay').disabled = true;
  out.textContent = 'Paying confidentially…';
  const lines = [];
  try {
    const r = await payFor(serviceId, input, amount, (m, c) => lines.push(m.replace(/<[^>]+>/g, '')));
    out.textContent = `${lines.join('\n')}\n\n${r.refused ? 'Result: refused on-chain (0 transferred). Your caps stayed secret.' : `Answer:\n${r.answer}`}\n\nTx: ${EXPLORER}/tx/${r.hash}`;
    await refreshDecrypted();
  } catch (e) {
    out.textContent = `Failed: ${e.shortMessage || e.message}`;
  } finally {
    $('btnManualPay').disabled = false;
    refreshWallet();
  }
}

// ---------- wire up ----------
$('menuBtn').addEventListener('click', () => {
  const menu = $('mobileMenu');
  const open = menu.hidden;
  menu.hidden = !open;
  $('menuBtn').setAttribute('aria-expanded', String(open));
});
document.querySelectorAll('#mobileMenu a').forEach((a) => a.addEventListener('click', () => ($('mobileMenu').hidden = true)));

$('btnDemoWallet').addEventListener('click', () => {
  if (!CFG.demoWalletKey) return toast('Demo wallet not configured — create your own wallet', 'error');
  setKey(CFG.demoWalletKey, 'Demo wallet connected');
});
$('btnNewWallet').addEventListener('click', () => setKey(generatePrivateKey(), 'New wallet created'));
$('btnImport').addEventListener('click', () => ($('importBox').hidden = !$('importBox').hidden));
$('btnImportGo').addEventListener('click', () => {
  const v = $('importKey').value.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) return toast('Key must be 0x + 64 hex characters', 'error');
  setKey(v, 'Wallet imported');
  $('importBox').hidden = true;
});
$('btnReveal').addEventListener('click', () => {
  const pk = localStorage.getItem('veilcard:key');
  const box = $('revealBox');
  if (!pk) return toast('No wallet yet', 'error');
  box.textContent = `Testnet key (keep private): ${pk}`;
  box.hidden = !box.hidden;
});
$('btnFaucets').addEventListener('click', () => ($('faucetHint').hidden = !$('faucetHint').hidden));
$('btnSetup').addEventListener('click', setupVault);
$('btnDecrypt').addEventListener('click', refreshDecrypted);
$('btnAutopilot').addEventListener('click', runAutopilot);
$('btnStop').addEventListener('click', () => (apStop = true));
$('btnManualPay').addEventListener('click', manualPay);
$('svcSelect').addEventListener('change', (e) => {
  $('svcAmount').value = fmt(SERVICES[e.target.value].price);
});

// counters + reveal
const io = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    en.target.classList.add('in');
    en.target.querySelectorAll?.('[data-count]').forEach((el) => {
      const target = Number(el.dataset.count);
      const t0 = performance.now();
      const tick = (t) => {
        const p = Math.min(1, (t - t0) / 900);
        el.textContent = Math.round(target * p);
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    io.unobserve(en.target);
  }
}, { threshold: 0.12 });
document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

$('year').textContent = new Date().getFullYear();
if (CFG.vaultAddress && !vaultAddress) {
  $('proofText').innerHTML = `Reference vault: <a href="${EXPLORER}/address/${CFG.vaultAddress}" target="_blank" rel="noopener">${short(CFG.vaultAddress)}</a> · Token cUSDCMock · Proof transactions are listed in the repository README.`;
}
const savedKey = localStorage.getItem('veilcard:key');
if (savedKey) {
  account = privateKeyToAccount(savedKey);
  walletClient = createWalletClient({ account, chain: viemChain, transport: http(RPC) });
  initSdk();
  refreshWallet();
}
updateVaultInfo();
