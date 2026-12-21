import * as E from './engine.js?v=2026-12-21.4';
import {STUDIO_PROFILE,STUDIO_PROMPT} from './studio-profile.js?v=2026-12-21.4';

const $ = id => document.getElementById(id);
const items = []; // {id,name,file,thumb,A,adj,R,C,enc,url,status,error}
let cur = null, view = 'after', ready = false, dl = null, queueRunning = false, modelError = null;
const DEF_ADJ = () => ({ head: null, headroom: null, frameMode:'reference', side: 0, bright: 0, contrast: 0, warmth: 0, auto: true, enh: true, estr: 35, keepBg: false }); // null uses automatic reference framing
const settings = { preset: 'accepted', minKB: E.PRESETS.accepted.minKB, maxKB: E.PRESETS.accepted.maxKB };
try { Object.assign(settings, JSON.parse(localStorage.getItem('vpm-settings-v6') || '{}')); } catch {}
const save = () => { try { localStorage.setItem('vpm-settings-v6', JSON.stringify(settings)); } catch {} };

// ---------- presets ----------
$('preset').innerHTML = Object.entries(E.PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('');
if (!E.PRESETS[settings.preset]) { settings.preset = 'accepted'; settings.minKB = E.PRESETS.accepted.minKB; settings.maxKB = E.PRESETS.accepted.maxKB; }
$('preset').value = settings.preset; $('minKB').value = settings.minKB; $('maxKB').value = settings.maxKB;
$('preset').onchange = () => {
  settings.preset = $('preset').value; const p = E.PRESETS[settings.preset];
  settings.minKB = p.minKB; settings.maxKB = p.maxKB; $('minKB').value = p.minKB; $('maxKB').value = p.maxKB;
  save(); rerenderAll();
};
for (const k of ['minKB', 'maxKB']) $(k).onchange = () => { const next=Math.max(0,+$(k).value||0); if((k==='minKB'&&next>settings.maxKB)||(k==='maxKB'&&(next<settings.minKB||next<1))){$(k).value=settings[k]; alert('Minimum must be less than or equal to maximum.');return;} settings[k] = next; save(); rerenderAll(); };

// ---------- saving: claude.ai download capability, or a normal browser download when the file is opened directly ----------
let standalone = false;
try { standalone = window.top === window; } catch { standalone = false; }
const saveFile = async (filename, blob) => {
  if (dl) return dl.save({ filename, data: blob });
  const u = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = u; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
};
const canSave = () => !!dl || standalone;
(async () => {
  if (!standalone) { try { dl = await window.claude?.use?.('downloads'); } catch { dl = null; } }
  if (!canSave()) { $('quickDL').hidden=true; $('dlBtn').hidden = true; $('zipBtn').hidden = true; $('dlHint').textContent = 'Right-click the photo and choose “Save image as…”. The saved file is the exact JPEG shown.'; }
  updateButtons();
})();

// ---------- model load ----------
E.init(p => { $('loadBar').style.width = Math.round(p * 100) + '%'; })
  .then(() => { ready = true; $('loadTxt').textContent = 'Ready.'; pump(); })
  .catch(e => { modelError=e.message; $('loadTxt').textContent = 'Could not load the face models: ' + e.message + '. Try Chrome or Edge, and reload.'; for(const it of items){it.error='Models failed to load. Reload the page and try again.';it.status='fail';} drawList();show(); });

// ---------- adding photos ----------
const drop = $('drop');
$('file').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (e.target.closest('#drop')) return; addFiles(e.dataTransfer.files); });
document.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) addFiles(f); });

let nid = 1;
function addFiles(files,{studioDraft=false}={}) {
  const imgs = [...files].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name));
  for (const f of imgs) {
    const it = { id: nid++, name: f.name || 'photo.jpg', file: f, thumb: URL.createObjectURL(f), status: modelError?'fail':'busy', error:modelError?'Models failed to load. Reload the page and try again.':null, studioDraft, adj: studioDraft?{...DEF_ADJ(),auto:false,enh:false,keepBg:true}:DEF_ADJ() };
    items.push(it);
    if (!cur||studioDraft) cur = it;
  }
  drawList(); show(); pump();
}

