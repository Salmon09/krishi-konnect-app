// api/agent.mjs: KrishiAI agent (Vercel serverless function)
// POST /api/agent { messages, context:{crop,region,stage,language} }
//   → { response, trace:[{step,tool,args,summary,ms}], sources:[ids], provider, label, steps, warnings }
// The model decides which tools to call (knowledge RAG, weather, mandi, pesticide check);
// see api/_agent.mjs. The plain chat route /api/chat stays as a fallback.
import { rateLimited, readBody } from './_llm.mjs';
import { buildSystemPrompt, normaliseMessages, withSafetyNote } from './chat.mjs';
import { runAgent, AGENT_RULES } from './_agent.mjs';

export function buildAgentPrompt(ctx = {}) {
  return buildSystemPrompt(ctx).replace('Keep it under 180 words.', 'Keep it under 220 words.') + '\n' + AGENT_RULES;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (rateLimited(req, 12)) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });

  let body;
  try { body = await readBody(req); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }
  const messages = normaliseMessages(body.messages);
  if (!messages.length) return res.status(400).json({ error: 'No message' });

  try {
    const r = await runAgent({ system: buildAgentPrompt(body.context || {}), messages });
    const safe = withSafetyNote(r.text);
    return res.status(200).json({
      response: safe.text, warnings: safe.warnings, trace: r.trace, sources: r.sources,
      provider: r.provider, label: r.label, steps: r.steps,
    });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message, details: e.details });
  }
}
