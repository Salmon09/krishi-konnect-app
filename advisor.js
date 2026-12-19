/* advisor.js — KrishiAI advisor upgrade for KrishiKonnect.
 * Load AFTER the main inline script:  <script src="advisor.js"></script>  (just before </body>)
 * It replaces sendChat / setLLM / clearChat / initChatWelcome with versions that:
 *  - call the server route /api/chat (no API key in the browser)
 *  - send conversation history + farmer context (language, crop, location, stage)
 *  - show which engine actually answered, and say clearly when it is an offline answer
 *  - add voice input (speech-to-text) and read-aloud (text-to-speech) for en / hi / mr
 *  - render replies safely (HTML-escaped) with light formatting
 *  - remember the conversation on this device
 */
(function () {
  'use strict';

  const STORE_KEY = 'ka_advisor_v1';
  const SPEECH_LANG = { auto: 'en-IN', en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN' };
  const WELCOME = {
    auto: 'Namaste! I am KrishiAI. Ask me about crop diseases, pests, soil, irrigation, fertilisers, government schemes or mandi prices. You can type or tap 🎤 and speak in English, Hindi or Marathi.',
    en: 'Namaste! I am KrishiAI. Ask me about crop diseases, pests, soil, irrigation, fertilisers, government schemes or mandi prices.',
    hi: 'नमस्ते! मैं KrishiAI हूँ। फसल रोग, कीट, मिट्टी, सिंचाई, खाद, सरकारी योजनाएँ या मंडी भाव के बारे में पूछिए। आप 🎤 दबाकर बोल भी सकते हैं।',
    mr: 'नमस्कार! मी KrishiAI आहे. पीक रोग, कीड, माती, पाणी व्यवस्थापन, खते, सरकारी योजना किंवा बाजारभाव याबद्दल विचारा. 🎤 दाबून बोलूनही विचारू शकता.',
  };

  const S = {
    history: [],               // [{role, content, meta?}]
    ctx: { language: 'auto', crop: '', region: '', stage: '' },
    engine: null,              // preferred provider id from /api/chat
    providers: [],             // [{id,label,model}]
    busy: false,
    speakReplies: false,
  };

  // ── persistence ───────────────────────────────────────────
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (d) {
        S.history = Array.isArray(d.history) ? d.history.slice(-40) : [];
        Object.assign(S.ctx, d.ctx || {});
        S.engine = d.engine || null;
        S.speakReplies = !!d.speakReplies;
      }
    } catch (_) {}
  }
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        history: S.history.slice(-40), ctx: S.ctx, engine: S.engine, speakReplies: S.speakReplies,
      }));
    } catch (_) {}
  }

  // ── safe rendering ────────────────────────────────────────
  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function format(text) {
    const lines = esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').split('\n');
    let html = '', inList = false;
    for (const raw of lines) {
      const m = raw.match(/^\s*(?:[-•*]|\d+[.)])\s+(.*)$/);
      if (m) {
        if (!inList) { html += '<ul class="ka-list">'; inList = true; }
        html += `<li>${m[1]}</li>`;
      } else {
        if (inList) { html += '</ul>'; inList = false; }
        html += raw.trim() ? `<p>${raw}</p>` : '';
      }
    }
    if (inList) html += '</ul>';
    return html;
  }

  function el(tag, attrs = {}, html = '') {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (html) e.innerHTML = html;
    return e;
  }

  function time() {
    return new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  }

  function renderMsg(role, text, meta = {}) {
    const box = document.getElementById('chat-messages');
    if (!box) return null;
    const d = el('div', { class: `msg ${role}` });
    const bubble = el('div', { class: 'bubble' }, role === 'ai' ? format(text) : esc(text).replace(/\n/g, '<br>'));
    d.appendChild(bubble);
    if (role === 'ai' && meta.trace && meta.trace.length) {
      // Agent reasoning path: which tools the model chose to call, in order.
      const tr = el('details', { class: 'ka-trace' });
      tr.appendChild(el('summary', {}, `🔧 ${meta.trace.length} tool step${meta.trace.length > 1 ? 's' : ''}${meta.sources && meta.sources.length ? ' · ' + meta.sources.length + ' sources' : ''}`));
      const ol = el('ol');
      meta.trace.forEach(t => { const li = el('li'); li.textContent = t; ol.appendChild(li); });
      tr.appendChild(ol);
      if (meta.sources && meta.sources.length) {
        const src = el('div', { class: 'ka-sources' });
        src.textContent = 'Sources: ' + meta.sources.join(', ');
        tr.appendChild(src);
      }
      d.appendChild(tr);
    }

    const foot = el('div', { class: 'msg-time' });
    foot.textContent = meta.time || time();
    if (role === 'ai' && meta.source) {
      const tag = el('span', { class: 'ka-src' + (meta.offline ? ' ka-src-off' : '') });
      tag.textContent = meta.offline ? ' · offline answer (AI unreachable)' : ` · ${meta.source}${meta.fallback ? ' (fallback)' : ''}`;
      foot.appendChild(tag);
    }
    if (role === 'ai' && 'speechSynthesis' in window) {
      const sp = el('button', { class: 'ka-icon-btn', title: 'Read aloud', type: 'button' }, '🔊');
      sp.addEventListener('click', () => speak(text));
      foot.appendChild(sp);
    }
    d.appendChild(foot);
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
    return d;
  }

  function renderTyping() {
    const box = document.getElementById('chat-messages');
    const d = el('div', { class: 'msg ai', id: 'ka-typing' },
      '<div class="bubble"><span class="ka-dots"><i></i><i></i><i></i></span></div>');
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }
  function removeTyping() { document.getElementById('ka-typing')?.remove(); }

  function renderAll() {
    const box = document.getElementById('chat-messages');
    if (!box) return;
    box.innerHTML = '';
    renderMsg('ai', WELCOME[S.ctx.language] || WELCOME.auto);
    for (const m of S.history) renderMsg(m.role === 'assistant' ? 'ai' : 'user', m.content, m.meta || {});
  }

  // ── speech ────────────────────────────────────────────────
  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, '').replace(/^\s*[-•*]\s+/gm, ''));
    const lang = SPEECH_LANG[S.ctx.language] || detectLang(text);
    u.lang = lang;
    const voice = speechSynthesis.getVoices().find(v => v.lang === lang) ||
                  speechSynthesis.getVoices().find(v => v.lang.startsWith(lang.slice(0, 2)));
    if (voice) u.voice = voice;
    u.rate = 0.95;
    speechSynthesis.speak(u);
  }
  function detectLang(text) {
    return /[ऀ-ॿ]/.test(text) ? 'hi-IN' : 'en-IN';
  }

  let recog = null;
  function toggleMic(btn) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('Voice input is not supported in this browser. Try Chrome.'); return; }
    if (recog) { recog.stop(); return; }
    recog = new SR();
    recog.lang = SPEECH_LANG[S.ctx.language] || 'en-IN';
    recog.interimResults = true;
    const input = document.getElementById('chat-input');
    btn.classList.add('ka-rec');
    recog.onresult = e => {
      input.value = Array.from(e.results).map(r => r[0].transcript).join('');
      if (e.results[e.results.length - 1].isFinal) { recog.stop(); window.sendChat(); }
    };
    recog.onerror = e => { if (e.error !== 'aborted') toast('Could not hear clearly. Please try again.'); };
    recog.onend = () => { btn.classList.remove('ka-rec'); recog = null; };
    recog.start();
  }

  function toast(m) { (window.showToast || alert)(m); }

  // ── engine chips (only what the server actually has) ──────
  async function loadProviders() {
    try {
      const r = await fetch('/api/chat', { method: 'GET' });
      if (!r.ok) throw new Error();
      S.providers = (await r.json()).providers || [];
    } catch (_) { S.providers = []; }
    if (!S.providers.some(p => p.id === S.engine)) S.engine = S.providers[0]?.id || null;
    renderEngineBar();
  }

  function renderEngineBar() {
    const bar = document.querySelector('#panel-advisor .llm-bar');
    if (!bar) return;
    bar.innerHTML = '<span class="llm-label">AI Engine:</span>';
    if (!S.providers.length) {
      bar.insertAdjacentHTML('beforeend', '<span class="ka-muted">AI server not reachable — offline answers only</span>');
      return;
    }
    for (const p of S.providers) {
      const chip = el('span', { class: 'llm-chip' + (p.id === S.engine ? ' active' : ''), title: p.model, role: 'button', tabindex: '0' });
      chip.textContent = p.label;
      chip.addEventListener('click', () => window.setLLM(p.id));
      bar.appendChild(chip);
    }
    const cur = S.providers.find(p => p.id === S.engine);
    bar.insertAdjacentHTML('beforeend', `<span class="ka-active-label">✓ ${esc(cur ? cur.label : '')}</span>`);
  }

  // ── context bar (language / crop / location / stage / voice) ─
  function buildContextBar() {
    const row = document.querySelector('#panel-advisor .chat-input-row');
    if (!row || document.getElementById('ka-ctx')) return;

    const bar = el('div', { id: 'ka-ctx', class: 'ka-ctx' }, `
      <select id="ka-lang" title="Reply language">
        <option value="auto">🌐 Auto language</option>
        <option value="en">English</option>
        <option value="hi">हिंदी</option>
        <option value="mr">मराठी</option>
      </select>
      <input id="ka-crop" placeholder="Crop (e.g. Tomato)" maxlength="60" list="ka-crops">
      <datalist id="ka-crops">${['Tomato','Rice','Wheat','Cotton','Maize','Potato','Sugarcane','Soybean','Onion','Chilli','Groundnut','Grapes','Pomegranate','Tur (Pigeon pea)']
        .map(c => `<option value="${c}">`).join('')}</datalist>
      <input id="ka-region" placeholder="Village / district" maxlength="80">
      <select id="ka-stage" title="Growth stage">
        <option value="">Stage</option><option>Sowing</option><option>Seedling</option><option>Vegetative</option>
        <option>Flowering</option><option>Fruiting</option><option>Harvest</option><option>Post-harvest</option>
      </select>
      <label class="ka-toggle" title="Read replies aloud"><input type="checkbox" id="ka-speak"> 🔊</label>`);
    row.parentNode.insertBefore(bar, row);

    const bind = (id, key) => {
      const e = document.getElementById(id);
      e.value = S.ctx[key] || '';
      e.addEventListener('change', () => { S.ctx[key] = e.value.trim(); save(); if (key === 'language') renderAll(); });
    };
    bind('ka-lang', 'language'); bind('ka-crop', 'crop'); bind('ka-region', 'region'); bind('ka-stage', 'stage');
    const sp = document.getElementById('ka-speak');
    sp.checked = S.speakReplies;
    sp.addEventListener('change', () => { S.speakReplies = sp.checked; save(); });

    // mic button + Enter-without-shift sends
    const mic = el('button', { class: 'btn btn-ghost btn-sm ka-mic', type: 'button', title: 'Speak your question' }, '🎤');
    mic.addEventListener('click', () => toggleMic(mic));
    const input = document.getElementById('chat-input');
    row.insertBefore(mic, input.nextSibling);
    input.placeholder = 'Ask about diseases, pests, schemes, prices… (English / हिंदी / मराठी)';
    input.setAttribute('maxlength', '1000');
  }

  function injectStyles() {
    if (document.getElementById('ka-style')) return;
    const css = `
      .ka-ctx{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-top:1px solid var(--border2,#e5e7eb)}
      .ka-ctx select,.ka-ctx input:not([type=checkbox]){flex:1 1 110px;min-width:0;font:inherit;font-size:12px;padding:6px 8px;border:1px solid var(--border2,#d1d5db);border-radius:8px;background:transparent;color:inherit}
      .ka-toggle{display:flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;white-space:nowrap}
      .ka-mic.ka-rec{background:#dc2626;color:#fff;animation:ka-pulse 1s infinite}
      @keyframes ka-pulse{50%{opacity:.6}}
      .msg .bubble p{margin:0 0 6px}.msg .bubble p:last-child{margin:0}
      .ka-list{margin:4px 0 6px 18px;padding:0}.ka-list li{margin:2px 0}
      .ka-src{opacity:.75}.ka-src-off{color:#b45309;opacity:1}
      .ka-icon-btn{border:0;background:none;cursor:pointer;font-size:12px;margin-left:6px;padding:0;opacity:.7}
      .ka-icon-btn:hover{opacity:1}
      .ka-trace{margin:4px 0 2px;font-size:11.5px;opacity:.85;max-width:92%}.ka-trace summary{cursor:pointer}
      .ka-trace ol{margin:4px 0 4px 18px;padding:0}.ka-trace li{margin:2px 0}.ka-sources{font-family:monospace;font-size:10.5px;opacity:.8}
      .ka-muted{font-size:11px;opacity:.7;margin-left:6px}
      .ka-active-label{margin-left:auto;font-size:10px;color:var(--leaf,#16a34a);font-family:'JetBrains Mono',monospace}
      .ka-dots{display:inline-flex;gap:4px}.ka-dots i{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.4;animation:ka-b 1s infinite}
      .ka-dots i:nth-child(2){animation-delay:.15s}.ka-dots i:nth-child(3){animation-delay:.3s}
      @keyframes ka-b{50%{opacity:1;transform:translateY(-3px)}}`;
    document.head.appendChild(el('style', { id: 'ka-style' }, css));
  }

  // ── public overrides ──────────────────────────────────────
  window.setLLM = function (id) {
    if (!S.providers.some(p => p.id === id)) { toast('That engine is not configured on the server.'); return; }
    S.engine = id; save(); renderEngineBar();
  };

  window.sendChat = async function () {
    const input = document.getElementById('chat-input');
    const msg = (input?.value || '').trim();
    if (!msg || S.busy) return;
    input.value = '';
    S.busy = true;

    S.history.push({ role: 'user', content: msg, meta: { time: time() } });
    renderMsg('user', msg);
    renderTyping();

    let reply, meta;
    const payload = {
      llm: S.engine,
      context: S.ctx,
      messages: S.history.slice(-12).map(({ role, content }) => ({ role, content })),
    };
    const post = url => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok || !d.response) throw new Error(d.error || `HTTP ${r.status}`); return d; });
    try {
      let data;
      // Agent first (it decides which tools to use); plain chat if the agent is unavailable or
      // the farmer picked our own KrishiGPT engine, which does not do tool calling.
      if (S.engine !== 'krishigpt') {
        try { data = await post('/api/agent'); }
        catch (e) { console.warn('[KrishiAI] agent unavailable, using plain chat:', e.message); }
      }
      if (!data) data = await post('/api/chat');
      reply = data.response;
      meta = {
        source: data.label || data.provider, fallback: !!data.fallback, time: time(),
        trace: Array.isArray(data.trace) ? data.trace.map(t => t.summary).slice(0, 8) : [],
        sources: Array.isArray(data.sources) ? data.sources.slice(0, 6) : [],
      };
    } catch (e) {
      console.warn('[KrishiAI] backend unavailable, using offline answer:', e.message);
      reply = typeof window.getLocalAnswer === 'function'
        ? window.getLocalAnswer(msg)
        : 'The AI advisor is not reachable right now. Please check your internet connection and try again.';
      meta = { source: 'offline', offline: true, time: time() };
    }

    removeTyping();
    S.history.push({ role: 'assistant', content: reply, meta });
    renderMsg('ai', reply, meta);
    if (S.speakReplies && !meta.offline) speak(reply);
    save();
    S.busy = false;
    if (typeof window.trackVisit === 'function') window.trackVisit('chat');
  };

  window.clearChat = function () {
    S.history = []; save();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    renderAll();
  };

  window.initChatWelcome = function () { renderAll(); };

  // ── boot ──────────────────────────────────────────────────
  function boot() {
    load();
    injectStyles();
    buildContextBar();
    renderAll();
    loadProviders();
    if ('speechSynthesis' in window) speechSynthesis.getVoices(); // warm up voice list
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