async function pump() {
  if (queueRunning || !ready) return; queueRunning = true;
  try {
    for (;;) {
      const it = items.find(i => !i.A && !i.error); if (!it) break;
      if (it === cur) $('busy').classList.add('on');
      try {
        const A = await E.analyze(it.file, { onStage: (t, p) => { if (it === cur) $('busy').textContent = t ? `${t} ${Math.round(p * 100)}%` : 'Processing…'; } });
        $('busy').textContent = 'Processing…';
        if (!A.ok) { it.error = A.error; it.status = 'fail'; }
        else { it.A = A; await renderItem(it); }
      } catch (e) { it.error = 'Could not process this photo: ' + (e.message || e); it.status = 'fail'; console.error(e); }
      drawList(); if (it === cur) show();
    }
  } finally { queueRunning = false; $('busy').classList.remove('on'); }
}

const optFor = it => ({ preset: E.PRESETS[settings.preset], headPct: it.adj.head == null ? null : it.adj.head / 100, headroom: it.adj.headroom == null ? null : it.adj.headroom/100, frameMode:it.adj.frameMode, brightness: it.adj.bright, autoColor: it.adj.auto, enhance: it.adj.enh !== false, enhanceStrength: it.adj.estr ?? 35, shiftX: it.adj.side / 100, contrast: it.adj.contrast, warmth: it.adj.warmth, whiteBg: !it.adj.keepBg });
function compose(it) {
  const opt = optFor(it);
  it.R = E.render(it.A, opt);
  it.C = E.checks(it.A, it.R, opt);
  if(it.studioDraft)it.C.unshift({level:'warn',title:'Externally edited AI draft',detail:'Compare the actual face and hair, check the original and applicable visa photo rules. No automated acceptance claim.'});
  it.status = it.C.some(c => c.level === 'fail') ? 'fail' : it.C.some(c => c.level === 'warn') ? 'warn' : 'pass';
}
async function encodeItem(it) {
  const revision=it.revision=(it.revision||0)+1; const snapshot=it.R.canvas;
  const enc = await E.encode(snapshot, settings.minKB, settings.maxKB);
  if (revision!==it.revision || !items.includes(it)) return;
  if (it.url) URL.revokeObjectURL(it.url);
  it.enc = enc; it.url = URL.createObjectURL(enc.blob); it.dirty = false; if (!enc.valid && it.status === "pass") it.status = "warn";
}
async function renderItem(it) { compose(it); await encodeItem(it); }

let rerenderTimer = 0;
function rerenderAll() {
  for(const it of items)if(it.A){it.dirty=true;it.revision=(it.revision||0)+1;}
  if (cur?.A) { compose(cur); show(); }
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(async () => {
    for (const it of items) if (it.A) { await renderItem(it); if (it === cur) show(); }
    drawList();
  }, 250);
}
// slider moves: redraw the preview on the next frame, encode the JPEG once the slider rests
let raf = 0, encTimer = 0;
function rerenderCur() {
  if (!cur?.A) return;
  const it = cur; it.dirty = true; it.revision=(it.revision||0)+1;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => { compose(it); show(); });
  clearTimeout(encTimer);
  encTimer = setTimeout(async () => { compose(it); await encodeItem(it); if (it === cur) show(); drawList(); }, 350);
}

