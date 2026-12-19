// api/mandi.mjs — live mandi prices from Agmarknet via data.gov.in
// GET /api/mandi?state=Maharashtra&district=Latur&commodity=Soybean
// → { live:true, scope:'district'|'state', rows:[...], district_resolved, stale, source, fetched_at }
// → { live:false, reason } if nothing could be fetched and nothing is cached
//
// Key: DATA_GOV_IN_API_KEY if set. Otherwise the public sample key that data.gov.in shows on its API
// pages. That key is shared by many people, returns 10 rows per request and is often rate-limited
// (HTTP 429), so this route makes as few calls as possible:
//   - one paged query per (state, crop); the district is filtered here, not on data.gov.in
//   - a typed place like "Udgir" is mapped to its district ("Latur") with the free geocoder
//   - results are cached 6 h in memory and on Vercel's CDN; if data.gov.in refuses, the last good
//     result (up to 48 h old) is returned and marked stale
import { getJSON, clean } from './_llm.mjs';
import { geocode } from './_weather.mjs';

const RESOURCE = process.env.MANDI_RESOURCE_ID || '9ef84268-d588-465a-a308-a864a43d0070';
const PUBLIC_SAMPLE_KEY = '579b464db66ec23bdd000001cdd3946e44ce4aad7209ff7b23ac571b';
const FRESH_MS = 6 * 3600e3;
const STALE_MS = 48 * 3600e3;

export const COMMODITY = {
  soybean: ['Soyabean'], soyabean: ['Soyabean'],
  tomato: ['Tomato'], onion: ['Onion'], potato: ['Potato'], wheat: ['Wheat'], maize: ['Maize'],
  cotton: ['Cotton'], groundnut: ['Groundnut'], mustard: ['Mustard'], sugarcane: ['Sugarcane'],
  rice: ['Paddy(Dhan)(Common)', 'Rice'], paddy: ['Paddy(Dhan)(Common)'],
  chili: ['Green Chilli', 'Dry Chillies'], chilli: ['Green Chilli', 'Dry Chillies'],
  tur: ['Red gram/Arhar/Tur(whole)', 'Arhar (Tur/Red Gram)(Whole)'],
  gram: ['Bengal Gram(Gram)(Whole)'], chana: ['Bengal Gram(Gram)(Whole)'],
  jowar: ['Jowar(Sorghum)'], bajra: ['Bajra(Pearl Millet/Cumbu)'],
};

const cache = new Map(); // `${state}|${crop}` -> { t, rows }
const num = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function normRow(rec) {
  const r = {};
  for (const [k, v] of Object.entries(rec)) r[k.toLowerCase()] = v;
  return {
    state: String(r.state || '').trim(),
    district: String(r.district || '').trim(),
    market: String(r.market || '').replace(/\s+/g, ' ').trim(),
    commodity: String(r.commodity || '').trim(),
    variety: String(r.variety || '').trim(),
    date: r.arrival_date || '',
    min: num(r.min_price),
    max: num(r.max_price),
    modal: num(r.modal_price),
  };
}

async function getPage(url) {
  try { return await getJSON(url, 12_000); }
  catch (e) {
    if (/429/.test(e.message)) { await sleep(1500); return getJSON(url, 12_000); } // one polite retry
    throw e;
  }
}

/** One filtered, paged query (max 8 pages). */
async function query(key, filters, maxPages = 8) {
  const qs = Object.entries(filters).filter(([, v]) => v)
    .map(([k, v]) => `filters[${k}]=${encodeURIComponent(v)}`).join('&');
  const base = `https://api.data.gov.in/resource/${RESOURCE}?api-key=${encodeURIComponent(key)}&format=json&${qs}`;
  const rows = [];
  let offset = 0;
  for (let page = 0; page < maxPages; page++) {
    const r = await getPage(`${base}&limit=100&offset=${offset}`);
    const recs = r.records || [];
    rows.push(...recs.map(normRow));
    offset += recs.length;
    if (!recs.length || offset >= (Number(r.total) || 0)) break;
  }
  return rows;
}

