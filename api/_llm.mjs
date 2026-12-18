// api/_llm.mjs — shared LLM provider chain (files starting with "_" are not routes on Vercel)
//
// Env vars (Vercel → Settings → Environment Variables). Set at least one; free tiers first:
//   GEMINI_API_KEY      GEMINI_MODEL    (default gemini-2.5-flash)        — free tier, reads images
//   GROQ_API_KEY        GROQ_MODEL      (default openai/gpt-oss-120b)     — free tier, text only
//   ANTHROPIC_API_KEY   ANTHROPIC_MODEL (default claude-sonnet-4-6)       — paid, reads images
//   KRISHIGPT_URL       KRISHIGPT_TOKEN (optional)                         — our own model server
//                       (model/krishigpt/serve.py); chat only, never for JSON reports or photos

export const PROVIDERS = {
  krishigpt: {
    label: 'KrishiGPT (ours)',
    key: () => process.env.KRISHIGPT_URL,
    model: () => process.env.KRISHIGPT_MODEL || 'krishigpt-small',
    vision: false,
    chatOnly: true,          // a 17M model cannot produce the structured JSON reports
    call: callKrishiGPT,
  },
  gemini: {
    label: 'Gemini',
    key: () => process.env.GEMINI_API_KEY,
    model: () => process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    vision: true,
    call: callGemini,
  },
  groq: {
    label: 'GPT-OSS 120B (Groq)',
    key: () => process.env.GROQ_API_KEY,
    model: () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    vision: false,
    call: callGroq,
  },
  claude: {
    label: 'Claude',
    key: () => process.env.ANTHROPIC_API_KEY,
    model: () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
    vision: true,
    call: callClaude,
  },
};
// KrishiGPT answers the advisor chat first; hosted models take over if it is down or unsure.
const ORDER = ['krishigpt', 'gemini', 'groq', 'claude'];

export function availableProviders() {
  return ORDER.filter(p => PROVIDERS[p].key());
}

/**
 * Run the provider chain.
 * @param {object} o
 * @param {string} o.system
 * @param {{role:'user'|'assistant',content:string}[]} o.messages  must start with user
 * @param {{b64:string,mime:string}|null} [o.image]  attached to the last user turn
 * @param {string} [o.prefer]   provider id to try first
 * @param {boolean} [o.json]    ask for a JSON object response
 * @param {number} [o.maxTokens]
 * @returns {Promise<{text:string,provider:string,label:string,model:string,fallback:boolean}>}
 */
export async function callLLM({ system, messages, image = null, prefer, json = false, maxTokens = 1024, crop = '' }) {
  // Structured (JSON) reports and photo questions need a large model.
  const avail = availableProviders().filter(p => !(PROVIDERS[p].chatOnly && (json || image)));
  if (!avail.length) throw Object.assign(new Error('No AI engine configured on the server'), { status: 503 });

  const first = PROVIDERS[prefer] && avail.includes(prefer) ? prefer : avail[0];
  let chain = [first, ...avail.filter(p => p !== first)];
  // With a photo, try engines that can read images first; text-only engines still answer from the description.
  if (image) chain = [...chain.filter(p => PROVIDERS[p].vision), ...chain.filter(p => !PROVIDERS[p].vision)];

  const errors = [];
  for (const id of chain) {
    const p = PROVIDERS[id];
    try {
      const text = await p.call({
        system, messages, image: p.vision ? image : null, json, maxTokens, model: p.model(), key: p.key(), crop,
      });
      return { text, provider: id, label: p.label, model: p.model(), fallback: id !== first, sawImage: !!(image && p.vision) };
    } catch (e) {
      errors.push(`${id}: ${e.message}`);
    }
  }
  console.error('[llm] all providers failed', errors);
  throw Object.assign(new Error('AI engines are unreachable right now'), { status: 502, details: errors });
}

/** Pull the first JSON object out of a model reply (handles ```json fences and chatter). */
export function parseJSON(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(cleaned); } catch (_) {}
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
  throw new Error('Model did not return JSON');
}

// ── providers ────────────────────────────────────────────────
/** Our own model (model/krishigpt/serve.py). It is single-turn: it sees the latest question + crop. */
async function callKrishiGPT({ messages, maxTokens, key, crop }) {
  const question = [...messages].reverse().find(m => m.role === 'user')?.content || '';
  const headers = process.env.KRISHIGPT_TOKEN ? { Authorization: `Bearer ${process.env.KRISHIGPT_TOKEN}` } : {};
  const r = await postJSON(`${key.replace(/\/+$/, '')}/generate`, headers,
    { question: question.slice(0, 500), crop: clean(crop, 40), max_new_tokens: Math.min(maxTokens, 200) }, 25_000);
  const text = String(r?.text || '').trim();
  // Too short to be useful -> let a larger model answer instead.
  if (text.length < 20) throw new Error('KrishiGPT returned no usable answer');
  return text;
}

async function callGemini({ system, messages, image, json, maxTokens, model, key }) {
  const contents = messages.map((m, i) => {
    const parts = [{ text: m.content }];
    if (image && i === messages.length - 1) parts.unshift({ inline_data: { mime_type: image.mime, data: image.b64 } });
    return { role: m.role === 'assistant' ? 'model' : 'user', parts };
  });
  const generationConfig = { temperature: 0.4, maxOutputTokens: maxTokens };
  if (json) generationConfig.responseMimeType = 'application/json';
  const r = await postJSON(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': key },
    { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }
  );
  const text = r?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini returned no text' + (r?.promptFeedback?.blockReason ? ` (${r.promptFeedback.blockReason})` : ''));
  return text;
}

async function callGroq({ system, messages, json, maxTokens, model, key }) {
  const body = {
    model, temperature: 0.4, max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, ...messages],
  };
  if (json) body.response_format = { type: 'json_object' };
  if (/gpt-oss/i.test(model)) { body.reasoning_effort = 'low'; body.max_tokens = maxTokens + 1024; } // reasoning tokens share the budget
  const r = await postJSON('https://api.groq.com/openai/v1/chat/completions', { Authorization: `Bearer ${key}` }, body);
  const text = r?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Groq returned no text');
  return text;
}

async function callClaude({ system, messages, image, maxTokens, model, key }) {
  const msgs = messages.map((m, i) => (image && i === messages.length - 1)
    ? { role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.b64 } },
        { type: 'text', text: m.content },
      ] }
    : m);
  const r = await postJSON('https://api.anthropic.com/v1/messages',
    { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    { model, max_tokens: maxTokens, temperature: 0.4, system, messages: msgs });
  const text = r?.content?.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  if (!text) throw new Error('Claude returned no text');
  return text;
}

export async function postJSON(url, headers, body, timeoutMs = 50_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function getJSON(url, timeoutMs = 10_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.reason || data?.message || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// ── shared request helpers ───────────────────────────────────
const hits = new Map();
/** Best-effort per-instance rate limit. */
export function rateLimited(req, perMinute = 20) {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > perMinute;
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export const MAX_IMG_B64 = 4_500_000; // ~3.3 MB image

export function readImage(b64, mime) {
  if (typeof b64 !== 'string' || !b64.length) return null;
  if (b64.length > MAX_IMG_B64) throw Object.assign(new Error('Image too large'), { status: 413 });
  return {
    b64: b64.replace(/^data:[^,]+,/, ''),
    mime: /^image\/(jpeg|png|webp)$/.test(mime) ? mime : 'image/jpeg',
  };
}

export function clean(s, n) {
  return String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, n).trim();
}
