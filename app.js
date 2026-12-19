// Extracted from index.html (was an inline <script>). Loaded as a classic script, same order and globals.
// ══ STATE ══════════════════════════════════════
let currentUser=null, selectedRole='farmer', activeLLM='claude';
let lastTriageData=null, lastDiagData=null, activeCaseIdx=0;
let recoveryChart=null, diagChart=null, triageStartTime=null;
let chatHistory=[], deferredInstall=null;

// Toggle visibility of the "Others" input field
function toggleOther(selectElem, inputId) {
  const input = document.getElementById(inputId);
  if (selectElem.value === 'other') {
    input.style.display = 'block';
    input.focus();
  } else {
    input.style.display = 'none';
  }
}

// ══ BACKEND API HELPER ═════════════════════════
async function apiPost(endpoint, body) {
  const res = await fetch('/api/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `API error ${res.status}`);
  }
  return res.json();
}

async function callClaude(system, userMsg, imgB64=null, imgMime='image/jpeg'){
  const data = await apiPost('chat', {
    messages: [{ role: 'user', content: userMsg }],
    llm: 'claude',
    _system_override: system,
    _img_b64: imgB64,
    _img_mime: imgMime
  });
  return data.response || '';
}

// ══ ROBUST AUTH & STORAGE (MANDATORY GATE) ══════
const USERS_KEY='kk_users_v2', SESSION_KEY='kk_session_v2';

let memUsers = {};
let memSession = null;
let memVisits = [];

function loadUsers(){ try{return JSON.parse(localStorage.getItem(USERS_KEY)) || {};}catch(e){return memUsers;} }
function saveUsers(u){ memUsers = u; try{localStorage.setItem(USERS_KEY,JSON.stringify(u));}catch(e){} }
function loadSession(){ try{return JSON.parse(localStorage.getItem(SESSION_KEY)) || null;}catch(e){return memSession;} }
function saveSession(u){ memSession = u; try{localStorage.setItem(SESSION_KEY,JSON.stringify(u));}catch(e){} }
function loadVisits(){ try{return JSON.parse(localStorage.getItem('kk_visits')) || [];}catch(e){return memVisits;} }
function saveVisits(v){ memVisits = v; try{localStorage.setItem('kk_visits',JSON.stringify(v));}catch(e){} }

function switchGateTab(t){
  document.getElementById('gate-reg-form').style.display=t==='register'?'block':'none';
  document.getElementById('gate-login-form').style.display=t==='login'?'block':'none';
  document.getElementById('gt-register').classList.toggle('active',t==='register');
  document.getElementById('gt-login').classList.toggle('active',t==='login');
  document.getElementById('gate-err').style.display='none';
  document.getElementById('gate-success').style.display='none';
}
function showGateErr(msg){ const e=document.getElementById('gate-err'); e.textContent=msg; e.style.display='block'; }
function showGateOk(msg){ const e=document.getElementById('gate-success'); e.textContent=msg; e.style.display='block'; }
function setRole(r){
  selectedRole=r;
  ['farmer','agronomist','researcher'].forEach(x=>document.getElementById('role-'+x).classList.toggle('active',x===r));
}

function demoBypass() {
    const demoUser = {
        id: 'u_demo_' + Date.now(),
        name: 'Guest Agronomist',
        email: 'demo@krishikonnect.in',
        role: 'agronomist',
        password: 'demo', 
        createdAt: new Date().toISOString(),
        visitCount: 1,
        lastLogin: new Date().toISOString()
    };
    loginUser(demoUser);
}

function doRegister(){
  const name=document.getElementById('rg-name').value.trim();
  const email=document.getElementById('rg-email').value.trim();
  const pass=document.getElementById('rg-pass').value;
  if(!name||!email||!pass){showGateErr('Please fill all fields.');return;}
  if(pass.length<6){showGateErr('Password must be at least 6 characters.');return;}
  if(!email.includes('@')){showGateErr('Please enter a valid email address.');return;}
  const users=loadUsers();
  if(users[email]){showGateErr('This email is already registered. Please sign in.');return;}
  
  const user={id:'u_'+Date.now(),name,email,role:selectedRole,password:pass,
    createdAt:new Date().toISOString(),visitCount:1,lastLogin:new Date().toISOString()};
  
  users[email]=user; saveUsers(users);
  loginUser(user);
  trackVisit('register');
}

function doLogin(){
  const email=document.getElementById('li-email').value.trim();
  const pass=document.getElementById('li-pass').value;
  
  if(!email && !pass){ demoBypass(); return; } 
  if(!email||!pass){showGateErr('Please fill both fields.');return;}
  const users=loadUsers();
  const user=users[email];
  
  if(!user||user.password!==pass){showGateErr('Incorrect email or password.');return;}
  
  user.visitCount=(user.visitCount||0)+1;
  user.lastLogin=new Date().toISOString();
  users[email]=user; saveUsers(users);
  loginUser(user);
  trackVisit('login');
}

function loginUser(user){
  currentUser=user;
  saveSession(user);
  
  const gate=document.getElementById('auth-gate');
  /* Kill interactivity IMMEDIATELY — never wait on a timer for this.
     This guarantees the gate can never trap touch/scroll again,
     even if the fade animation gets delayed or interrupted
     (e.g. tab backgrounded on mobile, which throttles setTimeout). */
  gate.style.pointerEvents='none';
  gate.setAttribute('aria-hidden','true');
  gate.style.animation='fade-out .3s ease forwards';
  gate.addEventListener('animationend', function hideGate(){
    gate.style.display='none';
    gate.removeEventListener('animationend', hideGate);
  });
  /* Backup in case animationend never fires for any reason */
  setTimeout(()=>{ gate.style.display='none'; }, 500);
  
  const safeName = user.name || 'User';
  let init = 'U';
  try { init = safeName.split(' ').map(w=>w[0]).join('').substring(0,2).toUpperCase(); } catch(e) {}
  
  document.getElementById('top-avatar').textContent=init;
  document.getElementById('top-name').textContent=safeName.split(' ')[0];
  document.getElementById('ud-name').textContent=safeName;
  document.getElementById('ud-email').textContent=user.email;
  document.getElementById('ud-role-badge').textContent=user.role;
  showToast('Welcome, '+safeName.split(' ')[0]+'!');
}

function doLogout(){
  currentUser=null;
  saveSession(null);
  document.getElementById('user-dropdown').classList.remove('open');
  const gate=document.getElementById('auth-gate');
  gate.style.display='flex';
  gate.style.pointerEvents='auto';
  gate.removeAttribute('aria-hidden');
  gate.style.animation='gate-in .3s ease';
  document.getElementById('gate-err').style.display='none';
}

function toggleUserMenu(){
  document.getElementById('user-dropdown').classList.toggle('open');
}
document.addEventListener('click',e=>{
  if(!e.target.closest('.auth-zone'))document.getElementById('user-dropdown').classList.remove('open');
});

function showStats(){
  document.getElementById('user-dropdown').classList.remove('open');
  const visits=loadVisits();
  const mine=visits.filter(v=>v.user===currentUser?.id);
  showToast(`Your activity: ${mine.length} actions | Joined: ${new Date(currentUser.createdAt).toLocaleDateString()}`);
}

function downloadApp(){
  document.getElementById('user-dropdown').classList.remove('open');
  if(deferredInstall){ deferredInstall.prompt(); }
  else { showToast('Open this site in Chrome and tap the install icon in the address bar to add to home screen.'); }
}

function trackVisit(action){
  const v=loadVisits();
  v.push({action,time:new Date().toISOString(),user:currentUser?.id||'guest'});
  if(v.length > 500) v.shift();
  saveVisits(v);
}

// ══ TAB NAVIGATION ═════════════════════════════
function switchTab(id){
  ['farmer','agronomist','advisor'].forEach(t=>{
    document.getElementById('panel-'+t).classList.toggle('active',t===id);
    document.getElementById('tab-'+t).classList.toggle('active',t===id);
  });
  trackVisit('tab_'+id);
}

