// api/_tools.mjs: the tools the KrishiAI agent can decide to call.
// Each tool = a JSON-schema declaration the LLM sees + a plain async function we run.
// Tool results are kept short, because they go back into the model's context window.
import { geocode, forecast } from './_weather.mjs';
import { fetchMandi } from './mandi.mjs';
import { search } from './_retrieval.mjs';
import { BANNED } from './triage.mjs';
import { clean } from './_llm.mjs';

export const TOOL_SPECS = [
  {
    name: 'search_crop_knowledge',
    description: 'Search the curated crop knowledge base (ICAR-style disease profiles with doses and pre-harvest intervals, IPM steps, agro-climatic regions, government schemes). Use it for any question about a disease, pest, treatment, regional conditions or schemes. Returns passages with ids like [disease:early_blight] to cite.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symptoms or topic in plain words, e.g. "brown concentric rings on tomato leaves"' },
        crop: { type: 'string', description: 'Crop name if known' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_weather',
    description: '7-day forecast for a place in India with rain, humidity, wind and which days are OK to spray. Use before advising spraying, irrigation or disease risk.',
    parameters: {
      type: 'object',
      properties: { place: { type: 'string', description: 'Village, town or district, e.g. "Udgir, Latur"' } },
      required: ['place'],
    },
  },
  {
    name: 'get_mandi_prices',
    description: 'Latest Agmarknet mandi prices (Rs per quintal) for a crop in a state, narrowed to a district if possible. Use for selling or price questions.',
    parameters: {
      type: 'object',
      properties: {
        crop: { type: 'string' },
        state: { type: 'string', description: 'Indian state, e.g. "Maharashtra"' },
        district: { type: 'string', description: 'District or town (optional)' },
      },
      required: ['crop', 'state'],
    },
  },
  {
    name: 'check_pesticide',
    description: 'Safety check: is this pesticide banned or restricted in India? Call it for EVERY chemical before recommending it.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Generic chemical name, e.g. "mancozeb"' } },
      required: ['name'],
    },
  },
];

export const TOOLS = {
  async search_crop_knowledge({ query, crop }) {
    const hits = search(clean(query, 200), { crop: clean(crop, 40), k: 3 });
    if (!hits.length) return { found: 0, note: 'Nothing relevant in the knowledge base. Say so; do not guess doses.' };
    return { found: hits.length, passages: hits.map(h => ({ id: h.id, title: h.title, text: h.text.slice(0, 700) })) };
  },

  async get_weather({ place }) {
    const g = await geocode(clean(place, 80));
    if (!g) return { error: `Could not find "${place}" in India` };
    const wx = await forecast(g.lat, g.lon);
    return {
      place: [g.name, g.district, g.state].filter(Boolean).join(', '),
      days: wx.days.map(d => ({ date: d.date, tmin: d.tmin, tmax: d.tmax, rain_mm: d.rain_mm, rain_pct: d.rain_pct, rh: d.rh_mean, wind_kmh: d.wind_kmh, spray_ok: d.spray_ok })),
      summary: wx.summary,
    };
  },

  async get_mandi_prices({ crop, state, district }) {
    const r = await fetchMandi({ crop, state, district });
    if (!r.live) return { error: r.reason };
    return {
      scope: r.scope, district: r.district_resolved || district || '', stale: !!r.stale, fetched_at: r.fetched_at,
      markets: (r.rows || []).slice(0, 8).map(x => ({ market: x.market, district: x.district, date: x.date, min: x.min, max: x.max, modal: x.modal })),
    };
  },

  async check_pesticide({ name }) {
    const n = clean(name, 60).toLowerCase();
    if (n.length < 3) return { error: 'Give the generic chemical name to check.' };
    const hit = n.length >= 3 && BANNED.find(b => new RegExp(`\\b${b}\\b`).test(n));
    return hit
      ? { name, allowed: false, reason: `${hit} is banned or restricted in India. Do not recommend it; suggest a registered alternative.` }
      : { name, allowed: true, reason: 'Not on the banned/restricted list. Follow the label dose and pre-harvest interval.' };
  },
};

/** Run one tool call safely: unknown tools and errors become results the model can read. */
export async function runTool(name, args) {
  const fn = TOOLS[name];
  if (!fn) return { error: `Unknown tool ${name}` };
  try { return await fn(args || {}); }
  catch (e) { return { error: `${name} failed: ${e.message}` }; }
}
