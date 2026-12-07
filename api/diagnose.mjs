// api/diagnose.mjs — Agronomist tab "Run Full AI Diagnosis"
// POST /api/diagnose
//   { crop, stage, state, place, lat?, lon?, area_acres?, symptoms, image_b64?, image_mime?, farmer_language?: 'en'|'hi'|'mr', llm? }
// → { result, weather, location, engine, steps:[{name,status,ms,detail}], generated_at }
//
// Every step reported back is a step that really ran, with its real duration.
import { callLLM, parseJSON, rateLimited, readBody, readImage, clean } from './_llm.mjs';
import { geocode, forecast, weatherForPrompt } from './_weather.mjs';
import { BANNED } from './triage.mjs';

const FARMER_LANG = { en: 'simple English', hi: 'simple Hindi (Devanagari)', mr: 'simple Marathi (Devanagari)' };
const CAUSE_TYPES = ['fungal', 'bacterial', 'viral', 'oomycete', 'insect pest', 'mite', 'nematode',
  'nutrient deficiency', 'water stress', 'chemical injury', 'weather damage', 'unclear'];

const SCHEMA = `{
  "diagnosis": "most likely cause: common name and scientific name",
  "cause_type": "${CAUSE_TYPES.join(' | ')}",
  "certainty": "low | medium | high",
  "certainty_reason": "1-2 sentences: what supports it and what is missing",
  "severity": "low | medium | high",
  "image_assessment": { "quality": "good | fair | poor | not a plant | no image", "observations": ["only what is actually visible in the photo"] },
  "key_evidence": ["symptoms or photo features that support the diagnosis"],
  "differential": [ { "name": "other possible cause", "why_less_likely": "short reason" } ],
  "field_checks": ["checks that would confirm or rule out the diagnosis"],
  "lab_test": "lab test to request if certainty is not high, else empty string",
  "cultural_control": ["sanitation, irrigation, spacing, rotation steps"],
  "biological_control": ["product, dose, interval"],
  "chemical_control": ["generic name + formulation, dose per litre, interval, pre-harvest interval, FRAC/IRAC group"],
  "spray_window": "which forecast dates are suitable for spraying and which to avoid",
  "weather_risk": "how the 7-day forecast affects spread",
  "farmer_advisory": "3-4 sentences for the farmer",
  "agronomist_notes": "technical notes: resistance management, MRL/PHI, monitoring",
  "escalate_if": "when to send a sample to a plant clinic, KVK or SAU"
}`;

function systemPrompt(farmerLang) {
  return `You are a plant-pathology assistant supporting an agronomist who reviews crop cases from Indian smallholder farmers.
You receive the case details, the real 7-day forecast for the field location, and sometimes a photo.

Rules:
- Be accurate and honest about uncertainty. Never invent lab results or percentages.
- If a photo is attached, describe only what is visible. If it is blurry, too far, or not a plant, set image_assessment.quality accordingly and rely on the description.
- certainty is "high" only when the photo and description are both very characteristic; from a description alone it is at most "medium".
- Give at least one realistic differential unless the case is unambiguous.
- Do not recommend fungicides for bacterial, viral, nutrient or water problems. For viral diseases manage the vector.
- Chemical items must be registered for that crop in India, with dose per litre, interval, pre-harvest interval and FRAC/IRAC group. Never mention: ${BANNED.join(', ')}.
- Use the forecast dates for the spray window.
- Write farmer_advisory in ${FARMER_LANG[farmerLang] || FARMER_LANG.en}; everything else in English.
- Reply with ONLY one JSON object in exactly this shape, no markdown:
${SCHEMA}`;
}

const asText = (v, n = 600) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const asList = (v, max = 5, n = 300) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [])
  .map(x => (typeof x === 'string' ? x : x && typeof x === 'object' ? Object.values(x).join(' — ') : String(x)))
  .map(x => asText(x, n)).filter(Boolean).slice(0, max);
const oneOf = (v, allowed, dflt) => {
  const s = String(v ?? '').toLowerCase().trim();
  return allowed.includes(s) ? s : dflt;
};

