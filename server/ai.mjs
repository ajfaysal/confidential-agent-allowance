// Free AI backends with rotation + retries (no API keys, no spend).
// Primary: OVHcloud anonymous OpenAI-compatible endpoints across several models.
// Fallback: Pollinations text API.

const OVH_MODELS = [
  'Meta-Llama-3_3-70B-Instruct',
  'Mistral-Small-3.2-24B-Instruct-2506',
  'Qwen3-32B',
  'gpt-oss-120b',
  'Meta-Llama-3_1-8B-Instruct',
  'Mistral-7B-Instruct-v0.3',
  'Qwen2.5-VL-72B-Instruct',
  'deepseek-r1-distill-llama-70b',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ovhChat(model, system, user) {
  const res = await fetch('https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_tokens: 400,
      temperature: 0.4,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`OVH ${model} HTTP ${res.status}`);
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error(`OVH ${model} empty reply`);
  return text;
}

async function pollinationsChat(system, user) {
  const res = await fetch('https://text.pollinations.ai/openai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'openai', messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Pollinations HTTP ${res.status}`);
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Pollinations empty reply');
  return text;
}

/** Runs one AI task with model rotation and backoff. Returns { text, backend }. */
export async function runAi(system, user) {
  const order = [...OVH_MODELS].sort(() => Math.random() - 0.5);
  let lastError;
  for (let round = 0; round < 3; round++) {
    try {
      const text = await pollinationsChat(system, user);
      return { text, backend: 'pollinations' };
    } catch (e) {
      lastError = e;
    }
    for (const model of order) {
      try {
        const text = await ovhChat(model, system, user);
        return { text, backend: model };
      } catch (e) {
        lastError = e;
      }
    }
    await sleep(round === 0 ? 4_000 : 12_000);
  }
  throw lastError || new Error('All AI backends failed');
}

export const PROMPTS = {
  summarize: {
    system: 'You are a precise summarization engine. Reply with a summary of at most 3 sentences. No preamble.',
    user: (input) => `Summarize this text:\n\n${input}`,
  },
  ask: {
    system: 'You are a knowledgeable assistant. Answer concisely in at most 4 sentences. No preamble.',
    user: (input) => input,
  },
  translate: {
    system:
      'You are a translator. Translate the user text into Bengali if it is English, otherwise into English. Reply with the translation only.',
    user: (input) => input,
  },
  sentiment: {
    system:
      'You are a sentiment analyzer. Reply with exactly two lines: "Sentiment: <Positive|Negative|Neutral>" and "Confidence: <0-100>%".',
    user: (input) => `Analyze the sentiment of this text:\n\n${input}`,
  },
};
