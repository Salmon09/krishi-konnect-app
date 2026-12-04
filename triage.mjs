// api/triage.mjs — Farmer tab "Get My Farm Report"
// POST /api/triage
//   { crop, stage, state, place, lat?, lon?, symptoms, language: 'en'|'hi'|'mr', image_b64?, image_mime?, llm? }
// → { report, weather, location, engine: {provider,label,model,fallback,saw_image}, generated_at }
import { callLLM, parseJSON, rateLimited, readBody, readImage, clean } from './_llm.mjs';
import { geocode, forecast, weatherForPrompt } from './_weather.mjs';

const LANG = {
  en: 'simple English',
  hi: 'simple Hindi in Devanagari script',
  mr: 'simple Marathi in Devanagari script',
};

// Pesticides banned or restricted in India that must never appear in advice.
// Keep in sync with the CIB&RC list (ppqs.gov.in) when it changes.
export const BANNED = [
  'endosulfan', 'ddt', 'aldrin', 'dieldrin', 'chlordane', 'heptachlor', 'lindane', 'bhc', 'hch',
  'methyl parathion', 'monocrotophos', 'phorate', 'phosphamidon', 'triazophos',
  'dichlorvos', 'trichlorfon', 'alachlor', 'benomyl', 'fenthion',
];

const SCHEMA = `{
  "problem": "most likely problem, short name farmers use plus scientific name in brackets",
  "problem_type": "fungal | bacterial | viral | insect pest | mite | nutrient deficiency | water stress | weather damage | unclear",
  "certainty": "low | medium | high",
  "certainty_reason": "one sentence: why this certainty",
  "severity": "low | medium | high",
  "what_we_see": "2-3 sentences explaining what is happening, in plain words",
  "other_possibilities": ["up to 2 other causes that look similar"],
  "do_today": ["2-4 actions the farmer can do today without buying anything"],
  "treatment_organic": ["0-3 items: product, dose per litre or per acre, how often"],
  "treatment_chemical": ["0-3 items: generic chemical name, formulation, dose per litre, interval, days to wait before harvest"],
  "spray_timing": "which days in the forecast are safe to spray and which to avoid, with dates",
  "weather_effect": "how the next 7 days of weather will affect this problem",
  "prevention": ["2-3 steps for the rest of the season and next season"],
  "check_to_confirm": ["1-3 simple field checks to confirm the problem"],
  "call_expert_if": "when to take a sample to the KVK or agriculture officer",
  "outlook": "what to expect over the next 2-4 weeks if the farmer follows the advice"
}`;

function systemPrompt(language) {
  return `You are KrishiAI, a plant-health advisor for Indian smallholder farmers in the KrishiKonnect app.
You receive the farmer's crop, growth stage, location, symptoms, the real 7-day weather forecast for their location, and sometimes a photo.

Rules:
- Write every text value in ${LANG[language] || LANG.en}. Keep generic chemical names in English letters.
- Be honest about certainty. From a description alone, certainty is usually "low" or "medium". Use "high" only when the symptoms or photo are very characteristic.
- If the problem is bacterial, viral, a nutrient deficiency or water stress, do NOT recommend fungicides. Viral diseases: control the insect vector and remove infected plants.
- Prefer cultural and biological control first. Chemical items must be registered for that crop in India, with dose per litre of water, spray interval and pre-harvest interval.
- Never mention these banned or restricted pesticides: ${BANNED.join(', ')}.
- Use the forecast: name the actual dates that are safe to spray (low rain chance, low wind) and warn if rain will wash off a spray or if humid days favour disease spread.
- If the symptoms are too vague, set problem_type to "unclear", certainty to "low", and use check_to_confirm to tell the farmer what to look for.
- Reply with ONLY one JSON object in exactly this shape, no markdown:
${SCHEMA}`;
}

const asText = (v, n = 600) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const asList = (v, max = 4, n = 300) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [])
  .map(x => asText(String(x), n)).filter(Boolean).slice(0, max);
const oneOf = (v, allowed, dflt) => (allowed.includes(String(v).toLowerCase().trim()) ? String(v).toLowerCase().trim() : dflt);

/** Validate the model's JSON and strip any banned chemical. */
export function normaliseReport(raw) {
  const r = {
    problem: asText(raw.problem, 160) || 'Unclear — needs a field check',
    problem_type: asText(raw.problem_type, 40).toLowerCase() || 'unclear',
    certainty: oneOf(raw.certainty, ['low', 'medium', 'high'], 'low'),
    certainty_reason: asText(raw.certainty_reason, 300),
    severity: oneOf(raw.severity, ['low', 'medium', 'high'], 'medium'),
    what_we_see: asText(raw.what_we_see, 700),
    other_possibilities: asList(raw.other_possibilities, 2, 160),
    do_today: asList(raw.do_today, 4),
    treatment_organic: asList(raw.treatment_organic, 3),
    treatment_chemical: asList(raw.treatment_chemical, 3),
    spray_timing: asText(raw.spray_timing, 400),
    weather_effect: asText(raw.weather_effect, 400),
    prevention: asList(raw.prevention, 3),
    check_to_confirm: asList(raw.check_to_confirm, 3),
    call_expert_if: asText(raw.call_expert_if, 300),
    outlook: asText(raw.outlook, 400),
    warnings: [],
  };
  const banned = (s) => BANNED.find(b => new RegExp(`\\b${b}\\b`, 'i').test(s));
  for (const field of ['treatment_chemical', 'treatment_organic', 'do_today', 'prevention']) {
    r[field] = r[field].filter(item => {
      const hit = banned(item);
      if (hit) r.warnings.push(`Removed a suggestion containing ${hit}, which is banned or restricted in India.`);
      return !hit;
    });
  }
  return r;
}

