/* farmer.js — Farmer tab upgrade for KrishiKonnect.
 * Load AFTER the main inline script (just before </body>):  <script src="farmer.js"></script>
 *
 * What it changes:
 *  - "Get My Farm Report" calls /api/triage (LLM + live 7-day weather for the farmer's place)
 *  - adds Village/Taluka/District + "use my location", report language (EN/हिं/मरा), optional leaf photo
 *  - shows a 7-day weather strip with safe spray days
 *  - honest offline report (clearly labelled) when the server is unreachable
 *  - removes the made-up 14-day recovery chart
 *  - replaces the inflated header claims with what the tab actually does
 *  - mandi table: live Agmarknet prices via /api/mandi, otherwise labelled "Sample prices"
 *  - print / PDF and download use the new report
 */
(function () {
  'use strict';

  // ── helpers ─────────────────────────────────────────────
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = m => (window.showToast ? window.showToast(m) : console.log(m));
  const el = (tag, attrs = {}, html = '') => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (html) e.innerHTML = html;
    return e;
  };

  const STATES = ['Andhra Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Gujarat', 'Haryana', 'Himachal Pradesh',
    'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Odisha', 'Punjab', 'Rajasthan',
    'Tamil Nadu', 'Telangana', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];

  const L = {
    en: {
      problem: 'What we found', what_we_see: 'What is happening', do_today: 'What to do today',
      treatment_organic: 'Organic / biological option', treatment_chemical: 'Chemical option (only if needed)',
      spray_timing: 'When to spray', weather_effect: 'Weather this week', check_to_confirm: 'Check these to confirm',
      other_possibilities: 'It could also be', prevention: 'Prevention', call_expert_if: 'Take a sample to your KVK if',
      outlook: 'Next 2–4 weeks', certainty: 'Certainty', risk: 'Risk', low: 'Low', medium: 'Medium', high: 'High',
      weather: '7-day weather', sprayOk: 'OK to spray', noSpray: 'Avoid spraying',
    },
    hi: {
      problem: 'हमें क्या मिला', what_we_see: 'क्या हो रहा है', do_today: 'आज क्या करें',
      treatment_organic: 'जैविक उपाय', treatment_chemical: 'रासायनिक उपाय (ज़रूरत हो तभी)',
      spray_timing: 'छिड़काव कब करें', weather_effect: 'इस हफ़्ते का मौसम', check_to_confirm: 'पक्का करने के लिए जाँचें',
      other_possibilities: 'यह भी हो सकता है', prevention: 'रोकथाम', call_expert_if: 'KVK को नमूना दिखाएँ अगर',
      outlook: 'अगले 2–4 हफ़्ते', certainty: 'निश्चितता', risk: 'जोखिम', low: 'कम', medium: 'मध्यम', high: 'ज़्यादा',
      weather: '7 दिन का मौसम', sprayOk: 'छिड़काव ठीक', noSpray: 'छिड़काव न करें',
    },
    mr: {
      problem: 'आम्हाला काय आढळले', what_we_see: 'काय होत आहे', do_today: 'आज काय करावे',
      treatment_organic: 'सेंद्रिय / जैविक उपाय', treatment_chemical: 'रासायनिक उपाय (गरज असेल तरच)',
      spray_timing: 'फवारणी कधी करावी', weather_effect: 'या आठवड्याचे हवामान', check_to_confirm: 'खात्री करण्यासाठी तपासा',
      other_possibilities: 'हेही असू शकते', prevention: 'प्रतिबंध', call_expert_if: 'KVK ला नमुना दाखवा जर',
      outlook: 'पुढील 2–4 आठवडे', certainty: 'खात्री', risk: 'धोका', low: 'कमी', medium: 'मध्यम', high: 'जास्त',
      weather: '7 दिवसांचे हवामान', sprayOk: 'फवारणी ठीक', noSpray: 'फवारणी टाळा',
    },
  };
  const SECTION_ORDER = ['what_we_see', 'do_today', 'treatment_organic', 'treatment_chemical', 'spray_timing',
    'weather_effect', 'check_to_confirm', 'other_possibilities', 'prevention', 'call_expert_if', 'outlook'];

  const S = { coords: null, photo: null, lastWeather: null };

  // The main script declares `let lastTriageData` at top level. That binding is shared by all
  // classic scripts but is NOT window.lastTriageData, so assign it by name (download/PDF read it).
  /* global lastTriageData:writable */
  function setLast(v) {
    try { lastTriageData = v; } catch (_) { window.lastTriageData = v; }
  }
  function getLast() {
    try { return lastTriageData; } catch (_) { return window.lastTriageData; }
  }

  // ── 1. honest header ────────────────────────────────────
  function fixHeader() {
    const panel = $('panel-farmer');
    if (!panel) return;
    const hero = panel.querySelector('.hero');
    if (hero) {
      hero.querySelector('.hero-eyebrow').innerHTML = '<span class="pulse"></span> Farm Advisory — India';
      hero.querySelector('h1').innerHTML = 'Describe the problem,<br>get a clear plan';
      hero.querySelector('p').textContent = 'Tell us your crop, your village or taluka and what you see. KrishiKonnect checks the live 7-day weather for your area and gives a simple report in English, Hindi or Marathi: the likely problem, how sure it is, what to do today and when it is safe to spray.';
    }
    const reportDesc = $('triage-result-card')?.querySelector('.card-desc');
    if (reportDesc) reportDesc.textContent = 'Simple language — the likely problem, how sure we are, what to do today and which days are safe to spray';
    const stats = panel.querySelector('.stat-row');
    if (stats) {
      stats.innerHTML = [
        ['Weather', 'Live', '7-day forecast for your place'],
        ['Languages', '3', 'English · हिंदी · मराठी'],
        ['Leaf photo', 'Optional', 'Read by the AI when attached'],
        ['Mandi prices', '<span id="fx-mandi-stat">…</span>', '<span id="fx-mandi-stat-sub">Checking source</span>'],
      ].map(([l, v, s]) => `<div class="stat-card"><div class="stat-label">${l}</div><div class="stat-val">${v}</div><div class="stat-sub">${s}</div></div>`).join('');
    }
  }

  // ── 2. form: state, place, location, language, photo ────
  function upgradeForm() {
    const region = $('f-region');
    if (!region || $('f-place')) return;

    region.innerHTML = '<option value="">Select state...</option>'
      + STATES.map(s => `<option value="${s}">${s}</option>`).join('')
      + '<option value="other">Other state / UT</option>';
    const regionLabel = region.closest('.field')?.querySelector('label');
    if (regionLabel) regionLabel.textContent = 'State';

    const savedLang = (() => { try { return JSON.parse(localStorage.getItem('ka_advisor_v1') || '{}').ctx?.language; } catch (_) { return ''; } })();
    const row = el('div', { class: 'two-col' }, `
      <div class="field"><label>Village / Taluka / District</label>
        <div class="fx-place-row">
          <input type="text" id="f-place" placeholder="e.g. Udgir, Latur" maxlength="80" autocomplete="off">
          <button type="button" class="btn btn-ghost btn-sm" id="f-locate" title="Use my current location">📍</button>
        </div>
        <div class="fx-hint" id="f-place-hint">Used to get the live weather for your area</div>
      </div>
      <div class="field"><label>Report language &amp; leaf photo (optional)</label>
        <div class="fx-place-row">
          <select id="f-lang">
            <option value="en">English</option><option value="hi">हिंदी</option><option value="mr">मराठी</option>
          </select>
          <label class="btn btn-ghost btn-sm fx-photo-btn" for="f-photo">📷 Add photo</label>
          <input type="file" id="f-photo" accept="image/*" capture="environment" hidden>
        </div>
        <div class="fx-photo-wrap" id="f-photo-wrap" hidden>
          <img id="f-photo-preview" alt="Leaf photo">
          <button type="button" class="btn btn-ghost btn-sm" id="f-photo-clear">Remove</button>
        </div>
      </div>`);
    $('triage-btn').parentNode.insertBefore(row, $('triage-btn'));
    $('f-lang').value = ['en', 'hi', 'mr'].includes(savedLang) ? savedLang : 'en';

    $('f-symptoms').placeholder = 'Describe what you see: colour of spots, which leaves (old or new), wilting, insects, holes, since how many days, how much of the field…';

    $('f-place').addEventListener('input', () => { S.coords = null; $('f-place-hint').textContent = 'Used to get the live weather for your area'; });
    $('f-locate').addEventListener('click', locate);
    $('f-photo').addEventListener('change', e => e.target.files[0] && loadPhoto(e.target.files[0]));
    $('f-photo-clear').addEventListener('click', clearPhoto);

    let t;
    const refreshMandi = () => { clearTimeout(t); t = setTimeout(() => window.renderMandi(), 600); };
    ['f-region', 'f-place', 'f-crop'].forEach(id => $(id).addEventListener('change', refreshMandi));
  }

  function locate() {
    if (!navigator.geolocation) { toast('Location is not available on this device.'); return; }
    $('f-place-hint').textContent = 'Getting your location…';
    navigator.geolocation.getCurrentPosition(
      p => {
        S.coords = { lat: +p.coords.latitude.toFixed(4), lon: +p.coords.longitude.toFixed(4) };
        if (!$('f-place').value.trim()) $('f-place').value = 'My location';
        $('f-place-hint').textContent = `📍 Using your location (${S.coords.lat}, ${S.coords.lon})`;
      },
      () => { $('f-place-hint').textContent = 'Could not get location. Please type your village or taluka.'; },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
    );
  }

  function loadPhoto(file) {
    if (!file.type.startsWith('image/')) { toast('Please choose an image.'); return; }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL('image/jpeg', 0.82);
      URL.revokeObjectURL(url);
      S.photo = { b64: dataUrl.split(',')[1], mime: 'image/jpeg', dataUrl };
      $('f-photo-preview').src = dataUrl;
      $('f-photo-wrap').hidden = false;
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('Could not read that image.'); };
    img.src = url;
  }
  function clearPhoto() { S.photo = null; $('f-photo').value = ''; $('f-photo-wrap').hidden = true; }

  // ── 3. remove the made-up recovery chart ─────────────────
  function removeRecoveryChart() {
    const card = $('recovery-chart')?.closest('.card');
    if (card) card.style.display = 'none';
    window.updateFarmerChart = function () {}; // nothing to update any more
  }

  // ── 4. the report ───────────────────────────────────────
  function readForm() {
    const pick = (sel, other) => ($(sel).value === 'other' ? $(other).value.trim() : $(sel).value);
    return {
      crop: pick('f-crop', 'f-crop-other'),
      stage: pick('f-stage', 'f-stage-other'),
      state: pick('f-region', 'f-region-other'),
      place: $('f-place').value.trim() === 'My location' && S.coords ? '' : $('f-place').value.trim(),
      symptoms: $('f-symptoms').value.trim(),
      language: $('f-lang').value,
    };
  }

  window.runTriage = async function () {
    const f = readForm();
    if (!f.crop || !f.symptoms) { toast('Please choose the crop and describe what you see.'); return; }
    if (!f.state && !f.place && !S.coords) { toast('Please add your state or village/taluka for the weather.'); return; }
    if (f.symptoms.length < 12) { toast('Please describe the problem in a little more detail.'); return; }

    const btn = $('triage-btn');
    btn.disabled = true;
    $('triage-btn-inner').innerHTML = '<div class="spinner"></div> Checking weather and preparing your report…';
    $('report-actions').style.display = 'none';
    $('triage-result').className = 'report-plain';
    $('triage-result').innerHTML = '<div class="rp-section"><div class="rp-text" style="display:flex;align-items:center;gap:8px;color:#888"><div class="spinner spinner-dark"></div> Preparing your farm report…</div></div>';
    $('triage-result-card').scrollIntoView({ behavior: 'smooth', block: 'start' });

    let data = null, offline = false, weather = null;
    try {
      const r = await fetch('/api/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...f,
          lat: S.coords?.lat ?? null, lon: S.coords?.lon ?? null,
          image_b64: S.photo?.b64 || null, image_mime: S.photo?.mime || null,
        }),
      });
      const j = await r.json().catch(() => ({}));
      weather = j.weather || null;
      if (!r.ok || !j.report) throw new Error(j.error || `HTTP ${r.status}`);
      data = j;
    } catch (e) {
      console.warn('[farmer] triage backend unavailable:', e.message);
      offline = true;
      data = { report: offlineReport(f, weather), weather, location: null, engine: null };
    }

    S.lastWeather = data.weather;
    renderReport(f, data, offline);

    const r = data.report;
    setLast({
      crop: f.crop, stage: f.stage || '—', region: [f.place, f.state].filter(Boolean).join(', ') || 'My location',
      symptoms: f.symptoms, code: r.problem_type, sev: r.severity.toUpperCase(), pathName: r.problem,
      certainty: r.certainty, aiText: data.text || toText(r, f.language), report: r, weather: data.weather,
      engine: offline ? 'Offline basic report' : `${data.engine.label} (${data.engine.model})`,
      language: f.language, photo: S.photo?.dataUrl || null, offline,
      curves: null, d: null, k: null,
    });

    $('report-actions').style.display = 'flex';
    $('report-actions').style.flexWrap = 'wrap';
    btn.disabled = false;
    $('triage-btn-inner').textContent = '⚡ Get My Farm Report';
    toast(offline ? 'AI is unreachable — showing a basic offline report.' : 'Your farm report is ready.');
    window.renderMandi();
    if (typeof window.trackVisit === 'function') window.trackVisit('triage');
  };

  function toText(r, lang) {
    const t = L[lang] || L.en;
    const out = [`${t.problem.toUpperCase()}: ${r.problem} (${t.certainty}: ${t[r.certainty]}, ${t.risk}: ${t[r.severity]})`];
    for (const k of SECTION_ORDER) {
      const v = r[k];
      if (Array.isArray(v) ? v.length : v) out.push(`${t[k].toUpperCase()}:\n${Array.isArray(v) ? v.map(x => '- ' + x).join('\n') : v}`);
    }
    if (r.warnings?.length) out.push('NOTE:\n' + r.warnings.map(x => '- ' + x).join('\n'));
    return out.join('\n\n');
  }

  function renderReport(f, data, offline) {
    const r = data.report;
    const t = L[f.language] || L.en;
    const sevCls = { high: 'high', medium: 'med', low: 'low' }[r.severity] || 'med';

    const where = data.location
      ? [data.location.name, data.location.district, data.location.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ')
      : '';
    const source = offline
      ? '<span class="fx-src fx-src-off">⚠ Basic offline report — the AI service could not be reached. Use it only as a first guide and confirm with your KVK.</span>'
      : `<span class="fx-src">Generated by ${esc(data.engine.label)}${data.engine.saw_image ? ' · photo checked' : ''}${where ? ' · weather for ' + esc(where) : ''}</span>`;

    $('diag-badge-area').style.display = 'none'; // badges now live inside the report itself

    let html = `<div class="rp-section fx-head">
        <div class="rp-heading">${esc(t.problem)}</div>
        <div class="fx-problem">${esc(r.problem)}</div>
        <div class="fx-badges">
          <span class="badge badge-${sevCls}">${esc(t.risk)}: ${esc(t[r.severity])}</span>
          <span class="badge badge-info">${esc(t.certainty)}: ${esc(t[r.certainty])}</span>
          <span class="fx-type">${esc(r.problem_type)}</span>
        </div>
        ${r.certainty_reason ? `<div class="fx-muted">${esc(r.certainty_reason)}</div>` : ''}
        ${source}
      </div>`;

    if (data.weather?.days?.length) html += weatherStrip(data.weather, t);

    for (const k of SECTION_ORDER) {
      const v = r[k];
      if (Array.isArray(v) ? !v.length : !v) continue;
      const body = Array.isArray(v) ? `<ul class="fx-list">${v.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : esc(v);
      const cls = k === 'treatment_chemical' ? ' fx-chem' : k === 'do_today' ? ' fx-today' : '';
      html += `<div class="rp-section${cls}"><div class="rp-heading">${esc(t[k])}</div><div class="rp-text">${body}</div></div>`;
    }
    if (r.treatment_chemical?.length) {
      html += '<div class="rp-section fx-safety">🧤 Read the product label, wear gloves and a mask, and do not spray against the wind. Follow the waiting period before harvest written on the label.</div>';
    }
    if (r.warnings?.length) {
      html += `<div class="rp-section fx-warn">${r.warnings.map(w => `<div>⚠ ${esc(w)}</div>`).join('')}</div>`;
    }
    html += '<div class="fx-footnote">This advice is a guide, not a lab diagnosis. For serious or spreading problems, show a sample to your nearest Krishi Vigyan Kendra or call the Kisan Call Centre 1800-180-1551. Weather data: Open-Meteo.</div>';

    $('triage-result').innerHTML = html;
  }

  function weatherStrip(wx, t) {
    const days = wx.days.map(d => {
      const dt = new Date(d.date + 'T00:00:00');
      const name = dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' });
      const icon = d.rain_mm >= 2.5 ? '🌧️' : d.rain_pct >= 40 ? '🌦️' : d.humid ? '🌥️' : '☀️';
      return `<div class="fx-day${d.spray_ok ? ' ok' : ''}" title="${esc(`${d.rain_mm} mm rain, ${d.rain_pct}% chance, wind ${d.wind_kmh} km/h, humidity ${d.rh_mean ?? '?'}%`)}">
          <div class="fx-dn">${esc(name)}</div><div class="fx-ic">${icon}</div>
          <div class="fx-t">${Math.round(d.tmax)}° / ${Math.round(d.tmin)}°</div>
          <div class="fx-r">${d.rain_mm} mm · ${d.rh_mean ?? '–'}%</div>
          <div class="fx-s">${d.spray_ok ? '✓ ' + esc(t.sprayOk) : '✗ ' + esc(t.noSpray)}</div>
        </div>`;
    }).join('');
    return `<div class="rp-section"><div class="rp-heading">${esc(t.weather)}</div><div class="fx-wx">${days}</div></div>`;
  }

  // ── 5. offline report (no AI) — clearly basic, disease-specific ──
  const RULES = [
    { k: ['mildew', 'powder', 'white coat', 'white dust', 'भुरी', 'सफेद चूर्ण', 'पांढरी भुकटी'],
      problem: 'Possible powdery mildew', type: 'fungal',
      today: ['Remove badly affected leaves and burn or bury them', 'Do not crowd plants; let air pass between rows'],
      org: ['Neem seed kernel extract 5% (50 g crushed seed per litre), every 7 days'],
      chem: ['Wettable sulphur 80 WP, 2–3 g per litre, every 10 days (do not spray above 32 °C)'] },
    { k: ['rust', 'orange', 'pustule', 'तांबेरा', 'रतुआ', 'गेरुई'],
      problem: 'Possible rust', type: 'fungal',
      today: ['Check how many plants have orange or brown powdery spots', 'Avoid extra nitrogen (urea) for now'],
      org: [],
      chem: ['Propiconazole 25 EC, 1 ml per litre; repeat after 15 days only if new spots appear'] },
    { k: ['wilt', 'droop', 'collapse', 'मर', 'उकठा', 'मुरझा', 'सुकत', 'मान टाक'],
      problem: 'Possible wilt (bacterial or fungal)', type: 'unclear',
      today: ['Pull out wilted plants with roots and destroy them away from the field', 'Do not let water stand in the field', 'Cut a wilted stem and put it in a glass of clear water: milky threads coming out mean bacterial wilt'],
      org: ['Mix Trichoderma 1–2 kg per acre in well-rotted compost and apply near the roots'],
      chem: [], note: 'Fungicide sprays on leaves do not cure wilt. Show a plant with roots to the KVK.' },
    { k: ['whitefly', 'aphid', 'jassid', 'thrips', 'curl', 'sticky', 'मावा', 'पांढरी माशी', 'तुडतुडे', 'फुलकिडे', 'सफेद मक्खी', 'माहू', 'चुरडा'],
      problem: 'Possible sucking pest attack (whitefly, aphid, jassid or thrips)', type: 'insect pest',
      today: ['Look under the leaves for small insects', 'Put yellow sticky traps, about 10 per acre', 'Remove weeds around the field, pests hide there'],
      org: ['Neem oil (1500 ppm) 5 ml per litre with a little soap, every 7 days'],
      chem: [], note: 'If more than a few insects per leaf after neem, ask the KVK for an insecticide registered for your crop.' },
    { k: ['caterpillar', 'larva', 'borer', 'hole', 'eaten', 'अळी', 'इल्ली', 'सुंडी', 'छेद', 'खा'],
      problem: 'Possible caterpillar / borer damage', type: 'insect pest',
      today: ['Hand-pick and destroy caterpillars and damaged fruits or shoots', 'Put pheromone traps, about 5 per acre, to watch the moth numbers'],
      org: ['Neem oil (1500 ppm) 5 ml per litre for young caterpillars', 'Bacillus thuringiensis (Bt) product as per its label, in the evening'],
      chem: [], note: 'If damage keeps increasing, ask the KVK for an insecticide registered for your crop.' },
    { k: ['blight', 'spot', 'ring', 'brown', 'lesion', 'करपा', 'डाग', 'धब्बे', 'झुलसा', 'ठिपके'],
      problem: 'Possible fungal leaf spot / blight', type: 'fungal',
      today: ['Remove spotted lower leaves and destroy them', 'Water at the base, in the morning, not on the leaves', 'Keep 2–3 days gap before the next irrigation if the soil is wet'],
      org: ['Pseudomonas fluorescens (1% WP) 10 g per litre, every 10 days'],
      chem: ['Mancozeb 75 WP, 2.5 g per litre, every 10 days for 2–3 sprays'] },
    { k: ['yellow', 'pale', 'chlorosis', 'पिवळ', 'पीला', 'पीले'],
      problem: 'Possible nutrient deficiency or water stress', type: 'nutrient deficiency',
      today: ['See which leaves are yellow: older lower leaves point to nitrogen; new top leaves point to iron or zinc', 'Check if the soil is too wet or too dry'],
      org: ['Apply well-rotted compost or vermicompost'],
      chem: [], note: 'Get a soil test (Soil Health Card) before adding fertiliser. Do not spray fungicide for yellowing alone.' },
  ];

  function offlineReport(f, weather) {
    const s = f.symptoms.toLowerCase();
    const rule = RULES.find(r => r.k.some(k => s.includes(k)));
    const sprayDays = weather?.days?.filter(d => d.spray_ok).map(d => d.date) || [];
    const report = rule ? {
      problem: rule.problem, problem_type: rule.type, certainty: 'low',
      certainty_reason: 'Matched from keywords in your description only; no AI or photo check was done.',
      severity: 'medium',
      what_we_see: `Your description of the ${f.crop} crop matches ${rule.problem.replace('Possible ', '').toLowerCase()}. Other problems can look similar, so confirm in the field.`,
      do_today: rule.today, treatment_organic: rule.org, treatment_chemical: rule.chem,
      spray_timing: sprayDays.length ? `Low rain and wind expected on: ${sprayDays.join(', ')}.` : 'Spray on a dry, calm morning. Do not spray if rain is expected within 6 hours.',
      weather_effect: '', check_to_confirm: [], other_possibilities: [], prevention: ['Use clean seed and rotate crops next season'],
      call_expert_if: rule.note || 'the problem spreads to more plants in the next 3–4 days.',
      outlook: '', warnings: [],
    } : {
      problem: 'Not clear from the description', problem_type: 'unclear', certainty: 'low',
      certainty_reason: 'The description did not match a common pattern, and no AI check was possible.',
      severity: 'medium',
      what_we_see: 'We could not identify the problem offline.',
      do_today: ['Note which part is affected (leaf, stem, root, fruit) and since how many days', 'Look under the leaves for insects or eggs', 'Take a clear photo in daylight'],
      treatment_organic: [], treatment_chemical: [],
      spray_timing: 'Do not spray anything until the problem is known.',
      weather_effect: '', check_to_confirm: [], other_possibilities: [], prevention: [],
      call_expert_if: 'you cannot identify it — take a sample to the KVK or call 1800-180-1551.',
      outlook: '', warnings: [],
    };
    return report;
  }

  // ── 6. print / PDF for the new report ───────────────────
  const origGeneratePDF = window.generatePDF;
  window.generatePDF = function (type) {
    if (type !== 'triage') return origGeneratePDF ? origGeneratePDF(type) : undefined;
    const d = getLast();
    if (!d?.report) { toast('Generate a report first.'); return; }
    const t = L[d.language] || L.en;
    const r = d.report;
    const now = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
    const sec = k => {
      const v = r[k];
      if (Array.isArray(v) ? !v.length : !v) return '';
      return `<h3>${esc(t[k])}</h3>${Array.isArray(v) ? `<ul>${v.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p>${esc(v)}</p>`}`;
    };
    const wx = d.weather?.days?.length
      ? `<h3>${esc(t.weather)}</h3><table><tr><th>Day</th><th>Temp °C</th><th>Rain</th><th>Humidity</th><th>Spray</th></tr>${
          d.weather.days.map(x => `<tr><td>${esc(x.date)}</td><td>${Math.round(x.tmin)}–${Math.round(x.tmax)}</td><td>${x.rain_mm} mm (${x.rain_pct}%)</td><td>${x.rh_mean ?? '–'}%</td><td>${x.spray_ok ? '✓' : '✗'}</td></tr>`).join('')}</table>`
      : '';
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>KrishiKonnect Farm Report</title><style>
      body{font-family:'Noto Sans','Noto Sans Devanagari',Arial,sans-serif;color:#1d2b1f;margin:28px;font-size:12.5px;line-height:1.5}
      h1{font-size:20px;margin:0}h2{font-size:16px;margin:14px 0 4px}h3{font-size:13px;margin:14px 0 4px;color:#2d5a1e;border-bottom:1px solid #dfe9d6;padding-bottom:2px}
      .meta{display:flex;flex-wrap:wrap;gap:6px 18px;margin:10px 0;padding:8px 10px;background:#f3f8ee;border-radius:6px}
      .tag{display:inline-block;padding:1px 8px;border-radius:10px;background:#eef3ea;margin-right:6px;font-size:11px}
      table{border-collapse:collapse;width:100%;font-size:11.5px}td,th{border:1px solid #dfe9d6;padding:4px 6px;text-align:left}
      ul{margin:4px 0 4px 18px;padding:0}.note{margin-top:18px;font-size:10.5px;color:#666;border-top:1px solid #ddd;padding-top:8px}
      img{max-width:220px;border-radius:6px;margin-top:6px}
    </style></head><body>
      <h1>KrishiKonnect — Farm Advisory Report</h1>
      <div>Report ID: TRG-${Date.now().toString().slice(-6)} · ${esc(now)}</div>
      <div class="meta"><span><b>Crop:</b> ${esc(d.crop)}</span><span><b>Stage:</b> ${esc(d.stage)}</span><span><b>Place:</b> ${esc(d.region)}</span><span><b>Source:</b> ${esc(d.engine)}</span></div>
      <h3>Symptoms reported</h3><p>${esc(d.symptoms)}</p>${d.photo ? `<img src="${d.photo}">` : ''}
      <h2>${esc(t.problem)}: ${esc(r.problem)}</h2>
      <div><span class="tag">${esc(t.risk)}: ${esc(t[r.severity])}</span><span class="tag">${esc(t.certainty)}: ${esc(t[r.certainty])}</span><span class="tag">${esc(r.problem_type)}</span></div>
      ${r.certainty_reason ? `<p>${esc(r.certainty_reason)}</p>` : ''}
      ${SECTION_ORDER.map(sec).join('')}${wx}
      ${r.warnings?.length ? `<h3>Note</h3><ul>${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <div class="note">This report is a guide, not a laboratory diagnosis. Confirm serious problems with your nearest Krishi Vigyan Kendra or the Kisan Call Centre (1800-180-1551). Use only pesticides registered for your crop and follow the label. Weather data: Open-Meteo (CC BY 4.0).</div>
    </body></html>`;
    const frame = el('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0', 'aria-hidden': 'true' });
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open(); doc.write(html); doc.close();
    setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 1500); }, 400);
  };

  // ── 7. mandi prices: live if the server has a key, otherwise labelled sample ──
  const origRenderMandi = window.renderMandi;
  window.renderMandi = async function () {
    const card = $('mandi-table')?.closest('.card');
    if (!card) return;
    const tag = card.querySelector('.card-header .mono');
    const desc = card.querySelector('.card-header .card-desc');
    const title = card.querySelector('.card-header .card-title');
    const f = $('f-region') ? readForm() : { state: '', place: '', crop: '' };
    const state = f.state || 'Maharashtra';
    const district = (f.place || '').split(',').pop().trim();

    let j = null;
    try {
      const qs = new URLSearchParams({ state, district, commodity: f.crop || '' });
      const r = await fetch('/api/mandi?' + qs);
      j = r.ok ? await r.json() : null;
    } catch (_) {}

    const mapWrap = $('india-map')?.closest('div');
    if (j?.live && j.rows?.length) {
      title.textContent = 'Live Mandi Prices (APMC)';
      const dName = j.district_resolved || district;
      desc.textContent = `${j.scope === 'district' ? dName + ' district' : state} · ${f.crop || 'all crops'} · Rs per quintal`;
      if (tag) {
        tag.textContent = `Agmarknet · ${j.rows[0].date || 'today'}${j.stale ? ' (last available)' : ''}`;
        tag.style.color = j.stale ? '#b45309' : 'var(--leaf)';
      }
      $('mandi-table').innerHTML = '<thead><tr><th>Crop</th><th>Market</th><th>Modal Price</th><th>Range</th><th>Date</th></tr></thead><tbody>'
        + j.rows.map(r => `<tr>
            <td><strong>${esc(r.commodity)}</strong><div style="font-size:10px;color:var(--dim)">${esc(r.variety)}</div></td>
            <td style="color:var(--dim);font-size:12px">${esc(r.market)}, ${esc(r.district)}</td>
            <td class="mono"><strong>Rs ${esc(r.modal)}</strong><span style="font-size:10px;color:var(--dim)"> /qtl</span></td>
            <td style="font-size:11px;color:var(--dim)">Rs ${esc(r.min)}–${esc(r.max)}</td>
            <td style="font-size:11px;color:var(--dim)">${esc(r.date)}</td></tr>`).join('') + '</tbody>';
      if ($('nearby-section')) $('nearby-section').style.display = 'none';
      setStat('Live', 'Agmarknet via data.gov.in');
      renderStateChart(f.crop, state, j.district_resolved || district, j.scope === 'district' ? j.rows : []);
    } else {
      if (j?.live && !j.rows?.length) toast(`No live mandi prices found for ${f.crop || 'this crop'} in ${state} today.`);
      if (origRenderMandi) origRenderMandi();
      title.textContent = 'Mandi Rates — Sample Data';
      desc.textContent = 'Example prices to show the layout. These are NOT today’s prices.';
      if (tag) { tag.textContent = 'Sample · not live'; tag.style.color = '#b45309'; }
      setStat('Sample', j?.reason || 'Live source not connected');
      chartBox().innerHTML = '<div class="fx-muted">Live prices are not available right now, so no market comparison is shown.</div>';
    }
    // The old all-India map used fixed sample pins (Delhi, Punjab, Gujarat…): always hidden now.
    if (mapWrap) mapWrap.style.display = 'none';
  };

  // ── state-wide price comparison (replaces the India map) ──
  function chartBox() {
    let box = $('fx-mandi-chart');
    if (!box) {
      box = el('div', { id: 'fx-mandi-chart', class: 'fx-chart' });
      const anchor = $('india-map')?.closest('div') || $('mandi-table');
      anchor.parentNode.insertBefore(box, anchor);
    }
    return box;
  }

  let chartReq = 0;
  async function renderStateChart(crop, state, district, districtRows) {
    const box = chartBox();
    if (!crop) {
      box.innerHTML = `<div class="fx-chart-title">Market comparison — ${esc(state)}</div><div class="fx-muted">Choose a crop in the form above to compare today's prices across ${esc(state)}.</div>`;
      return;
    }
    const my = ++chartReq;
    box.innerHTML = `<div class="fx-chart-title">${esc(crop)} prices across ${esc(state)} today</div><div class="fx-muted">Loading markets…</div>`;
    let rows = [];
    try {
      const r = await fetch('/api/mandi?' + new URLSearchParams({ state, commodity: crop }));
      const j = r.ok ? await r.json() : null;
      if (j?.live) rows = j.rows || [];
    } catch (_) {}
    if (my !== chartReq) return; // a newer request replaced this one

    // one bar per market (highest modal if a market lists several varieties); make sure the farmer's district shows
    const key = x => `${x.market}|${x.district}`;
    const best = new Map();
    for (const x of [...rows, ...districtRows]) if (x.modal && (!best.has(key(x)) || best.get(key(x)).modal < x.modal)) best.set(key(x), x);
    const all = [...best.values()].sort((a, b) => b.modal - a.modal);
    if (!all.length) {
      box.innerHTML = `<div class="fx-chart-title">${esc(crop)} prices across ${esc(state)} today</div><div class="fx-muted">No markets in ${esc(state)} reported ${esc(crop)} prices today.</div>`;
      return;
    }
    const d = (district || '').toLowerCase();
    const isMine = x => d && (x.district.toLowerCase().includes(d) || x.market.toLowerCase().includes(d));
    let shown = all.slice(0, 15);
    for (const x of all) if (isMine(x) && !shown.includes(x)) shown.push(x);
    shown = shown.sort((a, b) => b.modal - a.modal);

    const avg = a => Math.round(a.reduce((s, x) => s + x.modal, 0) / a.length);
    const mine = all.filter(isMine);
    const lo = Math.min(...shown.map(x => x.min || x.modal)), hi = Math.max(...shown.map(x => x.max || x.modal));
    const span = Math.max(1, hi - lo);
    const pct = v => Math.max(2, ((v - lo) / span) * 100);
    const fmt = v => '₹' + Number(v).toLocaleString('en-IN');

    box.innerHTML = `
      <div class="fx-chart-title">${esc(crop)} prices across ${esc(state)} today</div>
      <div class="fx-chart-stats">
        <span><b>${all.length}</b> markets reporting</span>
        <span>${esc(state)} average <b>${fmt(avg(all))}</b></span>
        ${mine.length ? `<span>${esc(district)} average <b>${fmt(avg(mine))}</b></span>` : ''}
        <span>Best: <b>${fmt(all[0].modal)}</b> at ${esc(all[0].market)}</span>
      </div>
      <div class="fx-bars">${shown.map(x => `
        <div class="fx-bar-row${isMine(x) ? ' mine' : ''}" title="${esc(`${x.market}, ${x.district}: min ${x.min}, max ${x.max}, modal ${x.modal} (${x.variety}, ${x.date})`)}">
          <div class="fx-bar-label">${esc(x.market.replace(/^APMC\s+/i, ''))}<span>${esc(x.district)}</span></div>
          <div class="fx-bar-track">
            <div class="fx-bar-range" style="left:${pct(x.min || x.modal)}%;width:${Math.max(1, pct(x.max || x.modal) - pct(x.min || x.modal))}%"></div>
            <div class="fx-bar-fill" style="width:${pct(x.modal)}%"></div>
          </div>
          <div class="fx-bar-val">${fmt(x.modal)}</div>
        </div>`).join('')}</div>
      <div class="fx-muted">Modal price per quintal; the light band shows each market's min–max. ${mine.length ? `<b>${esc(district)}</b> markets are highlighted. ` : ''}Source: Agmarknet via data.gov.in, ${esc(all[0].date)}.</div>`;
  }
  function setStat(v, sub) {
    if ($('fx-mandi-stat')) $('fx-mandi-stat').textContent = v;
    if ($('fx-mandi-stat-sub')) $('fx-mandi-stat-sub').textContent = sub;
  }

  // ── styles ──────────────────────────────────────────────
  function injectStyles() {
    if ($('fx-style')) return;
    document.head.appendChild(el('style', { id: 'fx-style' }, `
      .fx-place-row{display:flex;gap:6px;align-items:center}.fx-place-row input,.fx-place-row select{flex:1;min-width:0}
      .fx-hint{font-size:11px;color:var(--dim,#6b7c69);margin-top:4px}
      .fx-photo-btn{white-space:nowrap;cursor:pointer}
      .fx-photo-wrap{display:flex;align-items:center;gap:8px;margin-top:6px}.fx-photo-wrap img{height:56px;border-radius:8px;border:1px solid var(--border2,#dfe9d6)}
      .fx-head .fx-problem{font-size:18px;font-weight:700;margin:2px 0 6px}
      .fx-badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:4px 0}
      .fx-type{font-size:11px;padding:2px 8px;border-radius:10px;background:var(--mist,#f0f5ea);text-transform:capitalize}
      .fx-muted{font-size:12px;color:var(--dim,#6b7c69);margin-top:4px}
      .fx-src{display:block;font-size:11px;color:var(--dim,#6b7c69);margin-top:6px}
      .fx-src-off{color:#b45309;font-weight:600}
      .fx-list{margin:2px 0 0 18px;padding:0}.fx-list li{margin:3px 0}
      .fx-today{border-left:3px solid var(--leaf,#6eb834);padding-left:10px}
      .fx-chem{border-left:3px solid #d97706;padding-left:10px}
      .fx-safety{font-size:12px;background:#fff7ed;border-radius:8px;padding:8px 10px}
      .fx-warn{font-size:12px;color:#92400e;background:#fffbeb;border-radius:8px;padding:8px 10px}
      .fx-footnote{font-size:11px;color:var(--dim,#6b7c69);margin-top:10px}
      .fx-wx{display:grid;grid-template-columns:repeat(7,minmax(78px,1fr));gap:6px;overflow-x:auto}
      .fx-day{border:1px solid var(--border2,#dfe9d6);border-radius:10px;padding:6px;text-align:center;font-size:11px;background:#fff}
      .fx-day.ok{border-color:var(--leaf,#6eb834);background:#f4faee}
      .fx-dn{font-weight:600}.fx-ic{font-size:20px;line-height:1.4}.fx-t{font-weight:600}.fx-r{color:var(--dim,#6b7c69)}
      .fx-s{margin-top:2px;font-size:10px}.fx-day.ok .fx-s{color:#2f7a14}.fx-day:not(.ok) .fx-s{color:#b45309}
      @media(max-width:640px){.fx-wx{grid-template-columns:repeat(7,82px)}}
      .fx-chart{margin:14px 0;padding:12px 14px;border:1px solid var(--border2,#dfe9d6);border-radius:12px;background:#fff}
      .fx-chart-title{font-weight:700;margin-bottom:6px}
      .fx-chart-stats{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;margin-bottom:10px}
      .fx-bars{display:flex;flex-direction:column;gap:5px;margin-bottom:8px}
      .fx-bar-row{display:grid;grid-template-columns:150px 1fr 70px;gap:8px;align-items:center;font-size:12px}
      .fx-bar-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fx-bar-label span{display:block;font-size:10px;color:var(--dim,#6b7c69)}
      .fx-bar-track{position:relative;height:14px;background:#f3f6f0;border-radius:7px;overflow:hidden}
      .fx-bar-range{position:absolute;top:0;bottom:0;background:#dfead3}
      .fx-bar-fill{position:absolute;left:0;top:4px;height:6px;border-radius:3px;background:#7aa65a}
      .fx-bar-row.mine .fx-bar-fill{background:#d97706}.fx-bar-row.mine .fx-bar-label{font-weight:700;color:#92400e}
      .fx-bar-val{text-align:right;font-family:'JetBrains Mono',monospace;font-weight:600}
      @media(max-width:640px){.fx-bar-row{grid-template-columns:105px 1fr 62px}}`));
  }

  // ── boot ────────────────────────────────────────────────
  function boot() {
    injectStyles();
    fixHeader();
    upgradeForm();
    removeRecoveryChart();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
