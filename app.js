import * as E from './engine.js?v=2026-12-19.11';

const $ = id => document.getElementById(id);
const items = []; // {id,name,file,thumb,A,adj,R,C,enc,url,status,error}
let cur = null, view = 'after', ready = false, dl = null, queueRunning = false;
const DEF_ADJ = () => ({ head: null, shift: 0, bright: 0, auto: true, enh: true, estr: 60 }); // head null = automatic (guide 70–80%)
const settings = { preset: 'accepted', minKB: E.PRESETS.accepted.minKB, maxKB: E.PRESETS.accepted.maxKB };
try { Object.assign(settings, JSON.parse(localStorage.getItem('vpm-settings-v5') || '{}')); } catch {}
const save = () => { try { localStorage.setItem('vpm-settings-v5', JSON.stringify(settings)); } catch {} };

// ---------- presets ----------
$('preset').innerHTML = Object.entries(E.PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('');
if (!E.PRESETS[settings.preset]) { settings.preset = 'accepted'; settings.minKB = E.PRESETS.accepted.minKB; settings.maxKB = E.PRESETS.accepted.maxKB; }
$('preset').value = settings.preset; $('minKB').value = settings.minKB; $('maxKB').value = settings.maxKB;
$('preset').onchange = () => {
  settings.preset = $('preset').value; const p = E.PRESETS[settings.preset];
  settings.minKB = p.minKB; settings.maxKB = p.maxKB; $('minKB').value = p.minKB; $('maxKB').value = p.maxKB;
  save(); rerenderAll();
};
for (const k of ['minKB', 'maxKB']) $(k).onchange = () => { settings[k] = Math.max(0, +$(k).value || 0); save(); rerenderAll(); };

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
  if (!canSave()) { $('dlBtn').hidden = true; $('zipBtn').hidden = true; $('dlHint').textContent = 'Right-click the photo and choose “Save image as…”. The saved file is the exact JPEG shown.'; }
  updateButtons();
})();

// ---------- model load ----------
E.init(p => { $('loadBar').style.width = Math.round(p * 100) + '%'; })
  .then(() => { ready = true; $('loadTxt').textContent = 'Ready.'; pump(); })
  .catch(e => { $('loadTxt').textContent = 'Could not load the face models: ' + e.message + '. Try Chrome or Edge, and reload.'; });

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
function addFiles(files) {
  const imgs = [...files].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name));
  for (const f of imgs) {
    const it = { id: nid++, name: f.name || 'photo.jpg', file: f, thumb: URL.createObjectURL(f), status: 'busy', adj: DEF_ADJ() };
    items.push(it);
    if (!cur) cur = it;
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

const optFor = it => ({ preset: E.PRESETS[settings.preset], headPct: it.adj.head == null ? null : it.adj.head / 100, shiftY: it.adj.shift / 100, brightness: it.adj.bright, autoColor: it.adj.auto, enhance: it.adj.enh !== false, enhanceStrength: it.adj.estr ?? 60 });
function compose(it) {
  const opt = optFor(it);
  if (it === cur) { const c = $('live'); if (c.width !== opt.preset.w || c.height !== opt.preset.h) { c.width = opt.preset.w; c.height = opt.preset.h; } opt.target = c; }
  it.R = E.render(it.A, opt);
  it.C = E.checks(it.A, it.R, opt);
  it.status = it.C.some(c => c.level === 'fail') ? 'fail' : it.C.some(c => c.level === 'warn') ? 'warn' : 'pass';
}
async function encodeItem(it) {
  const enc = await E.encode(it.R.canvas, settings.minKB, settings.maxKB);
  if (it.url) URL.revokeObjectURL(it.url);
  it.enc = enc; it.url = URL.createObjectURL(enc.blob); it.dirty = false;
}
async function renderItem(it) { compose(it); await encodeItem(it); }

let rerenderTimer = 0;
function rerenderAll() {
  if (cur?.A) { compose(cur); cur.dirty = true; show(); }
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
  const it = cur; it.dirty = true;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => { compose(it); show(); });
  clearTimeout(encTimer);
  encTimer = setTimeout(async () => { compose(it); await encodeItem(it); if (it === cur) show(); drawList(); }, 350);
}

