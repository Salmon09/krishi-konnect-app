/* agronomist.js — Agronomist tab upgrade for KrishiKonnect.
 * Load AFTER farmer.js (just before </body>):
 *   <script src="farmer.js"></script>
 *   <script src="agronomist.js"></script>
 *   <script src="advisor.js"></script>
 *
 * What it changes:
 *  - "Run Full AI Diagnosis" calls /api/diagnose (photo + case + live weather → structured diagnosis)
 *  - removes the random 80–97 % "confidence" ring; shows honest certainty (low/medium/high) with the reason
 *  - removes the fixed "Lesion detected / Chlorosis / Quality: Good" chips; the AI reports what the photo shows
 *  - replaces the timed "6-agent pipeline" animation with the steps that actually ran, and their real durations
 *  - removes the generated "attention heatmap" and the made-up 14-day decay/recovery curve
 *  - case queue: farmer reports from the Farmer tab arrive here automatically; demo cases are labelled "Demo";
 *    "Mark resolved" survives a page reload
 *  - PDF / JSON export use the new result
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = m => (window.showToast ? window.showToast(m) : console.log(m));
  const el = (tag, attrs = {}, html = '') => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (html) e.innerHTML = html;
    return e;
  };
  const list = a => (a && a.length ? `<ul class="ag-list">${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<div class="ag-muted">—</div>');

  // Top-level `let`/`const` of the main script are shared by classic scripts but are not window properties.
  /* global CASES, activeCaseIdx:writable, lastDiagData:writable, lastTriageData, currentUser */
  const getCases = () => { try { return CASES; } catch (_) { return []; } };
  const getIdx = () => { try { return activeCaseIdx; } catch (_) { return 0; } };
  const setDiag = v => { try { lastDiagData = v; } catch (_) { window.lastDiagData = v; } };
  const getDiag = () => { try { return lastDiagData; } catch (_) { return window.lastDiagData; } };
  const getTriage = () => { try { return lastTriageData; } catch (_) { return window.lastTriageData; } };
  const getUser = () => { try { return currentUser; } catch (_) { return null; } };

  const STATES = ['Andhra Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Gujarat', 'Haryana', 'Himachal Pradesh',
    'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Odisha', 'Punjab', 'Rajasthan',
    'Tamil Nadu', 'Telangana', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];
  const STORE = 'kk_cases_v1';
  const S = { photo: null };

  // ── persistence: farmer-submitted cases + statuses ───────
  function loadStore() {
    try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch (_) { return {}; }
  }
  function saveStore() {
    const cases = getCases().filter(c => c.source === 'farmer').slice(0, 20);
    const status = {};
    for (const c of getCases()) if (c.status) status[c.id] = { status: c.status, severity: c.severity };
    try { localStorage.setItem(STORE, JSON.stringify({ cases, status })); }
    catch (_) { // storage full (photos): drop photos from the oldest cases and retry once
      cases.slice(5).forEach(c => { c.photo = null; c.thumb = null; });
      try { localStorage.setItem(STORE, JSON.stringify({ cases, status })); } catch (__) {}
    }
  }
  function initCases() {
    const C = getCases();
    C.forEach(c => { if (!c.source) { c.source = 'demo'; c.demo = true; } });
    const st = loadStore();
    for (const fc of (st.cases || []).slice().reverse()) if (!C.some(c => c.id === fc.id)) C.unshift(fc);
    for (const c of C) if (st.status?.[c.id]) Object.assign(c, st.status[c.id]);
  }

  // ── honest header + form upgrades ─────────────────────────
  function fixHeader() {
    const panel = $('panel-agronomist');
    if (!panel) return;
    const hero = panel.querySelector('.hero');
    if (hero) {
      hero.querySelector('.hero-eyebrow').innerHTML = '<span class="pulse"></span> Agronomist Review Desk';
      hero.querySelector('h1').innerHTML = 'Review cases,<br>confirm the diagnosis';
      hero.querySelector('p').textContent = 'Open a case from the queue or add one, attach a clear field photo, and run the AI diagnosis. It combines the photo, your notes and the live 7-day weather, gives a likely cause with an honest certainty, other possibilities, field checks and a management plan. Use it as decision support and confirm in the field.';
    }
    const titleOf = t => [...panel.querySelectorAll('.card-title')].find(x => x.textContent.includes(t));
    const pipe = titleOf('AI Agent Pipeline');
    if (pipe) {
      pipe.textContent = 'Step 3 — What runs';
      const d = pipe.parentElement.querySelector('.card-desc');
      if (d) d.textContent = 'Each step below is a real step, shown with its actual time';
    }
    const info = $('agro-pipeline-info');
    if (info) info.innerHTML = '<div class="ag-muted" style="padding:6px 0">When you run the diagnosis, this shows the steps that actually ran: photo received → location &amp; weather → AI diagnosis → banned-pesticide check.</div>';
    const up = titleOf('Upload Field Image');
    if (up) { const d = up.parentElement.querySelector('.card-desc'); if (d) d.textContent = 'A clear, close photo of the affected leaf or stem in daylight'; }
  }

  function upgradeForm() {
    const region = $('d-region');
    if (!region || $('d-place')) return;
    region.innerHTML = '<option value="">Select state...</option>'
      + STATES.map(s => `<option value="${s}">${s}</option>`).join('')
      + '<option value="other">Other state / UT</option>';
    const lab = region.closest('.field')?.querySelector('label');
    if (lab) lab.textContent = 'State';

    const row = el('div', { class: 'two-col' }, `
      <div class="field"><label>Village / Taluka / District</label>
        <input type="text" id="d-place" placeholder="e.g. Udgir, Latur" maxlength="80" autocomplete="off">
      </div>
      <div class="field"><label>Farmer advisory language</label>
        <select id="d-flang"><option value="en">English</option><option value="hi">हिंदी</option><option value="mr">मराठी</option></select>
      </div>`);
    $('diag-btn').parentNode.insertBefore(row, $('diag-btn'));
    $('d-symptoms').placeholder = 'Field observations: lesion colour/shape/margin, which leaves (old/new), stem or root symptoms, insects seen, % plants affected, days since first seen, recent rain/irrigation/sprays…';
  }

  // ── photo: no fake chips; compress and keep for the AI ───
  function compress(file, max, q) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', q));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  window.processImageFile = async function (file) {
    if (!file || !file.type.startsWith('image/')) { toast('Please upload an image file.'); return; }
    let dataUrl;
    try { dataUrl = await compress(file, 1024, 0.82); } catch (_) { toast('Could not read that image.'); return; }
    S.photo = dataUrl;
    $('upload-preview').src = dataUrl;
    $('upload-preview-wrap').style.display = 'block';
    $('upload-prompt').style.display = 'none';
    $('drop-zone').classList.add('has-image');
    ['scan-badge', 'scan-line'].forEach(id => { if ($(id)) $(id).style.display = 'none'; });
    if ($('scan-chips')) $('scan-chips').innerHTML = '';
    const c = getCases()[getIdx()];
    if (c) { c.thumb = await compress(file, 240, 0.7).catch(() => null); c.photo = c.source === 'farmer' ? dataUrl : null; window.renderCaseQueue(); }
    $('img-scan-result').style.display = 'block';
    $('img-scan-text').innerHTML = '<div class="ag-muted">📷 Photo attached. The AI will examine it when you click <b>Run Full AI Diagnosis</b>, and report what it can actually see.</div>';
  };
  window.runImageAnalysis = async function () {}; // the old fixed-chip analysis is no longer used

  // ── case queue ────────────────────────────────────────────
  window.renderCaseQueue = function () {
    const C = getCases(), idx = getIdx();
    const badge = c => c.status === 'Resolved' ? 'low' : c.severity === 'high' || c.status === 'Urgent' ? 'high' : 'med';
    $('case-queue').innerHTML = C.map((c, i) => `
      <div class="case-item${i === idx ? ' active' : ''}" id="case-item-${i}" onclick="selectCase(${i})">
        <div class="case-row1"><div class="case-crop">${esc(c.crop || 'New case')}</div>
          <span class="badge badge-${badge(c)}">${esc(c.status)}</span>
          ${c.demo ? '<span class="ag-tag">Demo</span>' : c.source === 'farmer' ? '<span class="ag-tag ag-tag-f">Farmer</span>' : ''}
          <span class="case-id">${esc(c.id)}</span></div>
        <div class="case-meta">${esc([c.place, c.region].filter(Boolean).join(', ') || '—')} — ${esc((c.symptoms || '').slice(0, 44))}${(c.symptoms || '').length > 44 ? '…' : ''}</div>
        <div class="case-footer">${c.thumb ? `<img class="case-thumb" src="${esc(c.thumb)}" alt="">` : '<div class="case-no-img">—</div>'}
          <span class="case-farmer">${esc(c.farmer)}${c.area ? ', ' + esc(c.area) + 'ac' : ''}</span>
          <span class="case-id" style="margin-left:auto">${esc(c.submitted)}</span></div>
      </div>`).join('');
    $('q-count').textContent = C.length;
    $('q-urgent-count').textContent = C.filter(c => c.status === 'Urgent').length;
    $('q-pending-count').textContent = C.filter(c => c.status === 'Pending').length;
  };

  const origSelect = window.selectCase;
  window.selectCase = function (i) {
    const c = getCases()[i];
    if (!c) return;
    if (origSelect) origSelect(i);
    const region = $('d-region');
    if (region) {
      if ([...region.options].some(o => o.value === c.region)) { region.value = c.region; $('d-region-other').style.display = 'none'; }
      else if (c.region) { region.value = 'other'; $('d-region-other').value = c.region; $('d-region-other').style.display = 'block'; }
      else { region.value = ''; }
    }
    if ($('d-place')) $('d-place').value = c.place || '';
    if ($('d-flang')) $('d-flang').value = c.language || 'en';
    S.photo = c.photo || null;
    if (!c.thumb) {
      $('upload-preview-wrap').style.display = 'none';
      $('upload-prompt').style.display = 'block';
      $('drop-zone').classList.remove('has-image');
    }
    if ($('img-scan-result')) $('img-scan-result').style.display = c.thumb && !c.photo ? 'block' : 'none';
    if ($('img-scan-text') && c.thumb && !c.photo) $('img-scan-text').innerHTML = '<div class="ag-muted">Only a small preview is stored for this case. Upload the photo again to let the AI examine it.</div>';
  };

  const origAdd = window.addNewCase;
  window.addNewCase = function () {
    if (origAdd) origAdd();
    const c = getCases()[getIdx()];
    if (c) { c.id = 'A-' + Date.now().toString().slice(-5); c.source = 'agronomist'; c.farmer = 'New case'; c.submitted = 'now'; }
    S.photo = null;
    if ($('d-place')) $('d-place').value = '';
    window.renderCaseQueue();
  };

  window.markCaseDone = function () {
    const c = getCases()[getIdx()];
    if (!c) return;
    c.status = 'Resolved'; c.severity = 'low';
    window.renderCaseQueue(); saveStore();
    toast(`Case ${c.id} marked resolved.`);
  };

  // Farmer tab → case queue: every AI farm report becomes a case here.
  const origTriage = window.runTriage;
  if (origTriage) {
    window.runTriage = async function () {
      await origTriage.apply(this, arguments);
      const d = getTriage();
      if (!d || !d.report || d._queued) return;
      d._queued = true;
      const pick = (sel, other) => ($(sel)?.value === 'other' ? $(other)?.value.trim() : $(sel)?.value) || '';
      const sev = d.report.severity;
      getCases().unshift({
        id: 'F-' + Date.now().toString().slice(-5),
        source: 'farmer',
        farmer: getUser()?.name || 'Farmer',
        crop: d.crop, stage: d.stage === '—' ? '' : d.stage,
        region: pick('f-region', 'f-region-other'), place: ($('f-place')?.value || '').replace(/^My location$/, ''),
        area: '', symptoms: d.symptoms, language: d.language || 'en',
        severity: sev === 'high' ? 'high' : 'medium', status: sev === 'high' ? 'Urgent' : 'Pending',
        thumb: null, photo: d.photo || null,
        submitted: new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
        farmerReport: { problem: d.report.problem, certainty: d.report.certainty, engine: d.engine },
      });
      const c = getCases()[0];
      if (c.photo) {
        // small thumbnail for the queue
        const img = new Image();
        img.onload = () => {
          const s = 240 / Math.max(img.width, img.height), cv = document.createElement('canvas');
          cv.width = img.width * s; cv.height = img.height * s; cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          c.thumb = cv.toDataURL('image/jpeg', 0.7); window.renderCaseQueue(); saveStore();
        };
        img.src = c.photo;
      }
      try { activeCaseIdx = getIdx() + 1; } catch (_) {}
      window.renderCaseQueue(); saveStore();
    };
  }

  // ── the diagnosis ─────────────────────────────────────────
  function readForm() {
    const pick = (sel, other) => ($(sel).value === 'other' ? $(other).value.trim() : $(sel).value);
    return {
      crop: pick('d-crop', 'd-crop-other'),
      stage: pick('d-stage', 'd-stage-other'),
      state: pick('d-region', 'd-region-other'),
      place: $('d-place')?.value.trim() || '',
      area_acres: parseFloat($('d-area').value) || null,
      symptoms: $('d-symptoms').value.trim(),
      farmer_language: $('d-flang')?.value || 'en',
    };
  }

  function renderSteps(steps, running) {
    const box = $('pipeline-steps');
    $('agro-pipeline-info').style.display = 'none';
    box.style.display = 'flex';
    if (running) {
      box.innerHTML = '<div class="ag-step"><span class="spinner spinner-dark"></span><div><b>Running…</b><div class="ag-muted">Checking weather and asking the AI. This usually takes 5–20 seconds.</div></div></div>';
      return;
    }
    const icon = s => (s.status === 'done' ? '✓' : s.status === 'skipped' ? '–' : '✗');
    box.innerHTML = steps.map(s => `
      <div class="ag-step ag-${esc(s.status)}">
        <span class="ag-dot">${icon(s)}</span>
        <div style="flex:1"><b>${esc(s.name)}</b><div class="ag-muted">${esc(s.detail)}</div></div>
        <span class="ag-ms">${s.ms ? (s.ms / 1000).toFixed(1) + ' s' : ''}</span>
      </div>`).join('');
  }

  window.runDeepDiagnosis = async function () {
    const f = readForm();
    if (!f.crop || !f.symptoms) { toast('Select the crop and enter field observations.'); return; }
    if (f.symptoms.length < 15) { toast('Please describe the symptoms in a bit more detail.'); return; }

    const btn = $('diag-btn');
    btn.disabled = true;
    $('diag-btn-inner').innerHTML = '<div class="spinner"></div> Running diagnosis…';
    $('diag-output').style.display = 'none';
    renderSteps(null, true);

    let j = null, err = null;
    try {
      const r = await fetch('/api/diagnose', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...f, image_b64: S.photo ? S.photo.split(',')[1] : null, image_mime: S.photo ? 'image/jpeg' : null }),
      });
      j = await r.json().catch(() => ({}));
      if (!r.ok || !j.result) err = j.error || `HTTP ${r.status}`;
    } catch (e) { err = 'Network error — check your internet connection.'; }

    btn.disabled = false;
    $('diag-btn-inner').textContent = 'Run Full AI Diagnosis';

    if (j?.steps) renderSteps(j.steps);
    else renderSteps([{ name: 'Server', status: 'failed', ms: 0, detail: err }]);

    if (err) {
      setDiag(null);
      $('diag-output').style.display = 'block';
      $('diag-output').innerHTML = `<div class="card ag-card"><div class="ag-warn">
        <b>No diagnosis was made.</b> ${esc(err)}<br>
        The AI service could not be reached, so nothing is shown rather than a guess. Try again in a minute.
        If it keeps failing, confirm in the field or send a sample to the nearest KVK / plant clinic.</div></div>`;
      return;
    }

    const c = getCases()[getIdx()];
    const data = {
      case_id: c?.id || null, ...f, has_photo: !!S.photo, photo: S.photo || null,
      result: j.result, weather: j.weather, location: j.location, engine: j.engine, steps: j.steps,
      generated_at: j.generated_at, reviewed_by: getUser()?.name || 'Agronomist',
      // fields older code reads
      pathogen: j.result.diagnosis, severity: j.result.severity.toUpperCase(),
    };
    setDiag(data);
    if (c && c.status !== 'Resolved') {
      c.severity = j.result.severity === 'high' ? 'high' : 'medium';
      c.status = j.result.severity === 'high' ? 'Urgent' : 'Reviewed';
      c.crop = c.crop || f.crop; c.symptoms = c.symptoms || f.symptoms;
      window.renderCaseQueue(); saveStore();
    }
    renderResult(data);
    toast('Diagnosis ready. Review it before sharing with the farmer.');
    if (typeof window.trackVisit === 'function') window.trackVisit('deep_diagnosis');
  };

  function weatherStrip(wx) {
    if (!wx?.days?.length) return '<div class="ag-muted">Weather not available for this location.</div>';
    return `<div class="ag-wx">${wx.days.map(d => {
      const name = new Date(d.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' });
      return `<div class="ag-day${d.spray_ok ? ' ok' : ''}"><b>${esc(name)}</b>
        <div>${Math.round(d.tmax)}°/${Math.round(d.tmin)}°</div>
        <div class="ag-muted">${d.rain_mm} mm · ${d.rh_mean ?? '–'}% RH</div>
        <div class="ag-s">${d.spray_ok ? '✓ spray' : '✗ avoid'}</div></div>`;
    }).join('')}</div>`;
  }

  function renderResult(d) {
    const r = d.result;
    const sev = { high: 'high', medium: 'med', low: 'low' }[r.severity];
    const cert = { high: 'low', medium: 'med', low: 'high' }[r.certainty]; // colour: low certainty = warning
    const where = d.location ? [d.location.name, d.location.district, d.location.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ') : '';
    const out = $('diag-output');
    out.style.display = 'block';
    out.innerHTML = `
      <div class="card ag-card">
        <div class="ag-label">Likely cause</div>
        <div class="ag-title">${esc(r.diagnosis)}</div>
        <div class="ag-badges">
          <span class="badge badge-${cert}">Certainty: ${esc(r.certainty)}</span>
          <span class="badge badge-${sev}">Severity: ${esc(r.severity)}</span>
          <span class="ag-tag">${esc(r.cause_type)}</span>
        </div>
        ${r.certainty_reason ? `<div class="ag-muted" style="margin-top:6px">${esc(r.certainty_reason)}</div>` : ''}
        <div class="ag-src">AI decision support by ${esc(d.engine.label)} (${esc(d.engine.model)})${d.engine.saw_image ? ' · photo examined' : d.has_photo ? ' · photo NOT examined' : ' · no photo'}${where ? ' · weather for ' + esc(where) : ''}. Confirm in the field before acting.</div>
        ${r.warnings?.length ? `<div class="ag-warn" style="margin-top:10px">${r.warnings.map(w => '⚠ ' + esc(w)).join('<br>')}</div>` : ''}
      </div>

      <div class="ag-grid">
        <div class="card ag-card">
          <div class="ag-h">📷 What the photo shows</div>
          ${d.has_photo ? `<div class="ag-muted">Image quality: <b>${esc(r.image_assessment.quality)}</b></div>${list(r.image_assessment.observations)}` : '<div class="ag-muted">No photo attached. Add a close, daylight photo of the affected part for a better diagnosis.</div>'}
        </div>
        <div class="card ag-card">
          <div class="ag-h">🔎 Evidence</div>${list(r.key_evidence)}
          <div class="ag-h" style="margin-top:10px">Could also be</div>
          ${r.differential.length ? `<ul class="ag-list">${r.differential.map(x => `<li><b>${esc(x.name)}</b>${x.why_less_likely ? ' — ' + esc(x.why_less_likely) : ''}</li>`).join('')}</ul>` : '<div class="ag-muted">—</div>'}
        </div>
      </div>

      <div class="card ag-card">
        <div class="ag-h">✅ Confirm before treating</div>${list(r.field_checks)}
        ${r.lab_test ? `<div style="margin-top:6px"><b>Lab test:</b> ${esc(r.lab_test)}</div>` : ''}
        ${r.escalate_if ? `<div style="margin-top:6px"><b>Escalate if:</b> ${esc(r.escalate_if)}</div>` : ''}
      </div>

      <div class="card ag-card">
        <div class="ag-h">🌱 Management plan</div>
        <div class="ag-grid3">
          <div><div class="ag-sub">Cultural</div>${list(r.cultural_control)}</div>
          <div><div class="ag-sub">Biological</div>${list(r.biological_control)}</div>
          <div class="ag-chem"><div class="ag-sub">Chemical (only if needed)</div>${list(r.chemical_control)}</div>
        </div>
        ${r.chemical_control.length ? '<div class="ag-muted" style="margin-top:8px">Use only products registered for this crop; follow the label dose, PPE and pre-harvest interval; rotate modes of action.</div>' : ''}
      </div>

      <div class="card ag-card">
        <div class="ag-h">⛅ Weather & spray window</div>
        ${weatherStrip(d.weather)}
        ${r.spray_window ? `<div style="margin-top:8px"><b>Spray window:</b> ${esc(r.spray_window)}</div>` : ''}
        ${r.weather_risk ? `<div style="margin-top:4px"><b>Disease risk:</b> ${esc(r.weather_risk)}</div>` : ''}
      </div>

      <div class="ag-grid">
        <div class="card ag-card"><div class="ag-h">👨‍🌾 Farmer advisory</div><div>${esc(r.farmer_advisory) || '—'}</div></div>
        <div class="card ag-card"><div class="ag-h">🧪 Agronomist notes</div><div>${esc(r.agronomist_notes) || '—'}</div></div>
      </div>

      <div class="card ag-card">
        <div class="ag-h">📄 Report</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-primary" onclick="generatePDF('deep')">Download PDF report</button>
          <button class="btn btn-ghost btn-sm" onclick="exportCaseJSON()">Export JSON</button>
          <button class="btn btn-ghost btn-sm" onclick="markCaseDone()">Mark resolved</button>
        </div>
        <div class="ag-muted" style="margin-top:8px">AI-generated decision support, not a laboratory diagnosis. Weather: Open-Meteo.</div>
      </div>`;
    out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Old visual helpers now have nothing to draw.
  window.renderHeatmap = function () {};
  window.initDiagChart = function () {};
  window.updateDiagChart = function () {};

  window.exportCaseJSON = function () {
    const d = getDiag();
    if (!d?.result) { toast('Run a diagnosis first.'); return; }
    const { photo, ...rest } = d;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rest, null, 2)], { type: 'application/json' }));
    a.download = `krishikonnect-diagnosis-${(d.crop || 'case').toLowerCase()}-${Date.now()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const prevPDF = window.generatePDF;
  window.generatePDF = function (type) {
    if (type !== 'deep') return prevPDF ? prevPDF(type) : undefined;
    const d = getDiag();
    if (!d?.result) { toast('Run a diagnosis first.'); return; }
    const r = d.result;
    const ul = a => (a?.length ? `<ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p>—</p>');
    const now = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
    const wx = d.weather?.days?.length ? `<h3>7-day weather</h3><table><tr><th>Date</th><th>Temp °C</th><th>Rain</th><th>RH</th><th>Spray</th></tr>${
      d.weather.days.map(x => `<tr><td>${esc(x.date)}</td><td>${Math.round(x.tmin)}–${Math.round(x.tmax)}</td><td>${x.rain_mm} mm (${x.rain_pct}%)</td><td>${x.rh_mean ?? '–'}%</td><td>${x.spray_ok ? '✓' : '✗'}</td></tr>`).join('')}</table>` : '';
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>KrishiKonnect Diagnostic Report</title><style>
      body{font-family:'Noto Sans','Noto Sans Devanagari',Arial,sans-serif;color:#1d2b1f;margin:28px;font-size:12px;line-height:1.5}
      h1{font-size:19px;margin:0}h2{font-size:15px;margin:12px 0 4px}h3{font-size:12.5px;margin:12px 0 4px;color:#2d5a1e;border-bottom:1px solid #dfe9d6;padding-bottom:2px}
      .meta{display:flex;flex-wrap:wrap;gap:4px 16px;margin:8px 0;padding:8px;background:#f3f8ee;border-radius:6px}
      table{border-collapse:collapse;width:100%;font-size:11px}td,th{border:1px solid #dfe9d6;padding:3px 6px;text-align:left}
      ul{margin:3px 0 3px 18px;padding:0}.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}
      .note{margin-top:16px;font-size:10px;color:#666;border-top:1px solid #ddd;padding-top:6px}img{max-width:200px;border-radius:6px}
    </style></head><body>
      <h1>KrishiKonnect — Diagnostic Report</h1>
      <div>Report ID: DX-${Date.now().toString().slice(-6)} · ${esc(now)} · Reviewed by: ${esc(d.reviewed_by)}</div>
      <div class="meta"><span><b>Case:</b> ${esc(d.case_id || '—')}</span><span><b>Crop:</b> ${esc(d.crop)}</span><span><b>Stage:</b> ${esc(d.stage || '—')}</span>
        <span><b>Place:</b> ${esc([d.place, d.state].filter(Boolean).join(', ') || '—')}</span><span><b>Area:</b> ${d.area_acres ? esc(d.area_acres) + ' acres' : '—'}</span>
        <span><b>Engine:</b> ${esc(d.engine.label)} (${esc(d.engine.model)})</span></div>
      <h3>Field observations</h3><p>${esc(d.symptoms)}</p>${d.photo ? `<img src="${d.photo}">` : ''}
      <h2>Likely cause: ${esc(r.diagnosis)}</h2>
      <p><b>Type:</b> ${esc(r.cause_type)} · <b>Certainty:</b> ${esc(r.certainty)} · <b>Severity:</b> ${esc(r.severity)}<br>${esc(r.certainty_reason)}</p>
      ${d.has_photo ? `<h3>Photo (${esc(r.image_assessment.quality)})</h3>${ul(r.image_assessment.observations)}` : ''}
      <div class="two"><div><h3>Evidence</h3>${ul(r.key_evidence)}</div><div><h3>Differential</h3>${ul(r.differential.map(x => x.name + (x.why_less_likely ? ' — ' + x.why_less_likely : '')))}</div></div>
      <h3>Confirm before treating</h3>${ul(r.field_checks)}${r.lab_test ? `<p><b>Lab test:</b> ${esc(r.lab_test)}</p>` : ''}${r.escalate_if ? `<p><b>Escalate if:</b> ${esc(r.escalate_if)}</p>` : ''}
      <h3>Management</h3><div class="two"><div><b>Cultural</b>${ul(r.cultural_control)}<b>Biological</b>${ul(r.biological_control)}</div><div><b>Chemical (only if needed)</b>${ul(r.chemical_control)}</div></div>
      ${wx}${r.spray_window ? `<p><b>Spray window:</b> ${esc(r.spray_window)}</p>` : ''}${r.weather_risk ? `<p><b>Disease risk:</b> ${esc(r.weather_risk)}</p>` : ''}
      <h3>Farmer advisory</h3><p>${esc(r.farmer_advisory)}</p>
      <h3>Agronomist notes</h3><p>${esc(r.agronomist_notes)}</p>
      ${r.warnings?.length ? `<h3>Notes</h3>${ul(r.warnings)}` : ''}
      <div class="note">AI-generated decision support reviewed by an agronomist; not a laboratory diagnosis. Use only pesticides registered for the crop in India and follow the label (Insecticides Act, 1968). Weather data: Open-Meteo (CC BY 4.0).</div>
    </body></html>`;
    const frame = el('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0', 'aria-hidden': 'true' });
    document.body.appendChild(frame);
    frame.contentDocument.open(); frame.contentDocument.write(html); frame.contentDocument.close();
    setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 1500); }, 400);
  };

  function injectStyles() {
    if ($('ag-style')) return;
    document.head.appendChild(el('style', { id: 'ag-style' }, `
      .ag-card{margin-bottom:14px}.ag-label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim,#6b7c69)}
      .ag-title{font-size:19px;font-weight:700;margin:2px 0 6px}.ag-badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
      .ag-tag{font-size:10px;padding:2px 7px;border-radius:10px;background:var(--mist,#f0f5ea);text-transform:capitalize;margin-left:4px}
      .ag-tag-f{background:#e0f2fe;color:#075985}
      .ag-src{font-size:11px;color:var(--dim,#6b7c69);margin-top:8px}
      .ag-muted{font-size:12px;color:var(--dim,#6b7c69)}
      .ag-warn{font-size:12.5px;color:#92400e;background:#fffbeb;border-radius:8px;padding:10px 12px}
      .ag-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.ag-grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px}
      @media(max-width:760px){.ag-grid,.ag-grid3{grid-template-columns:1fr}}
      .ag-h{font-weight:700;margin-bottom:6px}.ag-sub{font-weight:600;font-size:12px;margin-bottom:2px}
      .ag-chem{border-left:3px solid #d97706;padding-left:10px}
      .ag-list{margin:2px 0 0 18px;padding:0;font-size:13px}.ag-list li{margin:3px 0}
      #pipeline-steps{flex-direction:column;gap:8px}
      .ag-step{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border2,#dfe9d6);border-radius:10px;font-size:13px}
      .ag-dot{width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;background:#eef3ea}
      .ag-done .ag-dot{background:#dcfce7;color:#166534}.ag-failed .ag-dot{background:#fee2e2;color:#991b1b}.ag-skipped .ag-dot{color:#888}
      .ag-ms{font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--dim,#6b7c69)}
      .ag-wx{display:grid;grid-template-columns:repeat(7,minmax(70px,1fr));gap:6px;overflow-x:auto}
      .ag-day{border:1px solid var(--border2,#dfe9d6);border-radius:8px;padding:5px;text-align:center;font-size:11px}
      .ag-day.ok{border-color:var(--leaf,#6eb834);background:#f4faee}.ag-s{font-size:10px;margin-top:2px}
      .ag-day.ok .ag-s{color:#2f7a14}.ag-day:not(.ok) .ag-s{color:#b45309}`));
  }

  function boot() {
    injectStyles();
    initCases();
    fixHeader();
    upgradeForm();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