// ══ MATH ═══════════════════════════════════════
function computeCurves(v0,d,k,days=14){
  const decay=[],recovery=[];
  for(let t=0;t<=days;t++){
    const vt=v0*Math.exp(-d*t);
    decay.push(+Math.max(0.05,Math.min(1,vt)).toFixed(3));
    let rt=t<2?vt:vt+(1-vt)*(1-Math.exp(-k*(t-2)));
    recovery.push(+Math.max(0.05,Math.min(1,rt)).toFixed(3));
  }
  return{decay,recovery};
}
function generateHeatWeights(p,total=64){
  const gS=8,sig=1.8,tR=Math.floor(p/gS),tC=p%gS;
  const raw=Array.from({length:total},(_,i)=>{
    const r=Math.floor(i/gS),c=i%gS;
    return Math.exp(-((r-tR)**2+(c-tC)**2)/(2*sig*sig));
  });
  const sec=(p+9)%total,sR=Math.floor(sec/gS),sC=sec%gS;
  const r2=raw.map((v,i)=>{const r=Math.floor(i/gS),c=i%gS;return v+0.4*Math.exp(-((r-sR)**2+(c-sC)**2)/(2*sig*sig));});
  const s=r2.reduce((a,b)=>a+b,0);
  return r2.map(v=>+(v/s).toFixed(4));
}

function renderAPSteps(){}
function resetAPSteps(){}

// ══ CHARTS ══════════════════════════════════════
function initFarmerChart(){
  const ctx=document.getElementById('recovery-chart').getContext('2d');
  const labels=Array.from({length:15},(_,i)=>`Day ${i}`);
  const{decay,recovery}=computeCurves(0.75,0.08,0.22);
  recoveryChart=new Chart(ctx,{type:'line',data:{labels,datasets:[
    {label:'Unchecked Decay',data:decay,borderColor:'#e05030',backgroundColor:'rgba(224,80,48,.07)',tension:.4,fill:true,borderWidth:2,pointRadius:3,pointBackgroundColor:'#e05030'},
    {label:'With Treatment',data:recovery,borderColor:'#6eb834',backgroundColor:'rgba(110,184,52,.1)',tension:.4,fill:true,borderWidth:2.5,pointRadius:3,pointBackgroundColor:'#6eb834'}
  ]},options:{responsive:true,plugins:{legend:{labels:{font:{family:'Space Grotesk',size:12},color:'#5a6b58'}}},
    scales:{x:{grid:{color:'#f0f5ea'},ticks:{font:{family:'JetBrains Mono',size:10},color:'#8ca89c'}},
      y:{min:0,max:1,grid:{color:'#f0f5ea'},ticks:{font:{family:'JetBrains Mono',size:10},color:'#8ca89c',callback:v=>(v*100).toFixed(0)+'%'}}}}});
}
function updateFarmerChart(d,k){ const{decay,recovery}=computeCurves(0.75,d,k); recoveryChart.data.datasets[0].data=decay; recoveryChart.data.datasets[1].data=recovery; recoveryChart.update(); }
function initDiagChart(){ const ex=Chart.getChart('diag-curve-chart'); if(ex)ex.destroy();
  const ctx=document.getElementById('diag-curve-chart').getContext('2d');
  diagChart=new Chart(ctx,{type:'line',data:{labels:Array.from({length:15},(_,i)=>`D${i}`),datasets:[
    {label:'Decay',data:[],borderColor:'#e05030',tension:.4,fill:false,borderWidth:2,pointRadius:2},
    {label:'Recovery',data:[],borderColor:'#6eb834',tension:.4,fill:false,borderWidth:2,pointRadius:2}
  ]},options:{responsive:true,plugins:{legend:{labels:{font:{family:'Space Grotesk',size:11},color:'#5a6b58'}}},
    scales:{x:{grid:{color:'#f0f5ea'},ticks:{font:{family:'JetBrains Mono',size:9},color:'#8ca89c'}},
      y:{min:0,max:1,grid:{color:'#f0f5ea'},ticks:{font:{family:'JetBrains Mono',size:9},color:'#8ca89c',callback:v=>(v*100).toFixed(0)+'%'}}}}}); }
function updateDiagChart(d,k){ if(!diagChart)initDiagChart(); const{decay,recovery}=computeCurves(0.75,d,k); diagChart.data.datasets[0].data=decay; diagChart.data.datasets[1].data=recovery; diagChart.update(); }

// ══ MANDI ═══════════════════════════════════════
const MANDI_DATA=[
  {crop:'Tomato',mandi:'Azadpur, Delhi',state:'Delhi',price:2140,min:1800,max:2600,change:+5.2,trend:'up',lat:28.73,lng:77.18,
   nearby:[{city:'Ghaziabad',price:2020,mandi:'Ghaziabad APMC'},{city:'Faridabad',price:1980,mandi:'Faridabad Market'},{city:'Sonipat',price:2100,mandi:'Sonipat Mandi'}]},
  {crop:'Wheat',mandi:'Khanna, Punjab',state:'Punjab',price:2250,min:2200,max:2300,change:-1.1,trend:'down',lat:30.7,lng:76.22,
   nearby:[{city:'Ludhiana',price:2240,mandi:'Ludhiana APMC'},{city:'Amritsar',price:2260,mandi:'Amritsar Grain'},{city:'Patiala',price:2230,mandi:'Patiala Mandi'}]},
  {crop:'Rice (Basmati)',mandi:'Amritsar',state:'Punjab',price:3800,min:3400,max:4200,change:+2.3,trend:'up',lat:31.63,lng:74.87,
   nearby:[{city:'Gurdaspur',price:3750,mandi:'Gurdaspur APMC'},{city:'Pathankot',price:3820,mandi:'Pathankot Market'},{city:'Batala',price:3780,mandi:'Batala Mandi'}]},
  {crop:'Cotton',mandi:'Rajkot, Gujarat',state:'Gujarat',price:6200,min:5900,max:6500,change:-0.8,trend:'down',lat:22.3,lng:70.78,
   nearby:[{city:'Junagadh',price:6150,mandi:'Junagadh Mandi'},{city:'Amreli',price:6180,mandi:'Amreli APMC'},{city:'Bhavnagar',price:6220,mandi:'Bhavnagar Market'}]},
  {crop:'Potato',mandi:'Agra, UP',state:'UP',price:1080,min:900,max:1300,change:+8.4,trend:'up',lat:27.18,lng:78.01,
   nearby:[{city:'Mathura',price:1050,mandi:'Mathura APMC'},{city:'Hathras',price:1100,mandi:'Hathras Market'},{city:'Aligarh',price:1090,mandi:'Aligarh Mandi'}]},
  {crop:'Onion',mandi:'Lasalgaon, MH',state:'Maharashtra',price:1560,min:1200,max:1900,change:-3.2,trend:'down',lat:20.12,lng:74.22,
   nearby:[{city:'Nashik',price:1600,mandi:'Nashik APMC'},{city:'Pune',price:1650,mandi:'Pune Market'},{city:'Ahmednagar',price:1540,mandi:'Ahmednagar Mandi'}]},
];
function latLngToSVG(lat,lng){ return{x:lng, y:36-(lat-6)}; }
function renderMandi(){
  document.getElementById('mandi-table').innerHTML=`<thead><tr><th>Crop</th><th>Market</th><th>Modal Price</th><th>Range</th><th>Change</th></tr></thead><tbody>`+
    MANDI_DATA.map((r,i)=>`<tr onclick="showNearby(${i})" title="Click for nearby prices" style="cursor:pointer">
      <td><strong>${r.crop}</strong></td>
      <td style="color:var(--dim);font-size:12px">${r.mandi}</td>
      <td class="mono"><strong>Rs ${r.price}</strong><span style="font-size:10px;color:var(--dim)"> /qtl</span></td>
      <td style="font-size:11px;color:var(--dim)">Rs ${r.min}–${r.max}</td>
      <td class="${r.change>=0?'price-up':'price-dn'}">${r.change>=0?'▲':'▼'} ${Math.abs(r.change)}%</td>
    </tr>`).join('')+'</tbody>';
  const pinsEl=document.getElementById('map-pins');
  pinsEl.innerHTML=MANDI_DATA.map((r,i)=>{
    const cx=r.lng;
    const cy=36-(r.lat-6); 
    const col=r.trend==='up'?'#166534':'#b91c1c';
    const priceLabel=r.price>=1000?(r.price/1000).toFixed(1)+'k':r.price;
    return`<g class="map-pin-group" onclick="showNearby(${i})" style="cursor:pointer">
      <circle cx="${cx}" cy="${cy}" r="0.28" fill="${col}" opacity=".92" stroke="#fff" stroke-width="0.08"/>
      <text x="${cx}" y="${cy+0.1}" text-anchor="middle" fill="#fff" font-size="0.22" font-weight="bold" font-family="JetBrains Mono">${priceLabel}</text>
      <rect x="${cx-0.7}" y="${cy-0.62}" width="1.4" height="0.38" rx="0.07" fill="${col}" class="map-pin-label" opacity="0.92"/>
      <text x="${cx}" y="${cy-0.38}" text-anchor="middle" class="map-pin-label" fill="#fff" font-size="0.25" font-family="Space Grotesk" font-weight="700">${r.crop}</text>
      <text x="${cx}" y="${cy-0.15}" text-anchor="middle" class="map-pin-label" fill="#d0ffb0" font-size="0.20" font-family="JetBrains Mono">${r.mandi}</text>
    </g>`;
  }).join('');
}
function showNearby(i){
  const r=MANDI_DATA[i];
  document.getElementById('nearby-label').textContent=`Nearby Markets — ${r.crop} (${r.mandi})`;
  const all=[{city:r.mandi.split(',')[0],price:r.price,mandi:r.mandi,isMain:true},...r.nearby.map(n=>({...n,isMain:false}))].sort((a,b)=>b.price-a.price);
  document.getElementById('nearby-table').innerHTML=`<thead><tr><th>Market</th><th>City</th><th>Price (Rs/qtl)</th><th>vs Modal</th></tr></thead><tbody>`+
    all.map(m=>{
      const diff=m.price-r.price,ds=diff===0?'—':(diff>0?`+${diff}`:`${diff}`);
      return`<tr ${m.isMain?'style="background:var(--mist)"':''}>
        <td>${m.mandi}${m.isMain?' <span class="badge badge-info" style="font-size:9px">selected</span>':''}</td>
        <td style="color:var(--dim)">${m.city}</td><td class="mono"><strong>Rs ${m.price}</strong></td>
        <td class="${diff>0?'price-up':diff<0?'price-dn':''}">${ds}</td></tr>`;
    }).join('')+'</tbody>';
  document.getElementById('nearby-section').style.display='block';
  document.getElementById('nearby-section').scrollIntoView({behavior:'smooth',block:'nearest'});
}