// ---------- list ----------
const LABEL = { pass: 'Review', warn: 'Check', fail: 'Retake', busy: 'Working…' };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function drawList() {
  $('list').innerHTML = items.map(it => `<li><button data-id="${it.id}" aria-current="${it === cur}"><img src="${it.url || it.thumb}" alt=""><span><span class="nm">${esc(it.name)}</span><span class="pill s-${it.status}">${it.studioDraft&&it.status!=='busy'?'AI draft · '+LABEL[it.status]:LABEL[it.status]}</span></span></button></li>`).join('');
  updateButtons();
}
$('list').onclick = e => { const b = e.target.closest('button[data-id]'); if (!b) return; cur = items.find(i => i.id === +b.dataset.id); if (cur.A && cur.dirty) compose(cur); drawList(); show(); };
$('clearBtn').onclick = () => { for (const it of items) { URL.revokeObjectURL(it.thumb); if (it.url) URL.revokeObjectURL(it.url); } items.length = 0; cur = null; drawList(); show(); };

function updateButtons() {
  const done = items.filter(i => i.enc && i.enc.valid && i.status !== 'fail' && !i.dirty && !i.studioDraft).length;
  $('zipBtn').disabled = !canSave() || done < 1 || !window.JSZip;
  $('zipBtn').textContent = `Download eligible batch (.zip)${done ? ' · ' + done : ''}`;
  $('clearBtn').disabled = !items.length;
  $('dlBtn').disabled = !cur?.enc || !!cur?.dirty; $('quickDL').disabled=$('dlBtn').disabled;
  $('dlBtn').textContent=cur?.studioDraft?'Download draft JPG':'Download JPG';$('quickDL').textContent=$('dlBtn').textContent;
}

// ---------- preview ----------
function setView(v) { view = v; $('vAfter').setAttribute('aria-pressed', v === 'after'); $('vBefore').setAttribute('aria-pressed', v === 'before'); show(); }
$('vAfter').onclick = () => setView('after'); $('vBefore').onclick = () => setView('before');
$('guides').onchange = show;

function show() {
  const has = !!cur;
  $('empty').hidden = has; $('shot').hidden = !has;
  if (!has) { $('busy').classList.remove('on'); $('resetMask').disabled=true; $('shot').classList.remove('editing'); $('meta').textContent = ''; drawChecks(null); syncControls(); updateButtons(); return; }
  const P = E.PRESETS[settings.preset];
  $('busy').classList.toggle('on', !cur.A && !cur.error);
  $('resetMask').disabled=!cur.A?._originalAlpha; $('shot').classList.toggle('editing',!!cur.A&&view==='after'&&$('brushMode').value!=='off');
  const live = cur.R && (cur.dirty || !cur.enc);
  if (view === 'before' || !cur.R) {
    $('live').hidden = true; $('outImg').hidden = false;
    if ($('outImg').getAttribute('src') !== cur.thumb) $('outImg').src = cur.thumb;
    $('shot').style.setProperty('--ar', 'auto'); $('guide').innerHTML = '';
  } else {
    if (live) { const canvas=$('live'); canvas.width=P.w; canvas.height=P.h; canvas.getContext('2d').drawImage(cur.R.canvas,0,0); }
    $('live').hidden = !live; $('outImg').hidden = live;
    if (!live && $('outImg').getAttribute('src') !== cur.url) $('outImg').src = cur.url;
    $('shot').style.setProperty('--ar', `${P.w}/${P.h}`);
    const m = cur.R.meta, g = $('guides').checked;
    $('guide').innerHTML = g ? `<div style="top:${m.headTopOut / P.h * 100}%"><span>top of head</span></div><div class="eyeGuide" style="top:${m.eyeOut / P.h * 100}%"><span>eye line</span></div><div style="top:${m.chinOut / P.h * 100}%"><span>chin</span></div><div class="v"></div>` : '';
  }
  $('engineTag').textContent = ' · engine: ' + ({ webgl: 'graphics card', wasm: 'fast CPU', cpu: 'basic CPU' }[E.backendInUse] || E.backendInUse);
  $('meta').textContent = cur.dirty ? `${P.w} × ${P.h} px · updating…` : cur.enc ? `${P.w} × ${P.h} px · ${Math.round(cur.enc.kb)} KB · JPEG · 300 DPI` : cur.error ? '' : 'Processing…';
  drawChecks(cur); syncControls(); updateButtons();
  const need = cur && (cur.error || cur.status === 'fail');
  $('reviewBox').classList.toggle('rec', !!need);
  $('reviewWhy').textContent = need ? (cur?.R?.meta.sourceLimited ? 'This original is cropped too tightly for a natural reference-style result. The draft keeps real pixels only. Ask for the uncropped camera photo, or select Fill source edges to inspect a tighter version.' : 'Review the red checks. Try Fill source edges or adjust the crop. If necessary, request a wider original.') : 'Inspect the photo at full size: hair and ear edges, eyes, expression, glare and both shoulders.';
}