// ---------- list ----------
const LABEL = { pass: 'Ready', warn: 'Check', fail: 'Retake', busy: 'Working…' };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function drawList() {
  $('list').innerHTML = items.map(it => `<li><button data-id="${it.id}" aria-current="${it === cur}"><img src="${it.url || it.thumb}" alt=""><span><span class="nm">${esc(it.name)}</span><span class="pill s-${it.status}">${LABEL[it.status]}</span></span></button></li>`).join('');
  updateButtons();
}
$('list').onclick = e => { const b = e.target.closest('button[data-id]'); if (!b) return; cur = items.find(i => i.id === +b.dataset.id); if (cur.A) compose(cur); drawList(); show(); };
$('clearBtn').onclick = () => { for (const it of items) { URL.revokeObjectURL(it.thumb); if (it.url) URL.revokeObjectURL(it.url); } items.length = 0; cur = null; drawList(); show(); };

function updateButtons() {
  const done = items.filter(i => i.enc).length;
  $('zipBtn').disabled = !canSave() || done < 1 || !window.JSZip;
  $('zipBtn').textContent = `Download all (.zip)${done ? ' · ' + done : ''}`;
  $('clearBtn').disabled = !items.length;
  $('dlBtn').disabled = !cur?.enc || !!cur?.dirty;
}

// ---------- preview ----------
function setView(v) { view = v; $('vAfter').setAttribute('aria-pressed', v === 'after'); $('vBefore').setAttribute('aria-pressed', v === 'before'); show(); }
$('vAfter').onclick = () => setView('after'); $('vBefore').onclick = () => setView('before');
$('guides').onchange = show;

function show() {
  const has = !!cur;
  $('empty').hidden = has; $('shot').hidden = !has;
  if (!has) { $('meta').textContent = ''; drawChecks(null); syncControls(); updateButtons(); return; }
  const P = E.PRESETS[settings.preset];
  $('busy').classList.toggle('on', !cur.A && !cur.error);
  const live = cur.R && (cur.dirty || !cur.enc);
  if (view === 'before' || !cur.R) {
    $('live').hidden = true; $('outImg').hidden = false;
    if ($('outImg').getAttribute('src') !== cur.thumb) $('outImg').src = cur.thumb;
    $('shot').style.setProperty('--ar', 'auto'); $('guide').innerHTML = '';
  } else {
    if (live && ($('live').width !== P.w || $('live').height !== P.h)) { compose(cur); }
    $('live').hidden = !live; $('outImg').hidden = live;
    if (!live && $('outImg').getAttribute('src') !== cur.url) $('outImg').src = cur.url;
    $('shot').style.setProperty('--ar', `${P.w}/${P.h}`);
    const m = cur.R.meta, g = $('guides').checked;
    $('guide').innerHTML = g ? `<div style="top:${m.headTopOut / P.h * 100}%"><span>top of head</span></div><div style="top:${m.chinOut / P.h * 100}%"><span>chin</span></div><div class="v"></div>` : '';
  }
  $('engineTag').textContent = ' · engine: ' + ({ webgl: 'graphics card', wasm: 'fast CPU', cpu: 'basic CPU' }[E.backendInUse] || E.backendInUse);
  $('meta').textContent = cur.dirty ? `${P.w} × ${P.h} px · updating…` : cur.enc ? `${P.w} × ${P.h} px · ${Math.round(cur.enc.kb)} KB · JPEG` : cur.error ? '' : 'Processing…';
  drawChecks(cur); syncControls(); updateButtons();
  const need = cur && (cur.error || (cur.R && (cur.R.meta.extended || cur.A?.geo.crownCut)) || cur.status === 'fail');
  $('redrawBox').classList.toggle('rec', !!need);
  $('redrawWhy').textContent = need ? 'Recommended for this photo: it is cropped too tight or has a problem the tool cannot fix without redrawing.' : 'Only needed for poor photos the tool cannot fix (very tight crops, glasses, hair over the face).';
}

function drawChecks(it) {
  const v = $('verdict');
  if (!it) { v.textContent = 'Checks'; v.className = 'verdict'; $('checks').innerHTML = '<li class="s-busy"><span>Results appear after a photo is processed.</span></li>'; return; }
  if (it.error) { v.textContent = 'Retake needed'; v.className = 'verdict s-fail'; $('checks').innerHTML = `<li class="s-fail"><span><b>${esc(it.error)}</b><small>Nothing was changed, so the adjustments don't apply to this photo.</small></span></li>`; return; }
  if (!it.C) { v.textContent = 'Checking…'; v.className = 'verdict s-busy'; $('checks').innerHTML = ''; return; }
  const order = { fail: 0, warn: 1, pass: 2 };
  const list = [...it.C].sort((a, b) => order[a.level] - order[b.level]);
  if (it.enc?.note) list.push({ level: 'warn', title: 'File size', detail: it.enc.note });
  v.textContent = it.status === 'pass' ? 'Ready to upload' : it.status === 'warn' ? 'Usable – review the notes' : 'Retake recommended';
  v.className = 'verdict s-' + it.status;
  $('checks').innerHTML = list.map(c => `<li class="s-${c.level}"><span><b>${esc(c.title)}</b>${c.detail ? `<small>${esc(c.detail)}</small>` : ''}</span></li>`).join('');
}