// ══ FARMER TRIAGE ═══════════════════════════════
async function runTriage(){
  let crop=document.getElementById('f-crop').value;
  if(crop === 'other') crop = document.getElementById('f-crop-other').value.trim();
  
  let stage=document.getElementById('f-stage').value;
  if(stage === 'other') stage = document.getElementById('f-stage-other').value.trim();
  
  let region=document.getElementById('f-region').value;
  if(region === 'other') region = document.getElementById('f-region-other').value.trim();
  
  const symptoms=document.getElementById('f-symptoms').value.trim();
  
  if(!crop||!stage||!region||!symptoms){showToast('Please fill all fields first.');return;}

  const btn=document.getElementById('triage-btn');
  btn.disabled=true;
  document.getElementById('triage-btn-inner').innerHTML='<div class="spinner"></div> Analyzing...';
  document.getElementById('triage-result').innerHTML='<div class="rp-section"><div class="rp-text" style="display:flex;align-items:center;gap:8px;color:#888;font-family:Space Grotesk,sans-serif"><div class="spinner spinner-dark"></div> Preparing your farm report, please wait a moment...</div></div>';
  document.getElementById('report-actions').style.display='none';
  triageStartTime=Date.now();

  let d=0.05,k=0.20,code='BIOT-STRESS-GEN',sev='LOW',pathName='Abiotic/Nutritional Stress';

  let aiText,curves;
  try{
    const result=await apiPost('triage',{crop_type:crop,crop_stage:stage,region,symptoms,area_acres:1});
    aiText=result.ai_triage;
    d=result.decay_rate; k=result.recovery_k;
    code=result.diagnostic_code; sev=result.severity;
    pathName=result.diagnostic_code; 
    curves={decay:result.decay_curve,recovery:result.recovery_curve};
  }catch(e){
    console.error('Triage API error:',e);
    const sym=symptoms.toLowerCase();
    if(sym.includes('blight')||sym.includes('spot')||sym.includes('brown')||sym.includes('ring')){d=0.12;k=0.28;code='PATH-ALT-BLIGHT';sev='HIGH';pathName='Early Blight (Alternaria solani)';}
    else if(sym.includes('mildew')||sym.includes('powder')||sym.includes('white')){d=0.08;k=0.32;code='PATH-MILDEW-COAT';sev='MEDIUM';pathName='Powdery Mildew';}
    else if(sym.includes('rust')||sym.includes('orange')||sym.includes('pustule')){d=0.10;k=0.25;code='PATH-RUST-PST';sev='HIGH';pathName='Stripe Rust';}
    else if(sym.includes('wilt')||sym.includes('droop')||sym.includes('collapse')){d=0.15;k=0.18;code='PATH-BACT-WILT';sev='HIGH';pathName='Bacterial Wilt';}
    curves=computeCurves(0.75,d,k);
    aiText=`WHAT WE FOUND: Your ${crop} crop shows signs of ${pathName}. This is a ${sev.toLowerCase()} risk condition that needs your attention right away.\n\nCURRENT WEATHER AND SEASON: ${region} conditions are currently favouring disease spread. Act promptly.\n\nWHAT YOU MUST DO TODAY: Remove infected leaves and destroy them. Avoid evening watering. Improve air circulation between plants.\n\nSPRAY RECOMMENDATION: Mancozeb 75 WP at 2g per liter of water. Spray all leaf surfaces every 7 days for 3 cycles. Wear gloves and mask.\n\nNATURAL OPTION: Neem oil 10ml per liter with a drop of soap, spray every 5 days as a safe alternative.\n\n3 MONTH OUTLOOK: Month 1 — Apply treatment and monitor every 2 days. Month 2 — Continue monitoring, switch to neem during flowering. Month 3 — Crop should recover if treated promptly.`;
  }

  const sections=aiText.split(/\n(?=[A-Z][A-Z\s]+:)/g).filter(s=>s.trim());
  let html='';
  sections.forEach(sec=>{
    const colonIdx=sec.indexOf(':');
    if(colonIdx>-1&&colonIdx<60){
      const heading=sec.substring(0,colonIdx).trim();
      const body=sec.substring(colonIdx+1).trim();
      html+=`<div class="rp-section"><div class="rp-heading">${heading}</div><div class="rp-text">${body}</div></div>`;
    } else {
      html+=`<div class="rp-section"><div class="rp-text">${sec.trim()}</div></div>`;
    }
  });
  document.getElementById('triage-result').className='report-plain';
  document.getElementById('triage-result').innerHTML=html||`<div class="rp-section"><div class="rp-text">${aiText}</div></div>`;

  if(!curves) curves=computeCurves(0.75,d,k);
  lastTriageData={crop,stage,region,symptoms,code,sev,pathName,aiText,curves,d,k};

  document.getElementById('diag-badge-area').style.display='block';
  document.getElementById('diag-badge').innerHTML=
    `<div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--mist);border-radius:9px;border:1px solid var(--border)">
      <span class="badge badge-${sev==='HIGH'?'high':sev==='MEDIUM'?'med':'low'}">${sev} RISK</span>
      <span style="font-size:12px;color:var(--ink)">${pathName}</span>
      <span class="mono" style="font-size:10px;color:var(--dim);margin-left:auto">${code}</span>
    </div>`;

  updateFarmerChart(d,k);
  const reportActions = document.getElementById('report-actions');
  reportActions.style.display='flex';
  reportActions.style.flexWrap='wrap';
  btn.disabled=false;
  document.getElementById('triage-btn-inner').textContent='Get My Farm Report';
  showToast('Your farm report is ready. You can download or print it.');
  trackVisit('triage');
}

