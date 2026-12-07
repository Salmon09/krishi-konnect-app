// api/_weather.mjs — live weather from Open-Meteo (free, no API key; data CC BY 4.0, attribution shown in the app)
import { getJSON } from './_llm.mjs';

const cache = new Map(); // key -> {t, v}
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = fn().catch(e => { cache.delete(key); throw e; });
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 500) cache.clear();
  return v;
}

/**
 * Find a place in India. Accepts "Udgir", "Udgir, Latur" or "Udgir, Latur, Maharashtra".
 * The geocoder only understands single names, so we try each comma-separated part in turn
 * (most specific first) and prefer a result whose district/state matches the other parts or the state.
 */
export function geocode(place, state = '') {
  const key = `geo:${place}|${state}`.toLowerCase();
  return cached(key, 7 * 864e5, async () => {
    const parts = String(place).split(/[,;/]+/).map(s => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const hints = [...parts.slice(1), state].map(s => s.toLowerCase()).filter(Boolean);
    const st = state.toLowerCase();
    for (const name of parts) {
      const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json&countryCode=IN`;
      const r = await getJSON(url);
      const results = r.results || [];
      if (!results.length) continue;
      const text = x => `${x.admin2 || ''} ${x.admin3 || ''} ${x.admin1 || ''}`.toLowerCase();
      const best = results.find(x => hints.length && hints.every(h => text(x).includes(h)))
        || results.find(x => hints.some(h => text(x).includes(h)))
        || (st && results.find(x => (x.admin1 || '').toLowerCase().includes(st)))
        || (st ? null : results[0]);
      if (!best) continue;
      return {
        name: best.name,
        district: best.admin2 || '',
        state: best.admin1 || '',
        lat: best.latitude,
        lon: best.longitude,
      };
    }
    return null;
  });
}

/**
 * 7-day forecast summarised for farm decisions.
 * Spray-OK day: rain chance < 40 %, rain < 2 mm, max wind < 15 km/h.
 * Humid day: mean relative humidity >= 80 % (most fungal diseases spread faster).
 */
export function forecast(lat, lon) {
  const key = `wx:${(+lat).toFixed(2)},${(+lon).toFixed(2)}`;
  return cached(key, 30 * 60e3, async () => {
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${lat}&longitude=${lon}&timezone=Asia%2FKolkata&forecast_days=7`
      + '&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m'
      + '&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max'
      + '&hourly=relative_humidity_2m';
    const r = await getJSON(url);
    const d = r.daily || {};
    const hum = r.hourly?.relative_humidity_2m || [];
    const days = (d.time || []).map((date, i) => {
      const slice = hum.slice(i * 24, i * 24 + 24).filter(v => v != null);
      const rh = slice.length ? Math.round(slice.reduce((a, b) => a + b, 0) / slice.length) : null;
      const rainMm = d.precipitation_sum?.[i] ?? 0;
      const rainPct = d.precipitation_probability_max?.[i] ?? 0;
      const wind = d.wind_speed_10m_max?.[i] ?? 0;
      return {
        date,
        tmax: d.temperature_2m_max?.[i],
        tmin: d.temperature_2m_min?.[i],
        rain_mm: rainMm,
        rain_pct: rainPct,
        wind_kmh: wind,
        rh_mean: rh,
        spray_ok: rainPct < 40 && rainMm < 2 && wind < 15,
        humid: rh != null && rh >= 80,
      };
    });
    return {
      current: r.current ? {
        temp: r.current.temperature_2m,
        rh: r.current.relative_humidity_2m,
        rain_mm: r.current.precipitation,
        wind_kmh: r.current.wind_speed_10m,
      } : null,
      days,
      summary: {
        rain_days: days.filter(x => x.rain_mm >= 2.5).length,
        total_rain_mm: +days.reduce((a, x) => a + (x.rain_mm || 0), 0).toFixed(1),
        humid_days: days.filter(x => x.humid).length,
        spray_days: days.filter(x => x.spray_ok).map(x => x.date),
        tmax: Math.max(...days.map(x => x.tmax ?? -99)),
        tmin: Math.min(...days.map(x => x.tmin ?? 99)),
      },
      source: 'Open-Meteo',
    };
  });
}

/** Compact text for the LLM prompt. */
export function weatherForPrompt(wx) {
  if (!wx) return 'Weather: not available.';
  const lines = wx.days.map(x =>
    `${x.date}: ${x.tmin}-${x.tmax}°C, rain ${x.rain_mm} mm (${x.rain_pct}% chance), humidity ${x.rh_mean ?? '?'}%, wind ${x.wind_kmh} km/h${x.spray_ok ? ', OK to spray' : ''}`);
  return `7-day forecast (Open-Meteo):\n${lines.join('\n')}\nSummary: ${wx.summary.rain_days} rainy days, ${wx.summary.total_rain_mm} mm total, ${wx.summary.humid_days} humid days (>=80% RH).`;
}
