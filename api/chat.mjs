// api/chat.mjs — KrishiAI advisor (Vercel serverless function)
// POST /api/chat   → { response, provider, label, model, fallback }
// GET  /api/chat   → { providers: [{id,label,model}] }   (which engines are configured)
import {
  PROVIDERS, availableProviders, callLLM, rateLimited, readBody, readImage, clean,
} from './_llm.mjs';
import { BANNED } from './triage.mjs';

const LANGS = {
  auto: 'the same language the farmer writes in (English, Hindi, Marathi, or any other Indian language)',
  en: 'simple English',
  hi: 'Hindi (Devanagari script)',
  mr: 'Marathi (Devanagari script)',
};
const MAX_TURNS = 12;
const MAX_MSG_CHARS = 2000;
const MAX_OVERRIDE_CHARS = 6000;

export function buildSystemPrompt(ctx = {}) {
  const lang = LANGS[ctx.language] || LANGS.auto;
  const month = new Date().toLocaleString('en-IN', { month: 'long', timeZone: 'Asia/Kolkata' });
  const facts = [
    ctx.crop && `Crop: ${clean(ctx.crop, 60)}`,
    ctx.region && `Location: ${clean(ctx.region, 80)}`,
    ctx.stage && `Growth stage: ${clean(ctx.stage, 40)}`,
    `Current month: ${month}`,
  ].filter(Boolean).join('\n');

  return `You are KrishiAI, a practical agricultural advisor for Indian farmers, inside the KrishiKonnect app.

Farmer context:
${facts}

How to answer:
- Reply in ${lang}. Use words a farmer uses, not textbook terms.
- Start with the direct answer in one or two sentences, then give 3 to 5 short steps the farmer can act on this week.
- Give quantities per litre of water or per acre, and the timing (for example spray interval, days before harvest).
- Prefer integrated pest management: cultural and biological measures first, chemicals when needed.
- Never recommend pesticides banned or restricted in India (for example monocrotophos, endosulfan, methyl parathion, phorate). Remind the farmer to follow the product label and wear protection when spraying.
- Government schemes, MSP and mandi prices change every season. Give the figure you know with its year, and tell the farmer to confirm on the official portal or at the nearest Krishi Vigyan Kendra (KVK).
- If a photo or symptoms are not enough to be sure, say what else to check and suggest showing a sample to the local KVK or agriculture officer. Do not invent certainty.
- If the question is not about farming, rural livelihood or the app, politely bring the farmer back to farming.
- Keep it under 180 words. Plain text; you may use "-" for list items and **bold** for key terms. No tables.`;
}

/** Banned/restricted pesticides mentioned in a free-text reply (case-insensitive, whole words). */
export function bannedMentions(text) {
  return BANNED.filter(b => new RegExp(`\\b${b}\\b`, 'i').test(String(text)));
}

/** Append a clear warning when the model names a banned pesticide, even in passing. */
export function withSafetyNote(text) {
  const hits = bannedMentions(text);
  if (!hits.length) return { text, warnings: [] };
  const note = `⚠ ${hits.join(', ')} ${hits.length > 1 ? 'are' : 'is'} banned or restricted in India — do not use ${hits.length > 1 ? 'them' : 'it'}. Ask your KVK for a registered alternative.`;
  return { text: `${text}\n\n${note}`, warnings: [note] };
}

export function normaliseMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  for (const m of messages.slice(-MAX_TURNS)) {
    if (!m || typeof m.content !== 'string' || !m.content.trim()) continue;
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = m.content.slice(0, MAX_MSG_CHARS);
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n' + content;
    else out.push({ role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    return res.status(200).json({
      providers: availableProviders().map(id => ({ id, label: PROVIDERS[id].label, model: PROVIDERS[id].model() })),
    });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (rateLimited(req)) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });

  let body;
  try { body = await readBody(req); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }

  const messages = normaliseMessages(body.messages);
  if (!messages.length) return res.status(400).json({ error: 'No message' });

  // Older parts of the app send their own system prompt via _system_override.
  const system = typeof body._system_override === 'string' && body._system_override.trim()
    ? body._system_override.slice(0, MAX_OVERRIDE_CHARS)
    : buildSystemPrompt(body.context || {});

  try {
    const image = readImage(body._img_b64, body._img_mime);
    const r = await callLLM({ system, messages, image, prefer: body.llm, crop: body.context?.crop || '' });
    const safe = withSafetyNote(r.text);
    return res.status(200).json({
      response: safe.text, warnings: safe.warnings,
      provider: r.provider, label: r.label, model: r.model, fallback: r.fallback,
    });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message, details: e.details });
  }
}