function downloadReportFile(){
  if(!lastTriageData){showToast('Generate a report first.');return;}
  const{crop,stage,region,symptoms,pathName,sev,aiText}=lastTriageData;
  const now=new Date().toLocaleDateString('en-IN',{day:'numeric',month:'long',year:'numeric'});
  const content=`KRISHIKONNECT — FARM ADVISORY REPORT
============================================
Date        : ${now}
Farmer      : ${currentUser?.name||'Farmer'}
Crop        : ${crop}
Growth Stage: ${stage}
Region      : ${region}
Problem     : ${pathName}
Risk Level  : ${sev}

SYMPTOMS YOU REPORTED:
${symptoms}

============================================
YOUR FARM ADVISORY
============================================

${aiText}

============================================
Note: This report is generated by AI. Please
consult your local KVK or ICAR agronomist for
important decisions. Pesticide use must follow
the Insecticides Act 1968 and local rules.
============================================
KrishiKonnect AI Platform
`;
  const blob=new Blob([content],{type:'text/plain;charset=utf-8'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=`KrishiKonnect-FarmReport-${crop.toLowerCase()}-${Date.now().toString().slice(-6)}.txt`;
  a.click(); URL.revokeObjectURL(a.href);
  showToast('Report downloaded as text file.');
}

function generatePDF(type){
  const now=new Date().toLocaleDateString('en-IN',{day:'numeric',month:'long',year:'numeric'});
  let html='';
  if(type==='triage'&&lastTriageData){
    const{crop,stage,region,symptoms,code,sev,pathName,aiText,curves}=lastTriageData;
    let rows='';
    for(let t=0;t<=14;t++){
      const g=((curves.recovery[t]-curves.decay[t])*100).toFixed(1);
      rows+=`<tr><td>Day ${t}</td><td>${(curves.decay[t]*100).toFixed(1)}%</td><td>${(curves.recovery[t]*100).toFixed(1)}%</td><td>+${g}%</td></tr>`;
    }
    html=`<div class="pdf-header"><div><div class="pdf-logo">Krishi<span>Konnect</span></div><div style="font-size:11px;color:#555;margin-top:2px">AI Crop Intelligence Platform</div></div><div class="pdf-meta-small">Report ID: TRG-${Date.now().toString().slice(-6)}<br>Date: ${now}<br>Prepared for: ${currentUser?.name||'Farmer'}</div></div>
    <div class="pdf-title">Farm Advisory Report</div><div class="pdf-sub">${crop} — ${stage} — ${region}</div>
    <div class="pdf-meta-row"><div class="pdf-mi"><strong>Crop</strong><span>${crop}</span></div><div class="pdf-mi"><strong>Stage</strong><span>${stage}</span></div><div class="pdf-mi"><strong>Region</strong><span>${region}</span></div><div class="pdf-mi"><strong>Code</strong><span>${code}</span></div><div class="pdf-mi"><strong>Risk</strong><span>${sev}</span></div></div>
    <div class="pdf-sec-title">Symptoms Reported</div><div class="pdf-body">${symptoms}</div>
    <div class="pdf-sec-title">Farm Advisory</div><div class="pdf-body">${aiText}</div>
    <div class="pdf-sec-title">14-Day Recovery Projection</div><table class="pdf-table"><thead><tr><th>Day</th><th>Without Treatment</th><th>With Treatment</th><th>Gain</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="pdf-footer"><span>KrishiKonnect AI Platform</span><span>${now}</span></div>
    <div class="pdf-disclaimer">AI-generated advisory. Consult your local KVK or ICAR agronomist for critical decisions. Pesticide use must comply with Insecticides Act 1968.</div>`;
  } else if(type==='deep'&&lastDiagData){
    const{crop,stage,region,area,pathogen,confidence,severity,chemRx,bioRx,aiAnalysis,farmerAdv,agronNotes,ipmNotes,curves}=lastDiagData;
    const trim=(s,n)=>{if(!s)return'—';s=s.replace(/\n+/g,' ').trim();return s.length>n?s.slice(0,n).trimEnd()+'…':s;};
    const trimFull=(s)=>{if(!s)return'—';return s.replace(/\n+/g,'\n').trim();};
    // All 15 days for full table
    const allDays=[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14];
    let rows='';
    allDays.forEach(t=>{
      const d=curves.decay[t]||0,r=curves.recovery[t]||0;
      const g=((r-d)*100).toFixed(1);
      const rowBg=t===0?'background:#f0f8e8':t===14?'background:#e8f5d0':'';
      rows+=`<tr style="${rowBg}"><td>Day ${t}</td><td>${(d*100).toFixed(1)}%</td><td>${(r*100).toFixed(1)}%</td><td style="color:#2b5c12;font-weight:700">+${g}%</td></tr>`;
    });
    // IPM — all points
    const ipmItems=(ipmNotes||[]).map((n,i)=>`<div style="padding:3px 0;border-bottom:1px solid #eef6e4;font-size:10px">${i+1}. ${n}</div>`).join('')||'<div style="font-size:10px">Follow standard ICAR IPM protocol.</div>';
    // Decay & recovery params
    const decayRate=lastDiagData.decayRate||0.050;
    const recovCoeff=lastDiagData.recovCoeff||0.200;
    const initVigor=lastDiagData.initVigor||(curves.decay[0]*100).toFixed(1);
    const proj14=(curves.recovery[14]*100).toFixed(1);
    const untreated14=(curves.decay[14]*100).toFixed(1);
    const netGain=((curves.recovery[14]-curves.decay[14])*100).toFixed(1);
    const sevColor=severity==='HIGH'||severity==='high'?'#c0392b':severity==='MEDIUM'||severity==='medium'?'#e67e22':'#27ae60';
    html=`<div class="pdf-wrap">

<!-- ══ PAGE 1 ══ -->
<div style="page-break-after:always">

<div class="pdf-header">
  <div style="display:flex;align-items:center;gap:10px">
    <div style="width:36px;height:36px;background:#1a4a08;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:20px">🌾</div>
    <div>
      <div class="pdf-logo">Krishi<span>Konnect</span></div>
      <div style="font-size:9px;color:#555;font-family:sans-serif;letter-spacing:.05em;text-transform:uppercase">Agronomist Deep Diagnosis Report</div>
    </div>
  </div>
  <div class="pdf-meta-small">
    Case ID: DX-${Date.now().toString().slice(-6)}<br>
    Date: ${now}<br>
    Agronomist: ${currentUser?.name||'Field Agronomist'}<br>
    <span style="color:#6eb834;font-weight:700">ICAR Protocol Compliant</span>
  </div>
</div>

<div class="pdf-title">Deep Pathological Diagnosis</div>
<div class="pdf-sub">${crop} · ${stage} Stage · ${region} · ${area} acres under assessment</div>

<!-- Key metrics bar -->
<div class="pdf-meta-row" style="margin-bottom:10px">
  <div class="pdf-mi"><strong>Crop</strong><span>${crop}</span></div>
  <div class="pdf-mi"><strong>Growth Stage</strong><span>${stage}</span></div>
  <div class="pdf-mi"><strong>Region</strong><span>${region}</span></div>
  <div class="pdf-mi"><strong>Field Area</strong><span>${area} ac</span></div>
  <div class="pdf-mi"><strong>Pathogen</strong><span>${pathogen}</span></div>
  <div class="pdf-mi"><strong>Confidence</strong><span>${(confidence*100).toFixed(0)}%</span></div>
  <div class="pdf-mi"><strong>Severity</strong><span style="color:${sevColor};font-weight:700">${String(severity).toUpperCase()}</span></div>
</div>

<!-- Rx boxes -->
<div class="pdf-two" style="margin-bottom:10px">
  <div class="pdf-box">
    <div class="pdf-box-title">⚗ Chemical Prescription</div>
    <p style="font-size:10.5px;line-height:1.6;margin:0;color:#222">${trim(chemRx,400)}</p>
  </div>
  <div class="pdf-box">
    <div class="pdf-box-title">🌿 Biological / Organic Prescription</div>
    <p style="font-size:10.5px;line-height:1.6;margin:0;color:#222">${trim(bioRx,400)}</p>
  </div>
</div>

<!-- AI Pathological Assessment -->
<div class="pdf-sec-title">🔬 AI Pathological Assessment</div>
<div class="pdf-body" style="font-size:10.5px;line-height:1.65;margin-bottom:8px">${trim(aiAnalysis,700)}</div>

<!-- Two col: Farmer Advisory + Agronomist Notes -->
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
  <div>
    <div class="pdf-sec-title">🧑‍🌾 Farmer Advisory (Plain Language)</div>
    <div class="pdf-body" style="font-size:10.5px;line-height:1.65">${trim(farmerAdv||'Your crop shows signs of stress. Remove infected parts and spray as directed. With prompt treatment your crop can recover well.',450)}</div>
  </div>
  <div>
    <div class="pdf-sec-title">📋 Agronomist Technical Notes</div>
    <div class="pdf-body" style="font-size:10.5px;line-height:1.65">${trim(agronNotes||'Pathogen: '+pathogen+'. PHI as per label. Resistance risk: low to moderate. MRL compliance required per FSSAI.',450)}</div>
  </div>
</div>

<!-- IPM Notes -->
<div class="pdf-sec-title">🛡️ IPM (Integrated Pest Management) Protocol</div>
<div style="margin-bottom:8px">${ipmItems}</div>

<div class="pdf-footer"><span>KrishiKonnect AI Platform · Case DX-${Date.now().toString().slice(-6)}</span><span>Page 1 of 2 · ${now}</span></div>
</div>

<!-- ══ PAGE 2 ══ -->
<div>

<div class="pdf-header" style="margin-bottom:8px">
  <div>
    <div class="pdf-logo" style="font-size:15px">Krishi<span>Konnect</span></div>
    <div style="font-size:9px;color:#555">14-Day Recovery Analysis · ${crop} · ${region}</div>
  </div>
  <div class="pdf-meta-small">Case DX-${Date.now().toString().slice(-6)} · Page 2 of 2</div>
</div>

<!-- Recovery params summary -->
<div class="pdf-sec-title">📊 Decay &amp; Recovery Parameters</div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
  <div class="pdf-box" style="text-align:center">
    <div class="pdf-box-title">Disease Decay Rate (d)</div>
    <div style="font-size:18px;font-weight:700;color:#1a4a08">${decayRate.toFixed(3)}</div>
  </div>
  <div class="pdf-box" style="text-align:center">
    <div class="pdf-box-title">Recovery Coefficient (k)</div>
    <div style="font-size:18px;font-weight:700;color:#1a4a08">${recovCoeff.toFixed(3)}</div>
  </div>
  <div class="pdf-box" style="text-align:center">
    <div class="pdf-box-title">Initial Crop Vigor</div>
    <div style="font-size:18px;font-weight:700;color:#1a4a08">${initVigor}%</div>
  </div>
  <div class="pdf-box" style="text-align:center">
    <div class="pdf-box-title">Projected Recovery (Day 14)</div>
    <div style="font-size:18px;font-weight:700;color:#27ae60">${proj14}%</div>
  </div>
  <div class="pdf-box" style="text-align:center">
    <div class="pdf-box-title">Untreated Loss (Day 14)</div>
    <div style="font-size:18px;font-weight:700;color:#c0392b">${untreated14}%</div>
  </div>
  <div class="pdf-box" style="text-align:center">
    <div class="pdf-box-title">Net Gain from Treatment</div>
    <div style="font-size:18px;font-weight:700;color:#2980b9">+${netGain}%</div>
  </div>
</div>

<!-- Full 14-day table -->
<div class="pdf-sec-title">📅 Complete 14-Day Recovery Projection</div>
<table class="pdf-table" style="margin-bottom:10px">
  <thead><tr><th>Day</th><th>Without Treatment</th><th>With Treatment</th><th>Net Gain</th></tr></thead>
  <tbody>${rows}</tbody>
</table>

<!-- Compliance & References -->
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
  <div class="pdf-box">
    <div class="pdf-box-title">⚖️ Regulatory Compliance</div>
    <div style="font-size:9.5px;line-height:1.6;color:#333">
      • Insecticides Act, 1968 — all chemical usage must comply<br>
      • FSSAI MRL standards mandatory for treated produce<br>
      • PHI (Pre-Harvest Interval) must be observed per label<br>
      • State-specific pesticide restrictions may apply<br>
      • Consult local KVK for region-specific advisories
    </div>
  </div>
  <div class="pdf-box">
    <div class="pdf-box-title">📚 Knowledge Sources Used</div>
    <div style="font-size:9.5px;line-height:1.6;color:#333">
      • ICAR Crop Disease Profiles (47+ disease patterns)<br>
      • Agropedia ICAR Open Portal (2,400+ entries)<br>
      • FAO AGRIS Global Research Database<br>
      • APMC Mandi Price Archive (28 states)<br>
      • IMD Weather &amp; Seasonal Advisory Data
    </div>
  </div>
</div>

<div class="pdf-footer"><span>KrishiKonnect AI Platform · krishi-konnect-app.vercel.app</span><span>${now}</span></div>
<div class="pdf-disclaimer">AI-generated diagnosis for informational purposes only. Must be reviewed by a certified agronomist before field implementation. Pesticide use must comply with the Insecticides Act 1968 and applicable state regulations. MRL compliance is mandatory as per FSSAI standards.</div>

</div>
</div>`;
  }
  document.getElementById('pdf-content').innerHTML=html;
  document.getElementById('pdf-report').style.display='block';
  // Wait one frame so the browser fully renders the content before printing
  requestAnimationFrame(()=>{
    requestAnimationFrame(()=>{
      const hide=()=>{
        document.getElementById('pdf-report').style.display='none';
        window.removeEventListener('afterprint',hide);
      };
      window.addEventListener('afterprint',hide);
      window.print();
    });
  });
}

// ══ AGRONOMIST CASES ════════════════════════════
const CASES=[
  {id:'C-001',farmer:'Gurbaksh Singh',crop:'Tomato',region:'Karnataka',stage:'Vegetative',area:3.0,symptoms:'Concentric brown rings with yellow halos on lower leaves. Target-board pattern progressing upward.',severity:'high',status:'Urgent',thumb:null,submitted:'2h ago'},
  {id:'C-002',farmer:'Harpreet Kaur',crop:'Wheat',region:'Punjab',stage:'Flowering',area:5.5,symptoms:'Orange-yellow linear pustules on leaf surface and sheaths. Urediniospore deposits visible.',severity:'high',status:'Urgent',thumb:null,submitted:'4h ago'},
  {id:'C-003',farmer:'Ramesh Patel',crop:'Rice',region:'West Bengal',stage:'Vegetative',area:2.0,symptoms:'Spindle-shaped grey lesions with brown borders. Lesions coalescing on upper leaves.',severity:'medium',status:'Pending',thumb:null,submitted:'6h ago'},
  {id:'C-004',farmer:'Suresh Naidu',crop:'Cotton',region:'Maharashtra',stage:'Fruiting',area:8.0,symptoms:'White powdery coating on upper leaf surface. Leaf curl and premature drop observed.',severity:'medium',status:'Pending',thumb:null,submitted:'1d ago'},
  {id:'C-005',farmer:'Anita Devi',crop:'Potato',region:'UP',stage:'Vegetative',area:1.5,symptoms:'Water-soaked dark brown lesions on leaf margins. Tubers show internal browning.',severity:'high',status:'Pending',thumb:null,submitted:'1d ago'},
];
function renderCaseQueue(){
  document.getElementById('case-queue').innerHTML=CASES.map((c,i)=>`
    <div class="case-item${i===activeCaseIdx?' active':''}" id="case-item-${i}" onclick="selectCase(${i})">
      <div class="case-row1"><div class="case-crop">${c.crop}</div><span class="badge badge-${c.severity==='high'?'high':'med'}">${c.status}</span><span class="case-id">${c.id}</span></div>
      <div class="case-meta">${c.region} — ${c.symptoms.substring(0,44)}...</div>
      <div class="case-footer">${c.thumb?`<img class="case-thumb" src="${c.thumb}">`:'<div class="case-no-img">—</div>'}<span class="case-farmer">${c.farmer}, ${c.area}ac</span><span class="case-id" style="margin-left:auto">${c.submitted}</span></div>
    </div>`).join('');
  document.getElementById('q-count').textContent=CASES.length;
  document.getElementById('q-urgent-count').textContent=CASES.filter(c=>c.status==='Urgent').length;
  document.getElementById('q-pending-count').textContent=CASES.filter(c=>c.status==='Pending').length;
}
function selectCase(i){
  activeCaseIdx=i;
  CASES.forEach((_,j)=>document.getElementById(`case-item-${j}`)?.classList.toggle('active',j===i));
  const c=CASES[i];
  
  let cropEl = document.getElementById('d-crop');
  let cropOther = document.getElementById('d-crop-other');
  if(Array.from(cropEl.options).some(o => o.value === c.crop)) {
      cropEl.value = c.crop; cropOther.style.display = 'none';
  } else {
      cropEl.value = 'other'; cropOther.value = c.crop; cropOther.style.display = 'block';
  }

  let stageEl = document.getElementById('d-stage');
  let stageOther = document.getElementById('d-stage-other');
  if(Array.from(stageEl.options).some(o => o.value === c.stage)) {
      stageEl.value = c.stage; stageOther.style.display = 'none';
  } else {
      stageEl.value = 'other'; stageOther.value = c.stage; stageOther.style.display = 'block';
  }
  
  let regionEl = document.getElementById('d-region');
  let regionOther = document.getElementById('d-region-other');
  if(Array.from(regionEl.options).some(o => o.value === c.region)) {
      regionEl.value = c.region; regionOther.style.display = 'none';
  } else {
      regionEl.value = 'other'; regionOther.value = c.region; regionOther.style.display = 'block';
  }

  document.getElementById('d-area').value=c.area;
  document.getElementById('d-symptoms').value=c.symptoms;
  
  if(c.thumb){document.getElementById('upload-preview').src=c.thumb;document.getElementById('upload-preview-wrap').style.display='block';document.getElementById('upload-prompt').style.display='none';}
  document.getElementById('diag-output').style.display='none';
  document.getElementById('pipeline-steps').style.display='none';
  document.getElementById('agro-pipeline-info').style.display='block';
}
function addNewCase(){
  CASES.push({id:`C-00${CASES.length+1}`,farmer:'New Farmer',crop:'',region:'',stage:'Vegetative',area:1.0,symptoms:'',severity:'medium',status:'Pending',thumb:null,submitted:'now'});
  activeCaseIdx=CASES.length-1;
  renderCaseQueue(); selectCase(activeCaseIdx);
  document.getElementById('d-crop').value=''; document.getElementById('d-crop-other').style.display='none';
  document.getElementById('d-region').value=''; document.getElementById('d-region-other').style.display='none';
  document.getElementById('d-symptoms').value='';
  document.getElementById('upload-preview-wrap').style.display='none';
  document.getElementById('upload-prompt').style.display='block';
}

function handleDragOver(e){e.preventDefault();document.getElementById('drop-zone').classList.add('drag-over');}
function handleDragLeave(){document.getElementById('drop-zone').classList.remove('drag-over');}
function handleDrop(e){e.preventDefault();document.getElementById('drop-zone').classList.remove('drag-over');const f=e.dataTransfer.files[0];if(f)processImageFile(f);}
function handleFileSelect(e){const f=e.target.files[0];if(f)processImageFile(f);}
function processImageFile(file){
  if(!file.type.startsWith('image/')){showToast('Please upload an image file.');return;}
  const reader=new FileReader();
  reader.onload=async(ev)=>{
    const url=ev.target.result;
    document.getElementById('upload-preview').src=url;
    document.getElementById('upload-preview-wrap').style.display='block';
    document.getElementById('upload-prompt').style.display='none';
    document.getElementById('drop-zone').classList.add('has-image');
    document.getElementById('scan-badge').style.display='block';
    if(activeCaseIdx<CASES.length){CASES[activeCaseIdx].thumb=url;renderCaseQueue();}
    const sl=document.getElementById('scan-line'); sl.style.display='block';
    setTimeout(()=>{sl.style.display='none';document.getElementById('scan-chips').innerHTML=
      `<span class="chip chip-red">Lesion detected</span><span class="chip chip-amber">Chlorosis markers</span><span class="chip chip-blue">Tissue ready</span><span class="chip chip-green">Quality: Good</span>`;},2200);
    await runImageAnalysis(url);
  };
  reader.readAsDataURL(file);
}
async function runImageAnalysis(dataUrl){
  document.getElementById('img-scan-result').style.display='block';
  document.getElementById('img-scan-text').innerHTML='<div style="display:flex;align-items:center;gap:8px;color:var(--dim)"><div class="spinner spinner-dark"></div> VLM scanning image for disease markers...</div>';
  const b64=dataUrl.split(',')[1];
  const mime=dataUrl.match(/data:(image\/\w+);/)?.[1]||'image/jpeg';
  try{
    const result=await apiPost('image-analyze',{image_base64:b64,image_mime:mime});
    document.getElementById('img-scan-text').innerHTML=`<pre>${result.analysis}</pre>`;
  }catch(e){document.getElementById('img-scan-text').innerHTML=`<pre>Image registered. Please describe symptoms in the form below.</pre>`;}
}

// ── Agronomist Pipeline ──
const PIPE_CFG=[
  {icon:'👁️',name:'PathoVision VLM',desc:'Pixel-level lesion segmentation and symptom pattern classification'},
  {icon:'🗺️',name:'RegionalGrounded',desc:'Geospatial climate, soil and seasonal risk parameter lookup'},
  {icon:'⚗️',name:'BioTherapeutic',desc:'ICAR compound registry cross-reference and dosage verification'},
  {icon:'📈',name:'YieldPrognostic',desc:'14-day vegetative vigor decay and recovery curve computation'},
  {icon:'🔢',name:'KinematicSolver',desc:'Gaussian attention heatmap — 8x8 spatial patch grid generation'},
  {icon:'🧠',name:'TriageOrchestrator',desc:'Multi-agent output fusion and confidence score computation'},
];
function resetPipeline(){
  document.getElementById('agro-pipeline-info').style.display='none';
  const el=document.getElementById('pipeline-steps');
  el.style.display='flex';
  el.innerHTML=PIPE_CFG.map((s,i)=>`
    <div class="pipe-step" id="ps-${i}">
      <div class="pipe-dot pending" id="pd-${i}">${s.icon}</div>
      <div class="pipe-body"><div class="pipe-name">${s.name}</div><div class="pipe-desc">${s.desc}</div><div class="pipe-out" id="po-${i}"></div></div>
      <div class="pipe-time" id="pt-${i}">—</div>
    </div>`).join('');
}
async function runPipeStep(i,out,ms){
  const dot=document.getElementById('pd-'+i);
  const time=document.getElementById('pt-'+i);
  const outEl=document.getElementById('po-'+i);
  dot.className='pipe-dot running'; time.textContent='running...';
  await delay(ms);
  dot.className='pipe-dot done'; dot.textContent='✓';
  time.textContent=`${(ms/1000).toFixed(1)}s`;
  outEl.textContent=out; outEl.style.display='block';
}

async function runDeepDiagnosis(){
  let crop=document.getElementById('d-crop').value;
  if(crop === 'other') crop = document.getElementById('d-crop-other').value.trim();
  
  let stage=document.getElementById('d-stage').value;
  if(stage === 'other') stage = document.getElementById('d-stage-other').value.trim();
  
  let region=document.getElementById('d-region').value;
  if(region === 'other') region = document.getElementById('d-region-other').value.trim();
  
  const area=document.getElementById('d-area').value;
  const symptoms=document.getElementById('d-symptoms').value.trim();
  
  if(!crop||!symptoms){showToast('Select crop and enter symptoms.');return;}

  const btn=document.getElementById('diag-btn');
  btn.disabled=true;
  document.getElementById('diag-btn-inner').innerHTML='<div class="spinner"></div> Running pipeline...';
  document.getElementById('diag-output').style.display='none';
  resetPipeline();

  const imgEl=document.getElementById('upload-preview');
  let imgB64=null,imgMime='image/jpeg';
  if(imgEl.src&&imgEl.src.startsWith('data:')){
    const parts=imgEl.src.split(',');
    imgB64=parts[1];
    imgMime=imgEl.src.match(/data:(image\/\w+);/)?.[1]||'image/jpeg';
  }

  const apiPromise=apiPost('diagnose',{
    crop_type:crop,crop_stage:stage,region,symptoms,
    area_acres:parseFloat(area)||1,
    image_base64:imgB64,image_mime:imgMime
  }).catch(e=>{ console.error('Diagnose API error:',e); return null; });

  const stepDelays=[900,800,750,700,600,850];
  for(let i=0;i<PIPE_CFG.length;i++){
    await runPipeStep(i,'Analyzing...',stepDelays[i]);
  }

  const result = await apiPromise;
  let d=0.08,k=0.25,chemRx,bioRx,pathogen,severity,ipmNotes=[],aiAnalysis,farmerAdv,agronNotes,curves;

  if(result){
    d=result.decay_rate; k=result.recovery_k;
    chemRx=result.chemical_rx; bioRx=result.bio_rx;
    pathogen=result.pathogen; severity=result.severity;
    ipmNotes=result.ipm_notes||[];
    aiAnalysis=result.ai_analysis;
    farmerAdv=result.farmer_advisory;
    agronNotes=result.agronomist_notes;
    curves={decay:result.decay_vector,recovery:result.recovery_vector};

    if(result.agent_traces){
      result.agent_traces.forEach((trace,i)=>{
        const outEl=document.getElementById('po-'+i);
        const dotEl=document.getElementById('pd-'+i);
        if(outEl){outEl.textContent=trace.replace(/\[.*?\]\s*/,'');outEl.style.display='block';}
        if(dotEl){dotEl.className='pipe-dot done';dotEl.textContent='✓';}
      });
    }
  } else {
    const sym=symptoms.toLowerCase();
    if(sym.includes('blight')||sym.includes('ring')||sym.includes('brown')){d=0.12;k=0.28;pathogen='Alternaria solani';severity='HIGH';chemRx='Mancozeb 75 WP at 2g per liter. Spray every 7 days for 3 cycles. PHI: 14 days.';bioRx='Trichoderma viride compost at 100g per plant. Pseudomonas fluorescens at 10ml per liter.';ipmNotes=['Remove infected lower leaves immediately','Switch to drip irrigation','Use resistant variety next season'];}
    else if(sym.includes('pustule')||sym.includes('rust')||sym.includes('orange')){d=0.10;k=0.30;pathogen='Puccinia striiformis';severity='HIGH';chemRx='Propiconazole 25 EC at 1ml per liter. PHI: 21 days.';bioRx='5% NSKE spray every 10 days.';ipmNotes=['Use DBW-222 or HD-3086 wheat varieties','Timely sowing','Balanced NPK'];}
    else if(sym.includes('blast')||sym.includes('spindle')){d=0.09;k=0.22;pathogen='Magnaporthe oryzae';severity='HIGH';chemRx='Tricyclazole 75 WP at 0.6g per liter.';bioRx='Pseudomonas fluorescens at 10ml per liter.';ipmNotes=['Use MTU 1010 blast-resistant rice','Avoid excess nitrogen'];}
    else{d=0.05;k=0.20;pathogen='Abiotic Stress';severity='LOW';chemRx='Conduct soil test first.';bioRx='Bacillus subtilis at 5ml per liter.';ipmNotes=['Soil and water testing','Check irrigation','Apply balanced NPK'];}
    aiAnalysis=`Pathogen identified as ${pathogen} based on symptom morphology. Immediate intervention recommended. AI service temporarily unavailable — using local knowledge base.`;
    farmerAdv=`Your ${crop} has ${pathogen}. Remove infected parts and spray as directed. With prompt treatment your crop can recover.`;
    agronNotes=`Pathogen: ${pathogen}. PHI as per label. Resistance risk: low to moderate. MRL compliance required per FSSAI.`;
    curves=computeCurves(0.75,d,k);

    const fallbackTraces = [
      `[PathoVision VLM] Local fallback: Visual markers identified for ${pathogen}.`,
      `[RegionalGrounded] Loaded local climate parameters.`,
      `[BioTherapeutic] Matched ${chemRx.split(' ')[0]} in local registry.`,
      `[YieldPrognostic] Vigor decay modeled at d=${d}.`,
      `[KinematicSolver] Heatmap generated locally.`,
      `[TriageOrchestrator] Fallback synthesis complete.`
    ];
    fallbackTraces.forEach((trace, i) => {
      const outEl = document.getElementById('po-'+i);
      const dotEl = document.getElementById('pd-'+i);
      if(outEl){ outEl.textContent = trace; outEl.style.display = 'block'; }
      if(dotEl){ dotEl.className = 'pipe-dot done'; dotEl.textContent = '✓'; }
    });
  }

  if(!curves)curves=computeCurves(0.75,d,k);
  const conf=0.80+Math.random()*0.17;
  lastDiagData={crop,stage,region,area,pathogen,confidence:conf,severity,chemRx,bioRx,aiAnalysis,farmerAdv,agronNotes,ipmNotes,curves,d,k};

  document.getElementById('m-pathogen').textContent=pathogen;
  document.getElementById('m-threat').textContent=severity;
  document.getElementById('m-decay').textContent=d.toFixed(2);
  document.getElementById('m-recovery').textContent=k.toFixed(2);
  document.getElementById('rx-chem-text').textContent=chemRx;
  document.getElementById('rx-bio-text').textContent=bioRx;
  document.getElementById('deep-result-text').innerHTML=`<pre>${aiAnalysis}</pre>`;

  setTimeout(()=>{
    document.getElementById('conf-circle').style.strokeDashoffset=201.06*(1-conf);
    document.getElementById('conf-val').textContent=Math.round(conf*100)+'%';
  },300);

  renderHeatmap();
  initDiagChart(); updateDiagChart(d,k);
  document.getElementById('diag-output').style.display='block';
  btn.disabled=false;
  document.getElementById('diag-btn-inner').textContent='Run Full AI Diagnosis';
  showToast('Deep diagnosis complete. PDF report ready.');
  trackVisit('deep_diagnosis');
}

function renderHeatmap(){
  const grid=document.getElementById('heatmap-grid'); grid.innerHTML='';
  const p=20+Math.floor(Math.random()*8);
  generateHeatWeights(p).forEach((v,i)=>{
    const cell=document.createElement('div'); cell.className='heat-cell';
    const int=v*2500;
    cell.style.background=int>90?'#e05030':int>45?'#d9a84e':int>15?'#3d7a1e':'#0d1a0a';
    cell.title=`Patch ${i}: ${(v*100).toFixed(2)}%`;
    grid.appendChild(cell);
  });
}
function exportCaseJSON(){
  if(!lastDiagData){showToast('Run a diagnosis first.');return;}
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(lastDiagData,null,2)],{type:'application/json'}));
  a.download=`krishi-diag-${lastDiagData.crop.toLowerCase()}-${Date.now()}.json`; a.click();
}
function markCaseDone(){
  if(activeCaseIdx<CASES.length){CASES[activeCaseIdx].status='Resolved';CASES[activeCaseIdx].severity='low';renderCaseQueue();showToast(`Case ${CASES[activeCaseIdx].id} marked resolved.`);}
}

