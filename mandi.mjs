// api/mandi.mjs — live mandi prices from Agmarknet via data.gov.in
// GET /api/mandi?state=Maharashtra&district=Latur&commodity=Soybean
// → { live:true, rows:[{commodity,variety,market,district,state,min,max,modal,date}], source, fetched_at }
// → { live:false, reason } when no key is set or the service fails (the app then shows labelled sample prices)
//
// Env:  DATA_GOV_IN_API_KEY  (free: data.gov.in → sign up → My Account → API key)
//       MANDI_RESOURCE_ID    (default: "Current Daily Price of Various Commodities from Various Markets (Mandi)")
import { getJSON, clean } from './_llm.mjs';

const DEFAULT_RESOURCE = '9ef84268-d588-465a-a308-a864a43d0070';
const ALIASES = {
  soybean: 'soyabean', rice: 'paddy', paddy: 'paddy', chili: 'chilli', chilli: 'chilli',
  tur: 'arhar', 'pigeon pea': 'arhar', gram: 'bengal gram', chana: 'bengal gram', groundnut: 'groundnut',
  mustard: 'mustard', maize: 'maize', wheat: 'wheat', cotton: 'cotton', onion: 'onion', tomato: 'tomato',
  potato: 'potato', sugarcane: 'sugarcane', jowar: 'jowar', bajra: 'bajra',
};

const cache = new Map();

const num = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
function normRow(rec) {
  const r = {};
  for (const [k, v] of Object.entries(rec)) r[k.toLowerCase()] = v;
  return {
    state: r.state || '',
    district: r.district || '',
    market: r.market || '',
    commodity: r.commodity || '',
    variety: r.variety || '',
    date: r.arrival_date || '',
    min: num(r.min_price),
    max: num(r.max_price),
    modal: num(r.modal_price),
  };
}

async function fetchState(key, resource, state) {
  const base = `https://api.data.gov.in/resource/${resource}?api-key=${encodeURIComponent(key)}&format=json&limit=1000`;
  const attempts = state
    ? [`${base}&filters[state.keyword]=${encodeURIComponent(state)}`, `${base}&filters[state]=${encodeURIComponent(state)}`, base]
    : [base];
  let lastErr;
  for (const url of attempts) {
    try {
      const r = await getJSON(url, 12_000);
      const rows = (r.records || []).map(normRow);
      const inState = state ? rows.filter(x => x.state.toLowerCase() === state.toLowerCase()) : rows;
      if (inState.length) return inState;
    } catch (e) { lastErr = e; }
  }
  if (lastErr) throw lastErr;
  return [];
}

export function filterRows(rows, { district, commodity }) {
  let out = rows;
  const c = commodity ? (ALIASES[commodity.toLowerCase()] || commodity.toLowerCase()) : '';
  if (c) out = out.filter(x => x.commodity.toLowerCase().includes(c));
  if (district) {
    const inDistrict = out.filter(x => x.district.toLowerCase().includes(district.toLowerCase())
      || x.market.toLowerCase().includes(district.toLowerCase()));
    if (inDistrict.length) return { rows: inDistrict, scope: 'district' };
  }
  return { rows: out, scope: 'state' };
}

export default async function handler(req, res) {
  const key = process.env.DATA_GOV_IN_API_KEY;
  if (!key) return res.status(200).json({ live: false, reason: 'No data.gov.in API key on the server yet' });

  const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const state = clean(q.state, 60);
  const district = clean(q.district, 60);
  const commodity = clean(q.commodity, 60);
  const resource = process.env.MANDI_RESOURCE_ID || DEFAULT_RESOURCE;

  try {
    const ck = `${resource}|${state}`.toLowerCase();
    let hit = cache.get(ck);
    if (!hit || Date.now() - hit.t > 30 * 60e3) {
      hit = { t: Date.now(), rows: await fetchState(key, resource, state) };
      cache.set(ck, hit);
    }
    const { rows, scope } = filterRows(hit.rows, { district, commodity });
    rows.sort((a, b) => (b.modal || 0) - (a.modal || 0));
    res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
    return res.status(200).json({
      live: true,
      scope,                       // 'district' if rows match the district, else whole state
      rows: rows.slice(0, 40),
      source: 'Agmarknet via data.gov.in',
      fetched_at: new Date(hit.t).toISOString(),
    });
  } catch (e) {
    console.warn('[mandi] failed:', e.message);
    return res.status(200).json({ live: false, reason: 'Mandi price service unreachable right now' });
  }
}