function drawChecks(it) {
  const v = $('verdict');
  if (!it) { v.textContent = 'Checks'; v.className = 'verdict'; $('checks').innerHTML = '<li class="s-busy"><span>Results appear after a photo is processed.</span></li>'; return; }
  if (it.error) { v.textContent = 'Retake needed'; v.className = 'verdict s-fail'; $('checks').innerHTML = `<li class="s-fail"><span><b>${esc(it.error)}</b><small>Nothing was changed, so the adjustments don't apply to this photo.</small></span></li>`; return; }
  if (!it.C) { v.textContent = 'Checking…'; v.className = 'verdict s-busy'; $('checks').innerHTML = ''; return; }
  const order = { fail: 0, warn: 1, pass: 2 };
  const list = [...it.C].sort((a, b) => order[a.level] - order[b.level]);
  if (it.enc?.note) list.push({ level: 'warn', title: 'File size', detail: it.enc.note });
  v.textContent = it.status === 'pass' ? 'Technical checks passed – review' : it.status === 'warn' ? 'Manual review needed' : 'Retake / correct framing';
  v.className = 'verdict s-' + it.status;
  $('checks').innerHTML = list.map(c => `<li class="s-${c.level}"><span><b>${esc(c.title)}</b>${c.detail ? `<small>${esc(c.detail)}</small>` : ''}</span></li>`).join('');
}

// ---------- adjustments (per photo) ----------
function syncControls() {
  const a = cur?.adj || DEF_ADJ();
  const hr = a.head != null ? a.head : cur?.R ? Math.round(cur.R.meta.headRatio * 100) : Math.round(E.PRESETS[settings.preset].head*100);
  const P = E.PRESETS[settings.preset];
  $('head').value = hr; $('headO').textContent = `${hr}%${P.mmH ? ' · ' + (hr / 100 * P.mmH).toFixed(1) + ' mm' : ''}${a.head == null ? ' · auto' : ''}${hr < P.hmin * 100 || hr > P.hmax * 100 ? ` · outside ${Math.round(P.hmin * 100)}–${Math.round(P.hmax * 100)}%` : ''}`;
  $('headHint').textContent = `Reference target: ${Math.round(P.hmin * 100)}–${Math.round(P.hmax * 100)}% of the photo. Default: ${Math.round(P.head*100)}%; drag to fine-tune.`;
  const top=a.headroom!=null?a.headroom:cur?.R?Math.round(cur.R.meta.headTopOut/P.h*100):Math.round(P.top*100);
  $('shift').value=top;$('shiftO').textContent=top+'%'+(a.headroom==null?' · auto':'');
  $('framingMode').value=a.frameMode;
  $('sourceInfo').textContent=cur?.A?`Source: ${cur.A.W} × ${cur.A.H} px · actual headroom ${Math.round(cur.A.geo.crown/cur.A.H*100)}% · result ${Math.round((cur.R?.meta.headRatio||0)*100)}% head height`:'Reference framing matches your sample proportions.';
  $('bright').value = a.bright; $('brightO').textContent = a.bright > 0 ? '+' + a.bright : a.bright;
  $('sideShift').value=a.side; $('sideO').textContent=a.side; $('contrast').value=a.contrast; $('contrastO').textContent=a.contrast; $('warmth').value=a.warmth; $('warmthO').textContent=a.warmth; $('keepBg').checked=a.keepBg;
  $('auto').checked = a.auto;
  $('enh').checked = a.enh !== false; $('estr').value = a.estr ?? 35; $('estrO').textContent = a.enh === false ? 'off' : (a.estr ?? 35); $('estr').disabled = a.enh === false;
}
for (const [id, key] of [['head', 'head'], ['shift', 'headroom'], ['sideShift', 'side'], ['bright', 'bright'], ['contrast','contrast'], ['warmth','warmth']]) {
  $(id).addEventListener('input', () => { if (!cur) return; cur.adj[key] = +$(id).value; syncControls(); rerenderCur(); });
}
$('framingMode').onchange=()=>{if(!cur?.A)return;cur.adj.frameMode=$('framingMode').value;cur.adj.head=null;cur.adj.headroom=null;cur.adj.side=0;rerenderCur();};
$('keepBg').onchange=()=>{if(!cur)return;cur.adj.keepBg=$('keepBg').checked;rerenderCur();};
$('auto').onchange = () => { if (!cur) return; cur.adj.auto = $('auto').checked; rerenderCur(); };
$('enh').onchange = () => { if (!cur) return; cur.adj.enh = $('enh').checked; syncControls(); rerenderCur(); };
$('estr').addEventListener('input', () => { $('estrO').textContent = $('estr').value; });
$('estr').addEventListener('change', () => { if (!cur) return; cur.adj.estr = +$('estr').value; syncControls(); rerenderCur(); }); // heavier: apply on release
$('resetBtn').onclick = () => { if (!cur) return; cur.adj = cur.studioDraft?{...DEF_ADJ(),auto:false,enh:false,keepBg:true}:DEF_ADJ(); syncControls(); rerenderCur(); };