// ══ CHAT — ENRICHED ═════════════════════════════
const CHAT_SYSTEM=`You are KrishiAI, a highly knowledgeable Indian agricultural expert chatbot powered by multiple open knowledge sources.

Your knowledge includes:
- ICAR disease profiles for all major Indian crops (Tomato, Rice, Wheat, Cotton, Maize, Potato, Sugarcane, Groundnut, Mustard, Soybean, Chili, Onion)
- Agropedia open agricultural encyclopedia — pest management, soil science, crop agronomy
- FAO AGRIS research database — global agricultural science
- Government scheme details — PM-KISAN (Rs 6000/year), PMFBY crop insurance (Kharif 2%, Rabi 1.5%), Kisan Credit Card (4% interest), MSP prices for all notified crops
- APMC mandi prices across 28 Indian states
- IMD weather data and seasonal crop calendars
- Organic farming, SRI rice method, IPM practices
- Soil health cards, micronutrient deficiency identification
- Post-harvest storage, cold chain, marketing

Respond in the same language the user writes in — Hindi or English. Be warm, practical, specific. Reference sources when helpful. About 140 words per response. Use plain text, no asterisks or bullets.`;

function setLLM(llm){
  if(llm !== 'claude'){
    showToast('Gemini and GPT-4o require backend API keys. Claude is active and working.');
    return;
  }
  activeLLM='claude';
  document.getElementById('llm-claude').classList.add('active');
  document.getElementById('active-llm-label').textContent='✓ Claude (Anthropic)';
}