/** Plain-text version for the download button and the PDF. */
export function reportToText(r, L = {}) {
  const sec = (h, v) => (Array.isArray(v) ? (v.length ? `${h}:\n${v.map(x => `- ${x}`).join('\n')}` : '') : v ? `${h}: ${v}` : '');
  return [
    sec(L.problem || 'WHAT WE FOUND', `${r.problem} (${r.problem_type}; certainty: ${r.certainty}; risk: ${r.severity})`),
    sec(L.what_we_see || 'WHAT IS HAPPENING', r.what_we_see),
    sec(L.do_today || 'WHAT TO DO TODAY', r.do_today),
    sec(L.treatment_organic || 'ORGANIC / BIOLOGICAL OPTION', r.treatment_organic),
    sec(L.treatment_chemical || 'CHEMICAL OPTION', r.treatment_chemical),
    sec(L.spray_timing || 'WHEN TO SPRAY', r.spray_timing),
    sec(L.weather_effect || 'WEATHER THIS WEEK', r.weather_effect),
    sec(L.check_to_confirm || 'CHECK TO CONFIRM', r.check_to_confirm),
    sec(L.other_possibilities || 'COULD ALSO BE', r.other_possibilities),
    sec(L.prevention || 'PREVENTION', r.prevention),
    sec(L.call_expert_if || 'TAKE A SAMPLE TO THE KVK IF', r.call_expert_if),
    sec(L.outlook || 'NEXT 2-4 WEEKS', r.outlook),
  ].filter(Boolean).join('\n\n');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (rateLimited(req, 10)) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });

  let b;
  try { b = await readBody(req); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }

  const crop = clean(b.crop, 60);
  const stage = clean(b.stage, 60);
  const state = clean(b.state, 60);
  const place = clean(b.place, 80);
  const symptoms = String(b.symptoms || '').trim().slice(0, 1500);
  const language = LANG[b.language] ? b.language : 'en';
  if (!crop || !symptoms) return res.status(400).json({ error: 'Crop and symptoms are required' });

  let image;
  try { image = readImage(b.image_b64, b.image_mime); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }

  // ── location + weather (best effort: the report still works without it) ──
  let location = null, weather = null, weatherNote = '';
  try {
    if (Number.isFinite(+b.lat) && Number.isFinite(+b.lon) && b.lat !== null && b.lat !== '') {
      location = { name: place || 'Your location', district: '', state, lat: +b.lat, lon: +b.lon };
    } else if (place) {
      location = await geocode(place, state);
    } else if (state) {
      location = await geocode(state, state);
    }
    if (location) weather = await forecast(location.lat, location.lon);
    else weatherNote = 'Location not found, so no forecast was used.';
  } catch (e) {
    weatherNote = 'Weather service unreachable, so no forecast was used.';
    console.warn('[triage] weather failed:', e.message);
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const userMsg = [
    `Today: ${today}`,
    `Crop: ${crop}`,
    `Growth stage: ${stage || 'not given'}`,
    `Location: ${[place, location?.district, state || location?.state].filter(Boolean).join(', ') || 'not given'}`,
    `Symptoms (farmer's words): ${symptoms}`,
    image ? 'A photo of the affected plant is attached.' : 'No photo.',
    weather ? weatherForPrompt(weather) : `Weather: ${weatherNote || 'not available'}`,
  ].join('\n');

  try {
    const r = await callLLM({
      system: systemPrompt(language),
      messages: [{ role: 'user', content: userMsg }],
      image,
      prefer: b.llm,
      json: true,
      maxTokens: 1800,
    });
    const report = normaliseReport(parseJSON(r.text));
    if (image && !r.sawImage) report.warnings.push('The AI engine that answered could not read the photo, so this report uses your description only.');
    if (weatherNote) report.warnings.push(weatherNote);
    return res.status(200).json({
      report,
      text: reportToText(report),
      weather,
      location,
      engine: { provider: r.provider, label: r.label, model: r.model, fallback: r.fallback, saw_image: r.sawImage },
      generated_at: new Date().toISOString(),
    });
  } catch (e) {
    // Still return the weather so the app can show it next to its offline report.
    return res.status(e.status || 502).json({ error: e.message, details: e.details, weather, location });
  }
}