// ---------- local mask repair (original pixels only) ----------
let stroke=null;
$('brushMode').onchange=()=>{if($('brushMode').value!=='off')setView('after');else show();};
$('brushSize').oninput=()=>$('brushO').textContent=$('brushSize').value+' px';
function sourcePoint(e,it){
 const box=$('shot').getBoundingClientRect(), P=E.PRESETS[settings.preset],m=it.R.meta;
 return [((e.clientX-box.left)*P.w/box.width-m.tx)/m.scale,((e.clientY-box.top)*P.h/box.height-m.ty)/m.scale];
}
$('shot').addEventListener('pointerdown',e=>{
 if(!cur?.A||!cur.R||view!=='after'||$('brushMode').value==='off'||cur.adj.keepBg)return;
 e.preventDefault(); const it=cur; stroke={it,mode:$('brushMode').value,r:Math.max(2,+$('brushSize').value/it.R.meta.scale/2),pts:[sourcePoint(e,it)]}; $('shot').setPointerCapture(e.pointerId);
});
$('shot').addEventListener('pointermove',e=>{if(stroke)stroke.pts.push(sourcePoint(e,stroke.it));});
function finishStroke(e){
 if(!stroke)return;const {it,mode,r,pts}=stroke;stroke=null;
 if(!items.includes(it)||!it.A)return;
 const A=it.A,{W,H,alpha,px}=A; if(!A._originalAlpha)A._originalAlpha=alpha.slice();
 const dab=(cx,cy)=>{for(let y=Math.max(0,Math.floor(cy-r));y<Math.min(H,cy+r);y++)for(let x=Math.max(0,Math.floor(cx-r));x<Math.min(W,cx+r);x++){
  const d=Math.hypot(x-cx,y-cy)/r;if(d>=1)continue;const t=Math.min(1,(1-d)*4),i=y*W+x;
  alpha[i]=Math.round(alpha[i]*(1-t)+(mode==='erase'?0:px[i*4+3])*t);
 }};
 let last=pts[0];dab(...last);
 for(const p of pts.slice(1)){const steps=Math.max(1,Math.ceil(Math.hypot(p[0]-last[0],p[1]-last[1])/Math.max(1,r*.34)));for(let j=1;j<=steps;j++)dab(last[0]+(p[0]-last[0])*j/steps,last[1]+(p[1]-last[1])*j/steps);last=p;}
 A.maskRevision=(A.maskRevision||0)+1;if(it===cur)rerenderCur();
}
$('shot').addEventListener('pointerup',finishStroke);
$('shot').addEventListener('pointercancel',()=>stroke=null);
$('resetMask').onclick=()=>{if(!cur?.A?._originalAlpha)return;cur.A.alpha.set(cur.A._originalAlpha);delete cur.A._originalAlpha;cur.A.maskRevision=(cur.A.maskRevision||0)+1;rerenderCur();};