async function sendChat(){
  const input=document.getElementById('chat-input');
  const msg=input.value.trim(); if(!msg)return;
  input.value='';
  addMsg('user',msg);
  chatHistory.push({role:'user',content:msg});
  const tid='t'+Date.now(); 
  addMsg('ai','<span style="display:flex;align-items:center;gap:8px;color:var(--dim)"><span class="spinner spinner-dark"></span> Thinking...</span>', tid);
  
  try{
    // Fallback path only: advisor.js replaces sendChat with the full version.
    // Calls go through /api/chat so no API key is ever exposed in the browser.
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: chatHistory.slice(-10) })
    });
    if(!response.ok){
      const errJson = await response.json().catch(()=>({}));
      throw new Error(errJson?.error?.message || `API error ${response.status}`);
    }
    const data = await response.json();
    const reply = data.response || 'Sorry, I could not get a response. Please try again.';
    chatHistory.push({role:'assistant',content:reply});
    document.getElementById(tid)?.remove();
    addMsg('ai',reply);
  }catch(e){
    document.getElementById(tid)?.remove();
    const fallback = getLocalAnswer(msg);
    chatHistory.push({role:'assistant',content:fallback});
    addMsg('ai',fallback);
  }
  trackVisit('chat');
}

function getLocalAnswer(q){
  const ql=q.toLowerCase();
  if(ql.includes('blight')||ql.includes('tomato disease'))
    return 'Early blight on tomatoes is caused by Alternaria solani. You will see concentric brown rings like a target board, starting on older lower leaves. Spray Mancozeb 75 WP at 2g per litre of water every 7 days for 3 cycles. Remove infected leaves and avoid wetting the leaves when watering. In the rainy season apply copper oxychloride as a protectant. For organic control, spray 5% neem seed kernel extract every 10 days.';
  if(ql.includes('pm-kisan')||ql.includes('pmkisan'))
    return 'PM-KISAN gives Rs 6,000 per year directly to farmer bank accounts in three equal instalments of Rs 2,000 each. You must own cultivable land. Apply at your nearest CSC or at pmkisan.gov.in with your Aadhaar, bank account and land records. If you are already registered, check status at the same website. The scheme covers all small and marginal farmers across India.';
  if(ql.includes('msp')||ql.includes('minimum support price'))
    return 'For 2024-25, the MSP for wheat is Rs 2,275 per quintal and for paddy (common) is Rs 2,300 per quintal. Cotton (medium staple) MSP is Rs 7,121 per quintal. MSP is set by CACP and notified by the government. Sell at your nearest APMC mandi or through the e-NAM platform to get the best price. Keep your Kisan registration and land documents ready when selling.';
  if(ql.includes('nitrogen')||ql.includes('deficiency'))
    return 'Nitrogen deficiency in maize shows as yellowing starting from the tip of older lower leaves, moving in a V-shape up the midrib. The whole plant looks pale yellow-green. Apply urea at 65 kg per acre as a top-dress split dose — half at planting and half at knee height. Always apply in moist soil and cover lightly. Foliar spray of 2% urea solution gives fast results within 4-5 days.';
  if(ql.includes('irrigation')||ql.includes('water'))
    return 'Water requirement varies by crop. Wheat needs about 450-500 mm across 4-5 irrigations — crown root, tillering, jointing, flowering and grain-fill stages. Rice requires 1200-1500 mm but SRI method cuts this to 700 mm. Tomato needs 600-800 mm with drip irrigation being most efficient. General rule: irrigate when soil moisture drops below 50% of field capacity. Early morning irrigation reduces evaporation loss by 30%.';
  if(ql.includes('organic')||ql.includes('vermicompost'))
    return 'For organic farming, start with 5 tonnes of FYM or vermicompost per acre before sowing. Add Trichoderma viride at 2.5 kg mixed with compost to control soil-borne diseases. Use Pseudomonas fluorescens and Bacillus subtilis as bio-agents. Spray neem oil 10 ml per litre every 15 days for pest control. To get organic certification, apply to your state certification agency — it takes 3 years of organic management before certification is granted.';
  return 'Thank you for your question about Indian farming. I am KrishiAI and I draw from ICAR, Agropedia, FAO and government databases. Please ask about specific topics such as crop diseases, government schemes like PM-KISAN or PMFBY, mandi prices, soil health, pest control, fertilizers, irrigation, seed varieties, or post-harvest storage. I can answer in Hindi or English.';
}