export function matchesCrop(row, crop) {
  if (!crop) return true;
  const c = crop.toLowerCase();
  const names = (COMMODITY[c] || [crop]).map(x => x.toLowerCase());
  const com = row.commodity.toLowerCase();
  return names.some(n => com === n || com.includes(n.split('(')[0].trim())) || com.includes(c);
}

/** All rows for a state (+ crop), cached. Returns { rows, t, stale }. */
async function stateRows(key, state, crop) {
  const ck = `${state}|${crop}`.toLowerCase();
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < FRESH_MS) return { ...hit, stale: false };
  try {
    let rows = [];
    if (crop) {
      for (const name of (COMMODITY[crop.toLowerCase()] || [crop])) {
        rows = await query(key, { 'state.keyword': state, commodity: name });
        if (rows.length) break;
      }
    } else {
      rows = await query(key, { 'state.keyword': state }, 3);
    }
    const entry = { t: Date.now(), rows };
    cache.set(ck, entry);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return { ...entry, stale: false };
  } catch (e) {
    if (hit && Date.now() - hit.t < STALE_MS) return { ...hit, stale: true };
    throw e;
  }
}

/** "Udgir" → "Latur" (district), using the free geocoder. */
async function resolveDistrict(text, state) {
  if (!text) return '';
  try {
    const g = await geocode(text, state);
    return g?.district ? g.district.replace(/\s+district$/i, '') : '';
  } catch (_) { return ''; }
}

/**
 * Prices for a crop near a place. Shared by GET /api/mandi and the agent's get_mandi_prices tool.
 * @returns {Promise<{live:boolean, scope?:string, district_resolved?:string, stale?:boolean, rows?:object[], fetched_at?:string, reason?:string}>}
 */
export async function fetchMandi({ state = 'Maharashtra', district = '', crop = '' } = {}) {
  const key = process.env.DATA_GOV_IN_API_KEY || PUBLIC_SAMPLE_KEY;
  state = clean(state, 60) || 'Maharashtra';
  district = clean(district, 60);
  crop = clean(crop, 60);
  let data;
  try { data = await stateRows(key, state, crop); }
  catch (e) {
    console.warn('[mandi] failed:', e.message);
    return {
      live: false,
      reason: /429/.test(e.message) ? 'The free price service is busy right now. Try again in a few minutes.' : 'Mandi price service unreachable right now',
    };
  }
  let rows = data.rows.filter(r => matchesCrop(r, crop));
  let scope = 'state', resolved = '';
  if (district) {
    const d = district.toLowerCase();
    const byText = rows.filter(r => r.district.toLowerCase().includes(d) || r.market.toLowerCase().includes(d));
    if (byText.length) { rows = byText; scope = 'district'; resolved = byText[0].district; }
    else {
      resolved = await resolveDistrict(district, state);
      const r2 = resolved ? rows.filter(r => r.district.toLowerCase() === resolved.toLowerCase()) : [];
      if (r2.length) { rows = r2; scope = 'district'; }
    }
  }
  rows = rows.slice().sort((a, b) => (b.modal || 0) - (a.modal || 0)).slice(0, 60);
  return { live: true, scope, district_resolved: resolved, stale: data.stale, rows, fetched_at: new Date(data.t).toISOString() };
}

export default async function handler(req, res) {
  const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const r = await fetchMandi({ state: q.state, district: q.district, crop: q.commodity });
  if (!r.live) { res.setHeader('Cache-Control', 'no-store'); return res.status(200).json(r); }
  res.setHeader('Cache-Control', r.stale ? 'no-store' : 's-maxage=21600, stale-while-revalidate=86400');
  return res.status(200).json({ ...r, source: 'Agmarknet via data.gov.in' });
}
