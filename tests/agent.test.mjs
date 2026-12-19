// Agentic AI + RAG tests. No network, no API keys: the LLM is a scripted fake.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { search, tokenize, CORPUS_SIZE } from '../api/_retrieval.mjs';
import { runTool, TOOL_SPECS } from '../api/_tools.mjs';
import { runAgent, MAX_STEPS } from '../api/_agent.mjs';
import agentHandler from '../api/agent.mjs';

const KEYS = ['GEMINI_API_KEY', 'GROQ_API_KEY'];
let saved, savedFetch, ip = 0;
beforeEach(() => { saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]])); KEYS.forEach(k => delete process.env[k]); savedFetch = globalThis.fetch; });
afterEach(() => { KEYS.forEach(k => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))); globalThis.fetch = savedFetch; });
const ok = data => ({ ok: true, status: 200, json: async () => data });
const geminiCall = (name, args) => ok({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] } }] });
const geminiText = text => ok({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] });

/** fetch that replays scripted replies and records request bodies */
function script(...replies) {
  const bodies = [];
  globalThis.fetch = async (url, opts) => { bodies.push({ url, body: JSON.parse(opts.body) }); return replies.shift() || geminiText('done'); };
  return bodies;
}

// ── RAG: retrieval ───────────────────────────────────────────
test('corpus is built from the knowledge bases', () => {
  assert.ok(CORPUS_SIZE >= 40);
});

test('BM25 finds the right disease from farmer words', () => {
  assert.equal(search('brown rings with yellow halo on tomato leaves', { crop: 'tomato' })[0].id, 'disease:early_blight');
  assert.match(search('white powder on leaves')[0].id, /powdery_mildew/);
  assert.equal(search('crop insurance scheme')[0].id, 'scheme:pmfby');
});

test('retrieval returns nothing for unrelated text instead of guessing', () => {
  assert.deepEqual(search('cricket world cup final score'), []);
  assert.deepEqual(tokenize('the and of'), []);
});

// ── tools ────────────────────────────────────────────────────
test('every tool has a declaration and an implementation', async () => {
  globalThis.fetch = async () => { throw new Error('offline in tests'); };
  for (const t of TOOL_SPECS) {
    assert.ok(t.parameters.required.length, t.name);
    const r = await runTool(t.name, {});
    assert.ok(r && typeof r === 'object', t.name);
  }
  assert.match((await runTool('nope', {})).error, /Unknown tool/);
});

test('pesticide check blocks banned chemicals', async () => {
  assert.equal((await runTool('check_pesticide', { name: 'Monocrotophos 36 SL' })).allowed, false);
  assert.equal((await runTool('check_pesticide', { name: 'mancozeb' })).allowed, true);
});

test('knowledge tool returns citable passages', async () => {
  const r = await runTool('search_crop_knowledge', { query: 'orange pustules on wheat leaves', crop: 'wheat' });
  assert.ok(r.found >= 1 && r.passages.every(p => p.id && p.text));
});

// ── agent loop ───────────────────────────────────────────────
const msgs = [{ role: 'user', content: 'My tomato leaves have brown rings. What should I spray?' }];

test('agent decides tools step by step, then answers with sources', async () => {
  process.env.GEMINI_API_KEY = 'k';
  const bodies = script(
    geminiCall('search_crop_knowledge', { query: 'brown rings tomato leaves', crop: 'Tomato' }),
    geminiCall('check_pesticide', { name: 'mancozeb' }),
    geminiText('Early blight [disease:early_blight]. Spray mancozeb 2 g/L every 7 days.'),
  );
  const r = await runAgent({ system: 'sys', messages: msgs });
  assert.equal(r.provider, 'gemini');
  assert.deepEqual(r.trace.map(t => t.tool), ['search_crop_knowledge', 'check_pesticide']);
  assert.ok(r.sources.includes('disease:early_blight'));
  assert.equal(r.steps, 3);
  // the tool result really went back to the model
  const fr = bodies[1].body.contents.at(-1).parts[0].functionResponse;
  assert.equal(fr.name, 'search_crop_knowledge');
  assert.equal(fr.response.result.passages[0].id, 'disease:early_blight');
  // tools were offered with Gemini's schema types
  assert.equal(bodies[0].body.tools[0].functionDeclarations[0].parameters.type, 'OBJECT');
});

test('agent stops after MAX_STEPS and forces a final answer', async () => {
  process.env.GEMINI_API_KEY = 'k';
  const loop = Array.from({ length: MAX_STEPS }, () => geminiCall('check_pesticide', { name: 'mancozeb' }));
  const bodies = script(...loop, geminiText('Final answer.'));
  const r = await runAgent({ system: 'sys', messages: msgs });
  assert.equal(r.text, 'Final answer.');
  assert.equal(r.trace.length, MAX_STEPS);
  assert.equal(bodies.at(-1).body.toolConfig.functionCallingConfig.mode, 'NONE');
});

test('falls back to Groq tool calling when Gemini fails', async () => {
  process.env.GEMINI_API_KEY = 'k'; process.env.GROQ_API_KEY = 'g';
  const bodies = script(
    { ok: false, status: 429, json: async () => ({ error: { message: 'quota' } }) },
    ok({ choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'check_pesticide', arguments: '{"name":"phorate"}' } }] } }] }),
    ok({ choices: [{ message: { content: 'Do not use phorate.' } }] }),
  );
  const r = await runAgent({ system: 'sys', messages: msgs });
  assert.equal(r.provider, 'groq');
  assert.match(r.trace[0].summary, /BANNED/);
  assert.equal(bodies.at(-1).body.messages.at(-1).role, 'tool');
});

test('POST /api/agent returns answer, trace and safety warnings', async () => {
  process.env.GEMINI_API_KEY = 'k';
  script(geminiCall('check_pesticide', { name: 'endosulfan' }), geminiText('Avoid endosulfan.'));
  const res = { code: 200, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  await agentHandler({ method: 'POST', headers: { 'x-forwarded-for': `10.9.0.${++ip}` }, body: { messages: msgs, context: { crop: 'Tomato' } } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.trace[0].tool, 'check_pesticide');
  assert.ok(res.body.warnings.length, 'banned name in answer must add a warning');
});

test('agent route reports 503 when no engine is configured', async () => {
  const res = { code: 200, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  await agentHandler({ method: 'POST', headers: { 'x-forwarded-for': `10.9.1.${++ip}` }, body: { messages: msgs } }, res);
  assert.equal(res.code, 503);
});