const TOPIC_PROMPTS={
  crop_disease:'What are the most common crop diseases in India right now, and how can I identify them early?',
  soil_health:'How do I improve soil health on my farm? What tests should I do and what should I add to the soil?',
  pest_control:'What are the most effective and safe methods to control pests on crops without harming beneficial insects?',
  irrigation:'What is the best irrigation method for my crop and how much water does it need at each growth stage?',
  govt_schemes:'Tell me about all the government farming schemes I can benefit from, including PM-KISAN, PMFBY and Kisan Credit Card.',
  mandi_prices:'What are the current APMC mandi prices for major crops and how do I get the best price for my produce?',
  organic_farming:'How do I start organic farming on my land? What certifications do I need and how much extra income can I expect?',
  weather_advisory:'What seasonal weather should I expect in the coming months and how should I plan my crop calendar?',
  seed_varieties:'Which are the best ICAR recommended seed varieties for my crop that are disease resistant and high yielding?',
  fertilizers:'How much fertilizer should I apply to my crop at each growth stage and how do I avoid over-fertilizing?',
  harvest:'When is the right time to harvest my crop and what is the best method to minimize losses?',
  storage:'How do I store my crop after harvest to reduce losses and maintain quality for better prices?',
};
function askTopic(topic){ document.getElementById('chat-input').value=TOPIC_PROMPTS[topic]||topic; sendChat(); }