// ---------- saving ----------
const outName = it => (it.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim() || 'photo') + (it.studioDraft?'_studio_DRAFT.jpg':'_dubai.jpg');
$('dlBtn').onclick = async () => {
  if (!canSave() || !cur?.enc || cur.dirty) return;
  if (cur.studioDraft&&!confirm('This externally edited portrait is for review only. Verify the original identity and whether the intended visa authority permits it. Download the draft?'))return;
  if (!cur.studioDraft&&(cur.status==='fail'||!cur.enc.valid) && !confirm('This photo has a retake or file-size warning. Download a draft for review only?')) return;
  try { await saveFile(outName(cur), cur.enc.blob); }
  catch (e) { if (e?.code !== 'declined') $('dlHint').textContent = 'Could not save (' + (e?.code || e) + '). Right-click the photo and choose “Save image as…”.'; }
};
$('quickDL').onclick=()=>$('dlBtn').click();
$('zipBtn').onclick = async () => {
  if (!canSave() || !window.JSZip) return;
  if(!confirm('Export photos with no retake flags and within the size range? Manually review each before submission.'))return;
  const zip = new JSZip(); const used = new Set();
  for (const it of items) if (it.enc && it.enc.valid && it.status !== 'fail' && !it.dirty && !it.studioDraft) {
    let n = outName(it), k = 2; while (used.has(n)) n = n.replace(/(_\d+)?_dubai\.jpg$/, `_${k++}_dubai.jpg`); used.add(n);
    zip.file(n, it.enc.blob);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  try { await saveFile('dubai_visa_photos.zip', blob); } catch (e) { /* declined */ }
};

// Accepted-sample studio recipe and explicit review-only handoff.
$('studioPrompt').value=STUDIO_PROMPT;
$('studioTarget').textContent=`${STUDIO_PROFILE.width} × ${STUDIO_PROFILE.height} · crown ${Math.round(STUDIO_PROFILE.headTop*100)}% · eye line ${Math.round(STUDIO_PROFILE.eyes*100)}% · chin ${Math.round(STUDIO_PROFILE.chin*100)}%`;
$('copyStudio').onclick=async()=>{
  try{await navigator.clipboard.writeText(STUDIO_PROMPT);$('studioStatus').textContent='Instructions copied. Attach the original photo in your chosen AI editor, then paste the instructions.';}
  catch{$('studioPrompt').focus();$('studioPrompt').select();$('studioStatus').textContent='Copy the selected instructions with Ctrl+C.';}
};
$('importStudio').onclick=()=>$('studioEditFile').click();
$('studioEditFile').onchange=e=>{
  addFiles(e.target.files,{studioDraft:true});e.target.value='';
  $('studioStatus').textContent='Imported for local comparison and JPG formatting. Excluded from automatic batch exports.';
};
drawList(); show();

// self-update: if a newer version is live, reload once to fetch it (bypasses stale browser caches)
(async () => {
  try {
    if (location.protocol === 'file:' || !window.__VER) return;
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const { version } = await r.json();
    if (version && version !== window.__VER && sessionStorage.getItem('vpm-reloaded') !== version) {
      sessionStorage.setItem('vpm-reloaded', version);
      location.replace(location.pathname + '?v=' + encodeURIComponent(version));
    }
  } catch {}
})();

