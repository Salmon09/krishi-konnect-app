// api/mandi.mjs — live mandi prices from Agmarknet via data.gov.in
// GET /api/mandi?state=Maharashtra&district=Latur&commodity=Soybean
// → { live:true, scope:'district'|'state', rows:[{commodity,variety,market,district,state,min,max,modal,date}], source, fetched_at }
// → { live:false, reason } if the service is unreachable (the app then shows labelled sample prices)
//
// Key: DATA_GOV_IN_API_KEY if set (higher limits). Otherwise the public sample key that data.gov.in
// shows on its API pages for anyone to try the API; it returns at most 10 rows per request,
// so we filter on the server (state, district, commodity) and page through the results.
import { getJSON, clean } from './_llm.mjs';

const RESOURCE = process.env.MANDI_RESOURCE_ID || '9ef84268-d588-465a-a308-a864a43d0070';
const PUBLIC_SAMPLE_KEY = '579b464db66ec23bdd000001cdd3946e44ce4aad7209ff7b23ac571b';
const MAX_PAGES = 6;

// App crop name → Agmarknet commodity name(s). The API needs the exact name; we also match loosely.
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

const cache = new Map();
const num = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };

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

/** One filtered query, paged. Returns [] when nothing matches. */
async function query(key, filters) {
  const qs = Object.entries(filters).filter(([, v]) => v)
    .map(([k, v]) => `filters[${k}]=${encodeURIComponent(v)}`).join('&');
  const base = `https://api.data.gov.in/resource/${RESOURCE}?api-key=${encodeURIComponent(key)}&format=json&${qs}`;
  const rows = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await getJSON(`${base}&limit=100&offset=${offset}`, 12_000);
    const recs = r.records || [];
    rows.push(...recs.map(normRow));
    const total = Number(r.total) || 0;
    offset += recs.length;
    if (!recs.length || offset >= total) break;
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

/** Most specific first: district + crop → district (any crop) → state + crop → state. */
async function findRows(key, state, district, crop) {
  const names = crop ? (COMMODITY[crop.toLowerCase()] || [crop]) : [null];
  if (district) {
    for (const name of names) {
      const rows = await query(key, { 'state.keyword': state, district, commodity: name });
      if (rows.length) return { rows, scope: 'district' };
    }
    const any = (await query(key, { 'state.keyword': state, district })).filter(r => matchesCrop(r, crop));
    if (any.length) return { rows: any, scope: 'district' };
  }
  for (const name of names) {
    const rows = await query(key, { 'state.keyword': state, commodity: name });
    if (rows.length) return { rows, scope: 'state' };
  }
  if (!crop) return { rows: await query(key, { 'state.keyword': state }), scope: 'state' };
  return { rows: [], scope: 'state' };
}

export default async function handler(req, res) {
  const key = process.env.DATA_GOV_IN_API_KEY || PUBLIC_SAMPLE_KEY;
  const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const state = clean(q.state, 60) || 'Maharashtra';
  const district = clean(q.district, 60);
  const crop = clean(q.commodity, 60);

  const ck = `${state}|${district}|${crop}`.toLowerCase();
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < 30 * 60e3) return send(res, hit);

  try {
    const { rows, scope } = await findRows(key, state, district, crop);
    rows.sort((a, b) => (b.modal || 0) - (a.modal || 0));
    const entry = { t: Date.now(), rows: rows.slice(0, 40), scope };
    cache.set(ck, entry);
    if (cache.size > 300) cache.clear();
    return send(res, entry);
  } catch (e) {
    console.warn('[mandi] failed:', e.message);
    return res.status(200).json({ live: false, reason: 'Mandi price service unreachable right now' });
  }
}

function send(res, entry) {
  res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
  return res.status(200).json({
    live: true,
    scope: entry.scope,
    rows: entry.rows,
    source: 'Agmarknet via data.gov.in',
    fetched_at: new Date(entry.t).toISOString(),
  });
}
