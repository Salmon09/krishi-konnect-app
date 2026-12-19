// api/_agent.mjs: the KrishiAI agent loop (agentic AI with tool calling).
//
//   question ─▶ LLM ─▶ wants a tool? ──yes──▶ run tool ─▶ result back to LLM ─▶ (repeat, max 5)
//                          │no
//                          ▼
//                 final answer + trace + sources
//
// The model itself decides which tools to call and in what order. We only execute them, cap the
// number of steps, and return a trace so the user can see the reasoning path. Provider adapters:
// Gemini (native function calling) first, Groq (OpenAI-style tools) as fallback.
import { postJSON } from './_llm.mjs';
import { TOOL_SPECS, runTool } from './_tools.mjs';

export const MAX_STEPS = 5;

export const AGENT_RULES = `
You can call tools. Decide yourself which ones you need:
- search_crop_knowledge for any disease, pest, treatment, regional or scheme question. Base doses and
  pre-harvest intervals on what it returns and cite passage ids in square brackets, e.g. [disease:early_blight].
- get_weather before advising when to spray, irrigate, or how weather affects a disease.
- get_mandi_prices for price or selling questions.
- check_pesticide for EVERY chemical before you recommend it. Never recommend one that is not allowed.
Never invent tool results. If a tool fails, say what you could not check.`;

// ── provider adapters ─────────────────────────────────────────
const upper = s => JSON.parse(JSON.stringify(s), (k, v) => (k === 'type' && typeof v === 'string' ? v.toUpperCase() : v));

const gemini = {
  id: 'gemini', label: 'Gemini',
  key: () => process.env.GEMINI_API_KEY,
  model: () => process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  start: messages => messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
  async step({ system, convo, allowTools }) {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: convo,
      tools: [{ functionDeclarations: TOOL_SPECS.map(t => ({ ...t, parameters: upper(t.parameters) })) }],
      toolConfig: { functionCallingConfig: { mode: allowTools ? 'AUTO' : 'NONE' } },
      generationConfig: { temperature: 0.3, maxOutputTokens: 1200 },
    };
    const r = await postJSON(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model())}:generateContent`,
      { 'x-goog-api-key': this.key() }, body);
    const content = r?.candidates?.[0]?.content;
    if (!content?.parts) throw new Error('Gemini returned nothing' + (r?.promptFeedback?.blockReason ? ` (${r.promptFeedback.blockReason})` : ''));
    convo.push(content); // keep the model turn verbatim (it may carry thought signatures)
    const calls = content.parts.filter(p => p.functionCall).map(p => ({ name: p.functionCall.name, args: p.functionCall.args || {} }));
    const text = content.parts.map(p => p.text || '').join('').trim();
    return { calls, text };
  },
  addResults(convo, results) {
    convo.push({ role: 'user', parts: results.map(r => ({ functionResponse: { name: r.name, response: { result: r.result } } })) });
  },
};

const groq = {
  id: 'groq', label: 'GPT-OSS 120B (Groq)',
  key: () => process.env.GROQ_API_KEY,
  model: () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
  start: messages => messages.map(m => ({ role: m.role, content: m.content })),
  async step({ system, convo, allowTools }) {
    const body = {
      model: this.model(), temperature: 0.3, max_tokens: 2200,
      messages: [{ role: 'system', content: system }, ...convo],
      tools: TOOL_SPECS.map(t => ({ type: 'function', function: t })),
      tool_choice: allowTools ? 'auto' : 'none',
    };
    if (/gpt-oss/i.test(body.model)) body.reasoning_effort = 'low';
    const r = await postJSON('https://api.groq.com/openai/v1/chat/completions', { Authorization: `Bearer ${this.key()}` }, body);
    const msg = r?.choices?.[0]?.message;
    if (!msg) throw new Error('Groq returned nothing');
    convo.push({ role: 'assistant', content: msg.content || '', ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) });
    const calls = (msg.tool_calls || []).map(c => {
      let args = {};
      try { args = JSON.parse(c.function.arguments || '{}'); } catch (_) {}
      return { id: c.id, name: c.function.name, args };
    });
    return { calls, text: (msg.content || '').trim() };
  },
  addResults(convo, results) {
    for (const r of results) convo.push({ role: 'tool', tool_call_id: r.id, content: JSON.stringify(r.result).slice(0, 6000) });
  },
};

export const AGENT_PROVIDERS = [gemini, groq];

/** One-line, human-readable summary of a tool call for the trace shown in the chat. */
export function summarise(name, args, result) {
  if (result?.error) return `${name}: ${result.error}`;
  switch (name) {
    case 'search_crop_knowledge': return `searched knowledge "${args.query}" → ${result.found ? result.passages.map(p => p.id).join(', ') : 'nothing found'}`;
    case 'get_weather': return `weather for ${result.place}: ${result.summary?.rain_days ?? '?'} rainy days, spray-OK ${(result.summary?.spray_days || []).join(', ') || 'none'}`;
    case 'get_mandi_prices': return `mandi prices for ${args.crop} (${result.scope}${result.district ? ': ' + result.district : ''}): ${result.markets?.length || 0} markets`;
    case 'check_pesticide': return `checked ${args.name}: ${result.allowed ? 'allowed' : 'BANNED'}`;
    default: return name;
  }
}

/**
 * Run the agent.
 * @param {{system:string, messages:{role:string,content:string}[]}} o
 * @returns {Promise<{text:string, trace:object[], sources:string[], provider:string, label:string, steps:number}>}
 */
export async function runAgent({ system, messages }) {
  const providers = AGENT_PROVIDERS.filter(p => p.key());
  if (!providers.length) throw Object.assign(new Error('No tool-calling AI engine configured'), { status: 503 });
  const errors = [];
  for (const p of providers) {
    const convo = p.start(messages);
    const trace = [];
    const sources = new Set();
    try {
      for (let step = 1; step <= MAX_STEPS + 1; step++) {
        const allowTools = step <= MAX_STEPS;              // last round: must answer
        const { calls, text } = await p.step({ system, convo, allowTools });
        if (!calls.length || !allowTools) {
          if (!text) throw new Error('empty answer');
          return { text, trace, sources: [...sources], provider: p.id, label: p.label, steps: step };
        }
        const results = [];
        for (const c of calls.slice(0, 4)) {                  // at most 4 tool calls per step
          const t0 = Date.now();
          const result = await runTool(c.name, c.args);
          (result.passages || []).forEach(x => sources.add(x.id));
          trace.push({ step, tool: c.name, args: c.args, summary: summarise(c.name, c.args, result), ms: Date.now() - t0 });
          results.push({ id: c.id, name: c.name, result });
        }
        p.addResults(convo, results);
      }
    } catch (e) {
      errors.push(`${p.id}: ${e.message}`);
    }
  }
  throw Object.assign(new Error('Agent engines are unreachable right now'), { status: 502, details: errors });
}