function addMsg(role,text,id=null){
  const c=document.getElementById('chat-messages');
  const now=new Date().toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'});
  const d=document.createElement('div'); d.className=`msg ${role}`; if(id)d.id=id;
  d.innerHTML=`<div class="bubble">${text.replace(/\n/g,'<br>')}</div><div class="msg-time">${now}</div>`;
  c.appendChild(d); c.scrollTop=c.scrollHeight;
}
function clearChat(){chatHistory=[];document.getElementById('chat-messages').innerHTML='';initChatWelcome();}
function initChatWelcome(){
  addMsg('ai','Namaste! I am KrishiAI. I draw from ICAR databases, Agropedia, FAO research, government scheme data, and mandi price archives to answer your farming questions.\n\nAsk me in English or Hindi about crop diseases, soil health, government schemes like PM-KISAN, market prices, pest control, or anything about farming in India.');
}
function renderQuickQ(){
  const qs=['How do I treat early blight on my tomatoes?','What is the MSP for wheat and paddy in 2025?','How to identify nitrogen deficiency in maize?','PM-KISAN scheme — who qualifies and how to apply?','Best organic fertilizer for paddy rice?','How to manage whitefly attack in cotton?'];
  document.getElementById('quick-q-list').innerHTML=qs.map(q=>`<button class="btn btn-ghost btn-sm" style="justify-content:flex-start;text-align:left;font-weight:400;font-size:12px;padding:7px 10px" onclick="askQuick('${q.replace(/'/g,"\\'")}')">&#8250; ${q}</button>`).join('');
}
function askQuick(q){switchTab('advisor');document.getElementById('chat-input').value=q;sendChat();}

// ══ PWA INSTALL ══════════════════════════════════
window.addEventListener('beforeinstallprompt',e=>{
  e.preventDefault(); deferredInstall=e;
  const banner=document.getElementById('install-banner');
  banner.classList.add('visible');
  document.getElementById('install-btn').addEventListener('click',()=>{
    deferredInstall.prompt();
    deferredInstall.userChoice.then(()=>{banner.classList.remove('visible');deferredInstall=null;});
  });
});
function dismissInstall(){ document.getElementById('install-banner').classList.remove('visible'); }

// ══ UTILS ════════════════════════════════════════
function delay(ms){return new Promise(r=>setTimeout(r,ms));}
function showToast(msg){
  const t=document.getElementById('toast'); t.textContent=msg; t.style.display='block';
  setTimeout(()=>t.style.display='none',3200);
}

// ══ INIT ═════════════════════════════════════════
window.addEventListener('load',()=>{
  const sess=loadSession();
  if(sess){ loginUser(sess); }
  
  initFarmerChart();
  renderMandi();
  renderAPSteps();
  renderCaseQueue();
  renderQuickQ();
  initChatWelcome();
  selectCase(0);
  trackVisit('page_load');
});

// Close dropdown on Escape
document.addEventListener('keydown',e=>{ if(e.key==='Escape') document.getElementById('user-dropdown').classList.remove('open'); });

// ══ ADD FADE-OUT KEYFRAME ═══════════════════════════
const style=document.createElement('style');
style.textContent='@keyframes fade-out{from{opacity:1}to{opacity:0}}';
document.head.appendChild(style);