export function normaliseDiagnosis(raw, hasImage) {
  const ia = raw.image_assessment && typeof raw.image_assessment === 'object' ? raw.image_assessment : {};
  const r = {
    diagnosis: asText(raw.diagnosis, 160) || 'Unclear — needs field confirmation',
    cause_type: oneOf(raw.cause_type, CAUSE_TYPES, 'unclear'),
    certainty: oneOf(raw.certainty, ['low', 'medium', 'high'], 'low'),
    certainty_reason: asText(raw.certainty_reason, 400),
    severity: oneOf(raw.severity, ['low', 'medium', 'high'], 'medium'),
    image_assessment: {
      quality: hasImage ? oneOf(ia.quality, ['good', 'fair', 'poor', 'not a plant'], 'fair') : 'no image',
      observations: hasImage ? asList(ia.observations, 5, 200) : [],
    },
    key_evidence: asList(raw.key_evidence, 5, 200),
    differential: (Array.isArray(raw.differential) ? raw.differential : []).slice(0, 3).map(d =>
      (typeof d === 'string' ? { name: asText(d, 120), why_less_likely: '' }
        : { name: asText(d?.name, 120), why_less_likely: asText(d?.why_less_likely, 200) })).filter(d => d.name),
    field_checks: asList(raw.field_checks, 4),
    lab_test: asText(raw.lab_test, 250),
    cultural_control: asList(raw.cultural_control, 4),
    biological_control: asList(raw.biological_control, 3),
    chemical_control: asList(raw.chemical_control, 3),
    spray_window: asText(raw.spray_window, 400),
    weather_risk: asText(raw.weather_risk, 400),
    farmer_advisory: asText(raw.farmer_advisory, 800),
    agronomist_notes: asText(raw.agronomist_notes, 800),
    escalate_if: asText(raw.escalate_if, 300),
    warnings: [],
  };
  // A description-only case cannot be "high" certainty.
  if (!hasImage && r.certainty === 'high') {
    r.certainty = 'medium';
    r.warnings.push('Certainty capped at medium because no photo was provided.');
  }
  if (hasImage && ['poor', 'not a plant'].includes(r.image_assessment.quality) && r.certainty === 'high') r.certainty = 'medium';

  const banned = s => BANNED.find(b => new RegExp(`\\b${b}\\b`, 'i').test(s));
  for (const f of ['chemical_control', 'biological_control', 'cultural_control']) {
    r[f] = r[f].filter(item => {
      const hit = banned(item);
      if (hit) r.warnings.push(`Removed a suggestion containing ${hit}, which is banned or restricted in India.`);
      return !hit;
    });
  }
  return r;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (rateLimited(req, 8)) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });

  let b;
  try { b = await readBody(req); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }

  const crop = clean(b.crop || b.crop_type, 60);
  const stage = clean(b.stage || b.crop_stage, 60);
  const state = clean(b.state || b.region, 60);
  const place = clean(b.place, 80);
  const area = Number(b.area_acres) > 0 ? Math.min(Number(b.area_acres), 10000) : null;
  const symptoms = String(b.symptoms || '').trim().slice(0, 2000);
  const farmerLang = FARMER_LANG[b.farmer_language] ? b.farmer_language : 'en';
  if (!crop || !symptoms) return res.status(400).json({ error: 'Crop and symptoms are required' });

  const steps = [];
  const step = async (name, fn) => {
    const t = Date.now();
    try {
      const detail = await fn();
      steps.push({ name, status: 'done', ms: Date.now() - t, detail: detail || '' });
      return true;
    } catch (e) {
      steps.push({ name, status: 'failed', ms: Date.now() - t, detail: e.message });
      return false;
    }
  };

  // 1. photo
  let image = null;
  try { image = readImage(b.image_b64 || b.image_base64, b.image_mime); }
  catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  steps.push({ name: 'Photo received', status: image ? 'done' : 'skipped', ms: 0, detail: image ? `${Math.round(image.b64.length * 0.75 / 1024)} KB` : 'No photo attached' });

  // 2. location + weather
  let location = null, weather = null;
  await step('Location & 7-day weather', async () => {
    if (Number.isFinite(+b.lat) && Number.isFinite(+b.lon) && b.lat !== null && b.lat !== '') {
      location = { name: place || 'Field location', district: '', state, lat: +b.lat, lon: +b.lon };
    } else if (place || state) {
      location = await geocode(place || state, state);
    }
    if (!location) throw new Error('Location not found');
    weather = await forecast(location.lat, location.lon);
    return [location.name, location.district, location.state].filter(Boolean).join(', ');
  });

  // 3. AI diagnosis
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const userMsg = [
    `Today: ${today}`,
    `Crop: ${crop}`,
    `Growth stage: ${stage || 'not given'}`,
    `Location: ${[place, location?.district, state || location?.state].filter(Boolean).join(', ') || 'not given'}`,
    `Affected area: ${area ? area + ' acres' : 'not given'}`,
    `Field observations: ${symptoms}`,
    image ? 'A field photo is attached.' : 'No photo.',
    weather ? weatherForPrompt(weather) : 'Weather: not available.',
  ].join('\n');

  let llm = null, result = null;
  const ok = await step('AI diagnosis', async () => {
    llm = await callLLM({
      system: systemPrompt(farmerLang),
      messages: [{ role: 'user', content: userMsg }],
      image, prefer: b.llm, json: true, maxTokens: 2200,
    });
    result = normaliseDiagnosis(parseJSON(llm.text), !!(image && llm.sawImage));
    return `${llm.label} (${llm.model})${llm.fallback ? ' — fallback engine' : ''}${image ? (llm.sawImage ? ' · photo analysed' : ' · photo NOT analysed') : ''}`;
  });
  if (!ok) {
    return res.status(502).json({ error: 'AI engines are unreachable right now', steps, weather, location });
  }
  if (image && !llm.sawImage) result.warnings.push('The AI engine that answered could not read the photo; this diagnosis uses the description only.');

  // 4. safety check (already applied in normaliseDiagnosis; reported as its own step)
  const removed = result.warnings.filter(w => w.startsWith('Removed')).length;
  steps.push({ name: 'Banned-pesticide check', status: 'done', ms: 0, detail: removed ? `${removed} suggestion(s) removed` : 'No banned products found' });

  return res.status(200).json({
    result,
    weather,
    location,
    engine: { provider: llm.provider, label: llm.label, model: llm.model, fallback: llm.fallback, saw_image: llm.sawImage },
    steps,
    generated_at: new Date().toISOString(),
  });
}