// ---------- adjustments (per photo) ----------
function syncControls() {
  const a = cur?.adj || DEF_ADJ();
  const hr = a.head != null ? a.head : cur?.R ? Math.round(cur.R.meta.headRatio * 100) : 74;
  const P = E.PRESETS[settings.preset];
  $('head').value = hr; $('headO').textContent = `${hr}%${P.mmH ? ' · ' + (hr / 100 * P.mmH).toFixed(1) + ' mm' : ''}${a.head == null ? ' · auto' : ''}${hr < P.hmin * 100 || hr > P.hmax * 100 ? ` · outside ${Math.round(P.hmin * 100)}–${Math.round(P.hmax * 100)}%` : ''}`;
  $('headHint').textContent = `Allowed for this format: ${Math.round(P.hmin * 100)}–${Math.round(P.hmax * 100)}% of the photo. Set automatically; drag to fine-tune.`;
  $('shift').value = a.shift; $('shiftO').textContent = a.shift > 0 ? '+' + a.shift : a.shift;
  $('bright').value = a.bright; $('brightO').textContent = a.bright > 0 ? '+' + a.bright : a.bright;
  $('auto').checked = a.auto;
  $('enh').checked = a.enh !== false; $('estr').value = a.estr ?? 60; $('estrO').textContent = a.enh === false ? 'off' : (a.estr ?? 60); $('estr').disabled = a.enh === false;
}
for (const [id, key] of [['head', 'head'], ['shift', 'shift'], ['bright', 'bright']]) {
  $(id).addEventListener('input', () => { if (!cur) return; cur.adj[key] = +$(id).value; syncControls(); rerenderCur(); });
}
$('auto').onchange = () => { if (!cur) return; cur.adj.auto = $('auto').checked; rerenderCur(); };
$('enh').onchange = () => { if (!cur) return; cur.adj.enh = $('enh').checked; syncControls(); rerenderCur(); };
$('estr').addEventListener('input', () => { $('estrO').textContent = $('estr').value; });
$('estr').addEventListener('change', () => { if (!cur) return; cur.adj.estr = +$('estr').value; syncControls(); rerenderCur(); }); // heavier: apply on release
$('resetBtn').onclick = () => { if (!cur) return; cur.adj = DEF_ADJ(); syncControls(); rerenderCur(); };

// ---------- saving ----------
const outName = it => (it.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim() || 'photo') + '_dubai.jpg';
$('dlBtn').onclick = async () => {
  if (!canSave() || !cur?.enc) return;
  try { await saveFile(outName(cur), cur.enc.blob); }
  catch (e) { if (e?.code !== 'declined') $('dlHint').textContent = 'Could not save (' + (e?.code || e) + '). Right-click the photo and choose “Save image as…”.'; }
};
$('zipBtn').onclick = async () => {
  if (!canSave() || !window.JSZip) return;
  const zip = new JSZip(); const used = new Set();
  for (const it of items) if (it.enc) {
    let n = outName(it), k = 2; while (used.has(n)) n = n.replace(/(_\d+)?_dubai\.jpg$/, `_${k++}_dubai.jpg`); used.add(n);
    zip.file(n, it.enc.blob);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  try { await saveFile('dubai_visa_photos.zip', blob); } catch (e) { /* declined */ }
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

// ---------- free AI redraw hand-off (ChatGPT / Gemini) ----------
const REDRAW_PROMPT = `Make this photo a passport photo as per ICAO guidelines for passport photographs (35 × 45 mm):
- Straight face, mouth closed, eyes looking at the camera, head centred
- Plain white background, even lighting, no shadows
- Clear, sharp photo with natural colours only
- No smile, no teeth visible
- Wide shoulders visible
- Remove spectacles / glasses
- Remove forelock, hair properly tied
Keep the person's face, features and skin tone exactly the same. Do not change their identity.`;
document.querySelectorAll('[data-redraw]').forEach(link => link.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(REDRAW_PROMPT); $('redrawMsg').textContent = 'Prompt copied. In the new tab: attach the client photo, paste the prompt (Ctrl+V), send, then download the result and drop it here.'; }
  catch { $('redrawMsg').textContent = 'Copy the prompt below, attach the client photo in the new tab, paste the prompt and send.'; $('redrawPrompt').hidden = false; }
}));
$('redrawPrompt').textContent = REDRAW_PROMPT;
