// Visa photo engine: runs fully in the browser. No photo leaves the device.
// Face landmarks + matting come from Human (github.com/vladmandic/human), MIT licence.
import { Human } from './human.esm.js';
import { upscale4x } from './sr.js?v=2026-12-19.11';

const MODEL_FILES = ['blazeface', 'facemesh', 'iris', 'emotion', 'rvm'];

// head = top of hair to chin as a share of photo height; hmin/hmax = allowed range for that format
export const PRESETS = {
  accepted: { label: 'Dubai accepted format – 1165 × 1350 px (matches your accepted photos)', w: 1165, h: 1350, minKB: 500, maxKB: 990, head: 0.60, hmin: 0.55, hmax: 0.70, top: 0.06, mmH: 0 },
  passport: { label: 'Passport 35 × 45 mm – 1050 × 1350 px (matches your accepted photo)', w: 1050, h: 1350, minKB: 200, maxKB: 990, head: 0.59, hmin: 0.55, hmax: 0.68, top: 0.113, mmH: 45 },
  icao: { label: 'ICAO 51 × 51 mm (2 × 2 in) – 1200 × 1200 px', w: 1200, h: 1200, minKB: 200, maxKB: 990, head: 0.60, hmin: 0.50, hmax: 0.69, top: 0.10, mmH: 51 },
  dubai: { label: 'Dubai / UAE portal – 1016 × 1300 px', w: 1016, h: 1300, minKB: 200, maxKB: 990, head: 0.56, hmin: 0.50, hmax: 0.72, top: 0.06, mmH: 55 },
  gdrfa: { label: 'GDRFA upload – 1016 × 1300 px, 200–600 KB', w: 1016, h: 1300, minKB: 200, maxKB: 600, head: 0.56, hmin: 0.50, hmax: 0.72, top: 0.06, mmH: 55 },
  icao600: { label: 'ICAO 51 × 51 mm, small file – 600 × 600 px', w: 600, h: 600, minKB: 50, maxKB: 990, head: 0.60, hmin: 0.50, hmax: 0.69, top: 0.10, mmH: 51 },
  p3545: { label: 'Passport 35 × 45 mm, small file – 413 × 531 px', w: 413, h: 531, minKB: 30, maxKB: 990, head: 0.59, hmin: 0.55, hmax: 0.68, top: 0.113, mmH: 45 },
};


let human = null;

// ---------- model loading ----------
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}
function b64ToBytes(b64) {
  const bin = atob(b64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

// which backend is fastest here: a real GPU (WebGL), else WebAssembly SIMD (fast on any CPU)
function pickBackend() {
  const forced = new URLSearchParams(location.search).get('backend') || window.__backend;
  if (forced) return forced;
  try {
    const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    if (!gl) return 'wasm';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const r = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    if (/swiftshader|llvmpipe|software|basic render/i.test(r)) return 'wasm';
    return 'webgl';
  } catch { return 'wasm'; }
}
export let backendInUse = '';
const triedBackends = new Set();

export async function init(onProgress = () => {}) {
  if (human) return human;
  // weights ship as .js files (works from a plain file and from any host); serve them to tfjs through fetch
  const files = [...MODEL_FILES, 'wasm', 'sr'];
  let done = 0;
  const have = m => window.__W && window.__W[m === 'wasm' ? 'tfjs-backend-wasm-simd.wasm' : m + '.bin'] && (m !== 'sr' || window.__SR_MANIFEST);
  await Promise.all(files.map(m => (have(m) ? Promise.resolve() : loadScript(`models/${m}.bin.js`)).then(() => onProgress(0.8 * ++done / files.length))));
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => {
    const u = typeof url === 'string' ? url : (url && url.url) || String(url);
    const name = u.split('/').pop().split('?')[0];
    if (window.__W && window.__W[name]) {
      const type = name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      const body = name.endsWith('.json') ? window.__W[name] : b64ToBytes(window.__W[name]);
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': type } }));
    }
    return realFetch(url, opts);
  };
  const base = window.__BASE || new URL('models/', location.href).href;
  human = new Human({
    modelBasePath: base,
    wasmPath: base,
    backend: pickBackend(),
    cacheModels: false,
    warmup: 'none',
    cacheSensitivity: 0,
    skipAllowed: false,
    debug: false,
    filter: { enabled: false },
    gesture: { enabled: false },
    body: { enabled: false },
    hand: { enabled: false },
    object: { enabled: false },
    face: {
      enabled: true,
      detector: { rotation: true, maxDetected: 3, minConfidence: 0.3, skipFrames: 0, skipTime: 0 },
      mesh: { enabled: true },
      iris: { enabled: true },
      emotion: { enabled: true, skipFrames: 0, skipTime: 0 },
      description: { enabled: false },
      antispoof: { enabled: false }, liveness: { enabled: false }, attention: { enabled: false },
    },
    segmentation: { enabled: true, modelPath: 'rvm.json', ratio: 0.5, mode: 'alpha' },
  });
  window.__human = human;
  const order = [human.config.backend, 'wasm', 'webgl', 'cpu'].filter((v, i, a) => a.indexOf(v) === i);
  let ok = false;
  for (const be of order) {
    try { human.config.backend = be; await human.init(); if (human.tf.getBackend() === be) { ok = true; break; } } catch (e) { console.warn('backend', be, e); }
  }
  if (!ok) await human.init();
  backendInUse = human.tf.getBackend();
  await human.load();
  onProgress(0.9);
  // warm up once so the first real photo is not slowed by shader / kernel compilation
  try {
    const w = mk(256, 256); const x = w.getContext('2d'); x.fillStyle = '#999'; x.fillRect(0, 0, 256, 256);
    await human.detect(letterbox(w, DET).c);
    const t = await human.segmentation(letterbox(w, segSize()).c); if (t) t.dispose();
  } catch {}
  onProgress(1);
  return human;
}
const segSize = () => 512; // same size on every engine: the matting model keeps state sized to its input

// ---------- helpers ----------
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const ctx2 = c => c.getContext('2d', { willReadFrequently: true });
const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];

function median(arr) { if (!arr.length) return 0; const a = Float32Array.from(arr).sort(); return a[a.length >> 1]; }

// every model input is letterboxed onto a fixed square so the GPU texture pool does not grow per image size
function letterbox(canvas, S, fill = '#808080') {
  const k = Math.min(S / canvas.width, S / canvas.height);
  const w = Math.round(canvas.width * k), h = Math.round(canvas.height * k);
  const ox = Math.floor((S - w) / 2), oy = Math.floor((S - h) / 2);
  const c = mk(S, S); const x = c.getContext('2d');
  x.fillStyle = fill; x.fillRect(0, 0, S, S); x.imageSmoothingQuality = 'high'; x.drawImage(canvas, ox, oy, w, h);
  return { c, k, ox, oy, w, h };
}

const DET = 1024;
async function detectFaces(canvas) {
  if (window.__simBroken && human.tf.getBackend() === window.__simBroken) return [];
  const L = letterbox(canvas, DET);
  const res = await human.detect(L.c);
  const back = p => [(p[0] - L.ox) / L.k, (p[1] - L.oy) / L.k, p[2]];
  return (res.face || []).filter(f => f.mesh && f.mesh.length >= 468)
    .map(f => ({ ...f, mesh: f.mesh.map(back), box: [(f.box[0] - L.ox) / L.k, (f.box[1] - L.oy) / L.k, f.box[2] / L.k, f.box[3] / L.k] }))
    .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
}

let segToggle = false;
export let usedCpuMatte = false;
async function segment(canvas, face) {
  const runAt = async S => {
    segToggle = !segToggle; human.config.segmentation.ratio = segToggle ? 0.5 : 0.5001; // resets RVM's recurrent state
    const L = letterbox(canvas, S, '#d0d0d0');
    let t = await human.segmentation(L.c); if (t) t.dispose(); // first pass settles the recurrent state
    t = await human.segmentation(L.c);
    if (!t) throw new Error('Background model did not run');
    const [h, w] = t.shape; const d = await t.data(); t.dispose();
    return { L, d, w, h };
  };
  // some GPUs return a broken matte (all on / all off); detect and redo on the CPU
  const bad = ({ L, d, w }) => {
    let on = 0, n = 0, edge = 0, en = 0;
    for (let y = L.oy; y < L.oy + L.h; y += 4) for (let x = L.ox; x < L.ox + L.w; x += 4) { on += d[(y * w + x) * 4 + 3] > 128; n++; }
    const y = L.oy + 1; for (let x = L.ox; x < L.ox + L.w; x += 4) { edge += d[(y * w + x) * 4 + 3] > 128; en++; }
    const f = on / n;
    // the face centre must be solid foreground
    const fx = Math.round(L.ox + face[0] * L.k), fy = Math.round(L.oy + face[1] * L.k), fr = Math.max(2, Math.round(face[2] * L.k * 0.2));
    let fon = 0, fn = 0;
    for (let y = fy - fr; y <= fy + fr; y += 2) for (let x = fx - fr; x <= fx + fr; x += 2) { if (x < 0 || y < 0 || x >= w || y >= L.oy + L.h) continue; fon += d[(y * w + x) * 4 + 3] > 200; fn++; }
    // a real matte is smooth; a broken GPU run looks striped
    let rough = 0, rn = 0;
    for (let y = L.oy + 2; y < L.oy + L.h - 2; y += 6) for (let x = L.ox + 1; x < L.ox + L.w - 1; x += 2) { rough += Math.abs(d[(y * w + x) * 4 + 3] - d[(y * w + x + 1) * 4 + 3]); rn++; }
    return f < 0.03 || f > 0.97 || edge / en > 0.9 || (fn && fon / fn < 0.85) || rough / rn > 12;
  };
  let r = await runAt(segSize());
  if (backendInUse === 'webgl' && bad(r)) {
    const tf = human.tf, prev = tf.getBackend();
    for (const be of ['wasm', 'cpu']) {
      try { if (await tf.setBackend(be)) { r = await runAt(512); usedCpuMatte = true; break; } } catch {}
    }
    await tf.setBackend(prev);
  }
  const { L, d, w, h } = r;
  const a = mk(w, h); const ac = ctx2(a); const id = ac.createImageData(w, h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) { id.data[j] = id.data[j + 1] = id.data[j + 2] = 255; id.data[j + 3] = d[j + 3]; }
  ac.putImageData(id, 0, 0);
  const full = mk(canvas.width, canvas.height); const fc = ctx2(full);
  fc.imageSmoothingQuality = 'high';
  fc.drawImage(a, L.ox, L.oy, L.w, L.h, 0, 0, full.width, full.height);
  const all = fc.getImageData(0, 0, full.width, full.height).data;
  const out = new Uint8ClampedArray(full.width * full.height);
  for (let i = 0; i < out.length; i++) out[i] = all[i * 4 + 3];
  return out;
}

function samplePatch(px, W, H, p, r) {
  const out = [];
  for (let y = Math.round(p[1] - r); y <= p[1] + r; y++) for (let x = Math.round(p[0] - r); x <= p[0] + r; x++) {
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const i = (y * W + x) * 4; out.push([px[i], px[i + 1], px[i + 2]]);
  }
  return out;
}
const toCbCr = (r, g, b) => [128 - 0.168736 * r - 0.331264 * g + 0.5 * b, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b];

function laplacianVar(px, W, box) {
  // sharpness on face region, normalised to ~300px face width
  const [x0, y0, bw, bh] = box.map(Math.round);
  const step = Math.max(1, Math.round(bw / 300));
  let s = 0, s2 = 0, n = 0;
  const g = (x, y) => { const i = (y * W + x) * 4; return lum(px[i], px[i + 1], px[i + 2]); };
  for (let y = y0 + step; y < y0 + bh - step; y += step) for (let x = x0 + step; x < x0 + bw - step; x += step) {
    const v = 4 * g(x, y) - g(x - step, y) - g(x + step, y) - g(x, y - step) - g(x, y + step);
    s += v; s2 += v * v; n++;
  }
  return n ? s2 / n - (s / n) ** 2 : 0;
}


// crop thin plain frame lines (white / black borders from screenshots or scans) so they are not mistaken for the photo
function trimBorders(c) {
  const W = c.width, H = c.height, d = ctx2(c).getImageData(0, 0, W, H).data;
  const line = (horiz, idx) => {
    let s = [0, 0, 0], s2 = 0, n = 0;
    const len = horiz ? W : H;
    for (let t = 0; t < len; t += 2) {
      const i = (horiz ? idx * W + t : t * W + idx) * 4;
      s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; s2 += d[i] * d[i] + d[i + 1] * d[i + 1] + d[i + 2] * d[i + 2]; n++;
    }
    const m = s.map(v => v / n); const v = s2 / n / 3 - (m[0] ** 2 + m[1] ** 2 + m[2] ** 2) / 3;
    return { m, sd: Math.sqrt(Math.max(0, v)) };
  };
  const maxT = Math.max(2, Math.round(Math.min(W, H) * 0.03));
  const cut = (horiz, from, step) => {
    // count plain lines from the edge; trim them only if real content follows right after
    let n = 0;
    while (n < maxT && line(horiz, from + step * n).sd < 6) n++;
    if (n === 0 || n >= maxT) return 0;
    return line(horiz, from + step * n).sd > 12 ? n + 1 : 0; // +1 also drops the soft anti-aliased edge line
  };
  const t = cut(true, 0, 1), b = cut(true, H - 1, -1), l = cut(false, 0, 1), r = cut(false, W - 1, -1);
  if (!(t || b || l || r)) return c;
  const o = mk(W - l - r, H - t - b); ctx2(o).drawImage(c, l, t, o.width, o.height, 0, 0, o.width, o.height);
  return o;
}

// ---------- analysis (expensive, once per photo) ----------
export async function analyze(source, opts = {}) {
  const onStage = opts.onStage || (() => {});
  if (!human) await init();
  const bmp = source instanceof ImageBitmap ? source : await createImageBitmap(source, { imageOrientation: 'from-image' });
  const k0 = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  let c0 = mk(bmp.width * k0, bmp.height * k0);
  ctx2(c0).drawImage(bmp, 0, 0, c0.width, c0.height);
  c0 = trimBorders(c0);

  let faces = await detectFaces(c0);
  // some laptop graphics chips return garbage to Chrome: if nothing is found, retry on the other engines
  // and keep using whichever one works
  if (!faces.length) {
    const start = backendInUse;
    for (const be of ['wasm', 'cpu', 'webgl']) {
      if (be === start || triedBackends.has(be)) continue;
      triedBackends.add(be);
      try {
        human.config.backend = be; await human.init();
        if (human.tf.getBackend() !== be) continue;
        backendInUse = be;
        faces = await detectFaces(c0);
        if (!faces.length) faces = await detectFaces(c0); // first run after switching can come back empty
        if (faces.length) break;
      } catch (e) { console.warn('backend retry', be, e); }
    }
    if (!faces.length && backendInUse !== start) { try { human.config.backend = start; await human.init(); backendInUse = human.tf.getBackend(); } catch {} }
  }
  if (!faces.length) return { ok: false, error: 'No face found. Use a clear, front-facing photo of one person.' };
  const faceCount = faces.length;
  let f = faces[0];
  // AI sharpening: if the photo is too small or soft for the output size, upscale it 4x with the free
  // in-browser AI model (Real-ESRGAN), sized so the head ends up just above the size the output needs
  let srUsed = false, k0eff = k0, preSR = null;
  if (opts.sr !== false && backendInUse !== 'cpu') {
    const fh = dist(f.mesh[10], f.mesh[152]), headPx = fh * 1.4, needPx = 0.6 * 1350;
    if (headPx < needPx * 0.72) {
      try {
        const fIn = Math.min(1, (needPx * 1.0 / 4) / headPx);
        // only the head-and-shoulders area that can end up in the photo (generous above the head for turbans)
        const fcx = (f.mesh[234][0] + f.mesh[454][0]) / 2, ftop = f.mesh[10][1] - fh * 0.4;
        const rx0 = Math.max(0, Math.floor(fcx - headPx * 1.3)), rx1 = Math.min(c0.width, Math.ceil(fcx + headPx * 1.3));
        const ry0 = Math.max(0, Math.floor(ftop - headPx * 0.45)), ry1 = Math.min(c0.height, Math.ceil(f.mesh[152][1] + headPx * 1.1));
        const inp = mk((rx1 - rx0) * fIn, (ry1 - ry0) * fIn); const ix = ctx2(inp); ix.imageSmoothingQuality = 'high';
        ix.drawImage(c0, rx0, ry0, rx1 - rx0, ry1 - ry0, 0, 0, inp.width, inp.height);
        onStage('AI sharpening…', 0);
        preSR = { full: c0, rx0, ry0, rw: rx1 - rx0, rh: ry1 - ry0 };
        const up = await upscale4x(human.tf, inp, p => onStage('AI sharpening…', p));
        const sc = up.width / (rx1 - rx0);
        c0 = up; k0eff = k0 * sc; srUsed = true;
        f = { ...f, mesh: f.mesh.map(p => [(p[0] - rx0) * sc, (p[1] - ry0) * sc, p[2]]), box: [(f.box[0] - rx0) * sc, (f.box[1] - ry0) * sc, f.box[2] * sc, f.box[3] * sc] };
        faces = faces.map((x, i) => (i ? x : f));
      } catch (e) { console.warn('AI sharpening skipped', e); }
      onStage('', 1);
    }
  }
  const eyeL = mid(f.mesh[33], f.mesh[133]), eyeR = mid(f.mesh[362], f.mesh[263]);
  const roll = Math.atan2(eyeR[1] - eyeL[1], eyeR[0] - eyeL[0]);

  // straighten: rotate whole photo so the eyes are level (no face editing)
  let c1 = c0;
  if (Math.abs(roll) > 0.004) {
    const piv = mid(eyeL, eyeR);
    c1 = mk(c0.width, c0.height); const x = ctx2(c1);
    x.imageSmoothingQuality = 'high';
    x.drawImage(c0, 0, 0); // corners keep the unrotated pixels (wall or clothing) instead of empty wedges
    x.translate(piv[0], piv[1]); x.rotate(-roll); x.translate(-piv[0], -piv[1]);
    x.drawImage(c0, 0, 0);
    // rotate the landmarks with the photo instead of detecting again
    const cs = Math.cos(-roll), sn = Math.sin(-roll);
    const rot = p => { const dx = p[0] - piv[0], dy = p[1] - piv[1]; return [piv[0] + dx * cs - dy * sn, piv[1] + dx * sn + dy * cs, p[2]]; };
    f = { ...f, mesh: f.mesh.map(rot) };
  }
  const W = c1.width, H = c1.height;
  const px = ctx2(c1).getImageData(0, 0, W, H).data;
  let segCanvas = c1, segK = 1;
  if (preSR) {
    // the AI-sharpened crop confuses the background model; cut the person out of the full original photo,
    // rotated the same way, then crop that matte to the sharpened area
    segK = preSR.rw / c1.width;
    const F = preSR.full, r2 = mk(F.width, F.height), rx = ctx2(r2);
    rx.imageSmoothingQuality = 'high';
    rx.drawImage(F, 0, 0);
    if (Math.abs(roll) > 0.004) {
      const piv = mid(eyeL, eyeR); const pv = [piv[0] * segK + preSR.rx0, piv[1] * segK + preSR.ry0];
      rx.translate(pv[0], pv[1]); rx.rotate(-roll); rx.translate(-pv[0], -pv[1]); rx.drawImage(F, 0, 0);
    }
    segCanvas = r2;
  }
  const faceSeg = preSR
    ? [(f.mesh[234][0] + f.mesh[454][0]) / 2 * segK + preSR.rx0, f.mesh[1][1] * segK + preSR.ry0, dist(f.mesh[234], f.mesh[454]) * segK]
    : [(f.mesh[234][0] + f.mesh[454][0]) / 2, f.mesh[1][1], dist(f.mesh[234], f.mesh[454])];
  let alpha = await segment(segCanvas, faceSeg);
  if (segCanvas !== c1) {
    const sw = segCanvas.width, sh = segCanvas.height, a1 = mk(sw, sh), ax = ctx2(a1), id = ax.createImageData(sw, sh);
    for (let i = 0; i < sw * sh; i++) { id.data[i * 4 + 3] = alpha[i]; }
    ax.putImageData(id, 0, 0);
    const a2 = mk(c1.width, c1.height), bx = ctx2(a2); bx.imageSmoothingQuality = 'high';
    bx.drawImage(a1, preSR.rx0, preSR.ry0, preSR.rw, preSR.rh, 0, 0, c1.width, c1.height);
    const d2 = bx.getImageData(0, 0, c1.width, c1.height).data;
    alpha = new Uint8ClampedArray(c1.width * c1.height); for (let i = 0; i < alpha.length; i++) alpha[i] = d2[i * 4 + 3];
  }

  const m = f.mesh;
  const chin = m[152], forehead = m[10];
  const faceL = m[234], faceR = m[454];
  const faceW = dist(faceL, faceR);
  const faceH = dist(forehead, chin);
  const cx = (faceL[0] + faceR[0]) / 2;

  // original background colour (for white balance)
  const bg = [];
  for (let y = 0; y < chin[1]; y += 3) for (let x = 0; x < W; x += 3) { const i = y * W + x; if (alpha[i] < 10 && alpha[i] !== undefined) { const j = i * 4; if (px[j + 3] > 0) bg.push([px[j], px[j + 1], px[j + 2]]); } }
  const bgMed = bg.length > 50 ? [0, 1, 2].map(c => median(bg.map(p => p[c]))) : null;
  const avgAll = [0, 0, 0]; let nAll = 0;
  for (let i = 0; i < W * H; i += 13) { const j = i * 4; avgAll[0] += px[j]; avgAll[1] += px[j + 1]; avgAll[2] += px[j + 2]; nAll++; }
  const avg = avgAll.map(v => v / Math.max(1, nAll));

  // matte refinement: on a plain wall, anything near the person that clearly differs from the wall is solid
  // (fixes see-through turbans, dark hair buns, dark clothes against light walls)
  if (bgMed) {
    let v = 0; for (const p of bg) v += (p[0] - bgMed[0]) ** 2 + (p[1] - bgMed[1]) ** 2 + (p[2] - bgMed[2]) ** 2;
    const sd = Math.sqrt(v / bg.length / 3);
    if (sd < 22) {
      const t0 = Math.max(45, sd * 3.2), t1 = t0 + 55;
      for (let i = 0; i < W * H; i++) {
        const a = alpha[i]; if (a < 20 || a > 245) continue;
        const j = i * 4;
        const dc = Math.hypot(px[j] - bgMed[0], px[j + 1] - bgMed[1], px[j + 2] - bgMed[2]);
        if (dc > t0) alpha[i] = Math.max(a, 255 * clamp((dc - t0) / (t1 - t0), 0, 1));
      }
      // grow the person outward into clearly non-wall pixels around the head (turban knots, hair buns)
      const x0 = Math.max(0, Math.round(cx - faceW * 0.7)), x1 = Math.min(W - 1, Math.round(cx + faceW * 0.7));
      const yMax = Math.min(H - 1, Math.round(forehead[1]));
      const q = new Int32Array(W * H); let qh = 0, qt = 0;
      const strong = i => { const j = i * 4; return Math.hypot(px[j] - bgMed[0], px[j + 1] - bgMed[1], px[j + 2] - bgMed[2]) > t0 + 20; };
      for (let y = 0; y <= yMax; y++) for (let x = x0; x <= x1; x++) { const i = y * W + x; if (alpha[i] > 200) q[qt++] = i; }
      while (qh < qt) {
        const i = q[qh++], x = i % W, y = (i / W) | 0;
        for (const k of [i - 1, i + 1, i - W, i + W]) {
          const kx = k % W, ky = (k / W) | 0;
          if (k < 0 || ky > yMax || kx < x0 || kx > x1 || Math.abs(kx - x) > 1 || alpha[k] > 200) continue;
          if (!strong(k)) continue;
          alpha[k] = 255; q[qt++] = k;
        }
      }
    }
  }

  // the matting model is unsure at the photo's borders: where the person runs off an edge, keep the matte solid to the edge
  {
    const k = Math.max(3, Math.round(Math.min(W, H) * 0.02));
    for (let y = 0; y < H; y++) {
      const a0 = alpha[y * W + k], a1 = alpha[y * W + W - 1 - k];
      for (let x = 0; x < k; x++) { const i = y * W + x; if (alpha[i] < a0) alpha[i] = a0; const j = y * W + W - 1 - x; if (alpha[j] < a1) alpha[j] = a1; }
    }
    for (let x = 0; x < W; x++) {
      const t0 = alpha[k * W + x], b0 = alpha[(H - 1 - k) * W + x];
      for (let y = 0; y < k; y++) { const i = y * W + x; if (alpha[i] < t0) alpha[i] = t0; const j = (H - 1 - y) * W + x; if (alpha[j] < b0) alpha[j] = b0; }
    }
  }

  // crown = top of hair / head covering, from the matte
  const tops = [];
  for (let x = Math.round(cx - faceW * 0.3); x <= cx + faceW * 0.3; x += 2) {
    if (x < 0 || x >= W) continue;
    for (let y = 0; y < forehead[1]; y++) if (alpha[y * W + x] > 128) { tops.push(y); break; }
  }
  tops.sort((a, b) => a - b);
  let crown = tops.length ? tops[Math.floor(tops.length * 0.15)] : forehead[1] - faceH * 0.28;
  let crownFromMatte = true;
  if (!tops.length || crown > forehead[1] - faceH * 0.05 || crown < forehead[1] - faceH * 1.3) { crown = forehead[1] - faceH * 0.28; crownFromMatte = false; }
  const crownCut = crown <= 2; // head touches top edge of photo
  // hair cut by the top edge: estimate where the top of the hair really is (typically 0.4 face-heights above the forehead)
  if (crownCut) crown = Math.min(crown, forehead[1] - faceH * 0.40);

  // skin model from cheeks + forehead
  const skin = [];
  for (const i of [50, 280, 101, 330, 205, 425, 151, 9]) skin.push(...samplePatch(px, W, H, m[i], Math.max(2, faceW * 0.025)));
  const cbcr = skin.map(([r, g, b]) => toCbCr(r, g, b));
  const mcb = median(cbcr.map(v => v[0])), mcr = median(cbcr.map(v => v[1]));
  const scb = Math.max(3, Math.sqrt(cbcr.reduce((s, v) => s + (v[0] - mcb) ** 2, 0) / cbcr.length));
  const scr = Math.max(3, Math.sqrt(cbcr.reduce((s, v) => s + (v[1] - mcr) ** 2, 0) / cbcr.length));
  const skinL = median(skin.map(([r, g, b]) => lum(r, g, b)));
  const cheekL = median(samplePatch(px, W, H, m[205], faceW * 0.04).map(p => lum(...p)));
  const cheekR = median(samplePatch(px, W, H, m[425], faceW * 0.04).map(p => lum(...p)));

  // hair / head covering model (between crown and forehead)
  const hairPx = [];
  for (let y = Math.round(crown + (forehead[1] - crown) * 0.2); y < forehead[1] - faceH * 0.06; y += 2)
    for (let x = Math.round(cx - faceW * 0.25); x < cx + faceW * 0.25; x += 2) {
      const i = y * W + x; if (alpha[i] > 200) hairPx.push([px[i * 4], px[i * 4 + 1], px[i * 4 + 2]]);
    }
  const hair = hairPx.length > 20 ? [0, 1, 2].map(c => median(hairPx.map(p => p[c]))) : [30, 25, 22];

  // pose / expression checks
  const rot = f.rotation?.angle || { yaw: 0, pitch: 0 };
  const yaw = rot.yaw * 180 / Math.PI, pitch = rot.pitch * 180 / Math.PI;
  const ear = (a, b, c, d) => dist(m[a], m[b]) / dist(m[c], m[d]);
  const eyeOpen = Math.min(ear(159, 145, 33, 133), ear(386, 374, 362, 263));
  const mouthGap = dist(m[13], m[14]) / faceH;
  const emo = Object.fromEntries((f.emotion || []).map(e => [e.emotion, e.score]));
  // asymmetry of face edges vs nose = sideways turn independent of model angle
  const noseX = m[1][0];
  const turn = (noseX - faceL[0]) / Math.max(1, faceR[0] - noseX);
  const sharp = laplacianVar(px, W, [cx - faceW * 0.35, m[168][1], faceW * 0.7, chin[1] - m[168][1]]);
  const bottomRoom = (H - chin[1]) / faceH; // body below chin available in photo
  // clothing colour on the shoulders (white clothes vanish into a white background)
  const cl = [];
  for (let y = Math.round(chin[1] + faceH * 0.35); y < Math.min(H, chin[1] + faceH * 0.9); y += 3)
    for (const side of [-1, 1]) for (let x = Math.round(cx + side * faceW * 0.55); Math.abs(x - cx) < faceW * 1.1 && x >= 0 && x < W; x += 3 * side) {
      const i = y * W + x; if (alpha[i] > 220) cl.push(lum(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]));
    }
  const clothL = cl.length > 30 ? median(cl) : null;

  return {
    ok: true, px, alpha, W, H, mesh: m, faceCount,
    geo: { crown, chin: chin[1], forehead: forehead[1], cx, faceW, faceH, eyeY: (m[33][1] + m[263][1]) / 2, crownFromMatte, crownCut, bottomRoom },
    color: { avg, clothL, mcb, mcr, scb, scr, skinL, cheekL, cheekR, hair, bgMed },
    pose: { roll: roll * 180 / Math.PI, yaw, pitch, turn, eyeOpen, mouthGap, emo, sharp, srcFaceH: faceH / k0eff, srUsed },
  };
}



// ---------- colour helpers (sRGB <-> CIE Lab, D65) ----------
const S2L = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; S2L[i] = c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92; }
const L2S = new Uint8ClampedArray(4097);
for (let i = 0; i <= 4096; i++) { const c = i / 4096; L2S[i] = Math.round(255 * (c > 0.0031308 ? 1.055 * c ** (1 / 2.4) - 0.055 : 12.92 * c)); }
const fLab = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
const fInv = t => (t > 0.206893 ? t * t * t : (t - 16 / 116) / 7.787);
function rgb2lab(r, g, b, out) {
  const R = S2L[r], G = S2L[g], B = S2L[b];
  const x = fLab((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = fLab(0.2126 * R + 0.7152 * G + 0.0722 * B), z = fLab((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  out[0] = 116 * y - 16; out[1] = 500 * (x - y); out[2] = 200 * (y - z); return out;
}
function lab2rgb(L, a, b, out) {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const X = fInv(fx) * 0.95047, Y = fInv(fy), Z = fInv(fz) * 1.08883;
  const R = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, G = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, B = 0.0557 * X - 0.204 * Y + 1.057 * Z;
  const q = v => L2S[Math.max(0, Math.min(4096, Math.round(v * 4096)))];
  out[0] = q(R); out[1] = q(G); out[2] = q(B); return out;
}
// skin tone of the accepted Leverage Visas photos (average of 4 accepted photos, CIE Lab)
export const ACCEPTED_SKIN = { L: 73, a: 20.2, b: 22.8 };

// ---------- studio enhance: evens face lighting, softens skin & grain, sharpens eyes / hair ----------
// Works on the real photo only; nothing is redrawn. Cached per photo and strength.
const EYE_L = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_R = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];
const LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
const BROW_L = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
const BROW_R = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
const NOSTRIL = [98, 97, 2, 326, 327, 294, 278, 344, 440, 275, 4, 45, 220, 115, 48, 64];

function boxBlurF(src, W, H, r, out, tmp) {
  // separable running-sum box filter on Float32Array
  const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    const o = y * W; let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[o + Math.min(W - 1, Math.max(0, x))];
    for (let x = 0; x < W; x++) {
      tmp[o + x] = acc / n;
      acc += src[o + Math.min(W - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = acc / n;
      acc += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}

function enhance(A, strength) {
  const { W, H, px, alpha, mesh: m, geo, color } = A;
  const N = W * H, k = strength / 100;
  const out = new Uint8ClampedArray(px);
  if (k <= 0) return out;

  // 1) even lighting: lift the darker side of the face (fixes one-sided shadows)
  const dark = Math.min(color.cheekL, color.cheekR), light = Math.max(color.cheekL, color.cheekR);
  const ratio = clamp(light / Math.max(1, dark), 1, 1.45);
  const dir = color.cheekL < color.cheekR ? -1 : 1; // which side is dark (image left = -1)
  const lift = (ratio - 1) * (0.55 + 0.35 * k);
  // 2) skin mask: skin colour inside the face / neck, minus eyes, brows, lips, nostrils
  const mc = mk(W, H), mx = ctx2(mc);
  mx.fillStyle = '#fff';
  mx.beginPath(); mx.ellipse(geo.cx, (geo.forehead + geo.chin) / 2 + geo.faceH * 0.1, geo.faceW * 0.62, geo.faceH * 0.78, 0, 0, 2 * Math.PI); mx.fill();
  mx.globalCompositeOperation = 'destination-out'; mx.lineJoin = 'round';
  for (const [poly, wd] of [[EYE_L, 0.05], [EYE_R, 0.05], [LIPS, 0.02], [BROW_L, 0.035], [BROW_R, 0.035], [NOSTRIL, 0.01]]) {
    mx.beginPath(); poly.forEach((p, i) => (i ? mx.lineTo(m[p][0], m[p][1]) : mx.moveTo(m[p][0], m[p][1]))); mx.closePath();
    mx.lineWidth = geo.faceW * wd; mx.fill(); mx.stroke();
  }
  const mb = mk(W, H), mbx = ctx2(mb); mbx.filter = `blur(${Math.max(2, Math.round(geo.faceW / 60))}px)`; mbx.drawImage(mc, 0, 0);
  const md = mbx.getImageData(0, 0, W, H).data;
  const skinW = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = md[i * 4 + 3] / 255; if (a < 0.02 || alpha[i] < 150) continue;
    const j = i * 4; const [cb, cr] = toCbCr(px[j], px[j + 1], px[j + 2]);
    const dz = ((cb - color.mcb) / color.scb) ** 2 + ((cr - color.mcr) / color.scr) ** 2;
    skinW[i] = a * clamp((16 - dz) / 8, 0, 1);
  }
  // 3) edge-preserving smoothing (guided filter) per channel, used on skin only
  const r = Math.max(2, Math.round(geo.faceW * (0.012 + 0.01 * k)));
  const eps = (6 + 14 * k) ** 2;
  const I = new Float32Array(N), I2 = new Float32Array(N), mI = new Float32Array(N), mII = new Float32Array(N), tmp = new Float32Array(N);
  const aA = new Float32Array(N), bB = new Float32Array(N), mA = new Float32Array(N), mB = new Float32Array(N);
  const smooth = [new Uint8ClampedArray(N), new Uint8ClampedArray(N), new Uint8ClampedArray(N)];
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < N; i++) { const v = px[i * 4 + c]; I[i] = v; I2[i] = v * v; }
    boxBlurF(I, W, H, r, mI, tmp); boxBlurF(I2, W, H, r, mII, tmp);
    for (let i = 0; i < N; i++) { const va = mII[i] - mI[i] * mI[i]; const a = va / (va + eps); aA[i] = a; bB[i] = mI[i] - a * mI[i]; }
    boxBlurF(aA, W, H, r, mA, tmp); boxBlurF(bB, W, H, r, mB, tmp);
    for (let i = 0; i < N; i++) smooth[c][i] = mA[i] * I[i] + mB[i];
  }
  // 4) light sharpening for eyes, brows, hair and clothing (3x3 unsharp mask)
  const amt = (0.35 + 0.45 * k) * (A.pose && A.pose.srUsed ? 0.3 : 1);
  const ai = A.pose && A.pose.srUsed;
  const skinAmt = (0.55 + 0.35 * k) * (ai ? 0.3 : 1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, j = i * 4;
    const sw = skinW[i] * skinAmt;
    // lighting gain: ramps from the face centre towards the dark side
    let g = 1;
    if (lift > 0.005) { const t = ((x - geo.cx) / (geo.faceW * 0.5)) * dir; g = 1 + lift * clamp(t, 0, 1.2) * (alpha[i] / 255); }
    for (let c = 0; c < 3; c++) {
      let v = px[j + c];
      if (sw > 0) v = v * (1 - sw) + smooth[c][i] * sw;
      else if (x > 0 && y > 0 && x < W - 1 && y < H - 1 && alpha[i] > 128) {
        const nb = (px[j - 4 + c] + px[j + 4 + c] + px[j - W * 4 + c] + px[j + W * 4 + c]) / 4;
        v = v + amt * (v - nb);
      }
      out[j + c] = v * g;
    }
  }
  // 5) clarity: local contrast so eyes, brows and lips have the crisp studio depth of the accepted photos
  const cl = 0.25 + 0.35 * k;
  if (cl > 0) {
    const Y = new Float32Array(N), Yb = new Float32Array(N);
    for (let i = 0; i < N; i++) { const j = i * 4; Y[i] = 0.299 * out[j] + 0.587 * out[j + 1] + 0.114 * out[j + 2]; }
    boxBlurF(Y, W, H, Math.max(4, Math.round(geo.faceW * 0.05)), Yb, tmp);
    for (let i = 0; i < N; i++) {
      if (alpha[i] < 100) continue;
      const dlt = cl * (Y[i] - Yb[i]), j = i * 4;
      out[j] += dlt; out[j + 1] += dlt; out[j + 2] += dlt;
    }
  }
  return out;
}

// ---------- render (cheap, re-run when sliders move) ----------
export function render(A, opt) {
  const { W, H, px, alpha, geo, color } = A;
  const P = opt.preset;
  const outW = P.w, outH = P.h;

  // tone: white balance from original wall colour + exposure from skin
  let gain = [1, 1, 1];
  if (opt.autoColor && color.bgMed) {
    const [r, g, b] = color.bgMed; const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 60 && (mx - mn) / mx < 0.18) { const avg = (r + g + b) / 3; gain = [avg / r, avg / g, avg / b].map(v => clamp(1 + (v - 1) * 0.7, 0.88, 1.15)); }
  }
  if (opt.autoColor && gain.every(v => v === 1) && color.avg) {
    // coloured wall: fall back to a gentle grey-world balance (removes yellow / red casts)
    const [r, g, b] = color.avg, avg = (r + g + b) / 3;
    gain = [avg / r, avg / g, avg / b].map(v => clamp(1 + (v - 1) * 0.5, 0.92, 1.1));
  }
  const targetL = (opt.enhance === false ? 162 : 172) + (opt.brightness || 0) * 2.2; // accepted photos: skin around 170
  const sL = lum(color.skinL * gain[0], color.skinL * gain[1], color.skinL * gain[2]) || 128;
  const gamma = (opt.enhance !== false && (opt.enhanceStrength ?? 60) > 0) ? 1 : opt.autoColor ? clamp(Math.log(targetL / 255) / Math.log(clamp(sL, 20, 250) / 255), 0.72, 1.35) : clamp(1 - (opt.brightness || 0) * 0.012, 0.6, 1.4);
  const pop = opt.enhance === false ? 0 : 0.04 * ((opt.enhanceStrength ?? 60) / 60);
  const match = opt.enhance === false ? 0 : Math.min(1, (opt.enhanceStrength ?? 60) / 60);
  const lut = [0, 1, 2].map(c => { const t = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) { let u = Math.pow(clamp(v * gain[c], 0, 255) / 255, gamma); u = u + pop * Math.sin((u - 0.5) * Math.PI) * 0.5; t[v] = 255 * clamp(u, 0, 1); } return t; });

  // subject layer: rebuilt only when tone settings change; head size / position only redraw (instant)
  const enhK = opt.enhance === false ? 0 : (opt.enhanceStrength ?? 60);
  // studio warmth: accepted photos have rich, warm skin (chroma ~40); dull phone photos are greyer
  const skinChroma = Math.hypot(color.mcb - 128, color.mcr - 128);
  const satF = enhK ? 1 + (clamp(40 / Math.max(8, skinChroma), 1, 1.38) - 1) * Math.min(1, enhK / 60) : 1;
  if (A._enhK !== enhK) { A._enh = enhK ? enhance(A, enhK) : null; A._enhK = enhK; A._toneKey = null; }
  const src0 = A._enh || px;
  const toneKey = gain.join() + '|' + gamma.toFixed(4) + '|' + enhK + '|' + satF.toFixed(3) + '|' + match + '|' + (opt.brightness || 0);
  let subj = A._subj;
  if (!subj || A._toneKey !== toneKey) {
  subj = A._subj || mk(W, H); const sc = ctx2(subj); const id = sc.createImageData(W, H); const d = id.data;
  // match to the accepted photos: measure this photo's skin (after enhance + white balance) in Lab
  let gL = 1, dA = 0, dB = 0;
  const fcy = (geo.forehead + geo.chin) / 2 + geo.faceH * 0.15;
  const lab = [0, 0, 0], rgbO = [0, 0, 0];
  if (match > 0) {
    let sl = 0, sa = 0, sb = 0, n = 0;
    for (const p of [50, 280, 101, 330, 205, 425, 151, 9]) {
      const q = A.mesh[p], rr = Math.max(2, Math.round(geo.faceW * 0.025));
      for (let y = Math.round(q[1] - rr); y <= q[1] + rr; y += 2) for (let x = Math.round(q[0] - rr); x <= q[0] + rr; x += 2) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const j = (y * W + x) * 4; rgb2lab(lut[0][src0[j]], lut[1][src0[j + 1]], lut[2][src0[j + 2]], lab);
        sl += lab[0]; sa += lab[1]; sb += lab[2]; n++;
      }
    }
    if (n) {
      sl /= n; sa /= n; sb /= n;
      const tL = ACCEPTED_SKIN.L + (opt.brightness || 0) * 0.5;
      const want = sl + (tL - sl) * match;
      gL = clamp(Math.log(want / 100) / Math.log(clamp(sl, 5, 98) / 100), 0.45, 1.6); // power curve: blacks stay black, whites stay white
      dA = clamp((ACCEPTED_SKIN.a - sa) * match, -14, 14);
      dB = clamp((ACCEPTED_SKIN.b - sb) * match, -16, 16);
    }
  }
  for (let i = 0, j = 0; i < W * H; i++, j += 4) {
    let r = lut[0][src0[j]], g = lut[1][src0[j + 1]], b = lut[2][src0[j + 2]];
    if (match > 0 && alpha[i] > 8) {
      rgb2lab(r, g, b, lab);
      // colour shift strongest on skin, light elsewhere so clothes keep their colour
      // smooth face-and-neck area gets the full match; clothes keep their colour; dark hair is not tinted
      const xx = i % W, yy = (i / W) | 0;
      const ex = (xx - geo.cx) / (geo.faceW * 0.78), ey = (yy - fcy) / (geo.faceH * 1.0);
      const fm = clamp((1.35 - (ex * ex + ey * ey)) / 0.6, 0, 1);
      const L0 = clamp(lab[0], 0, 100);
      const wL = 0.2 + 0.8 * fm, wAB = (0.04 + 0.96 * fm) * clamp((L0 - 18) / 22, 0, 1);
      const Ln = L0 + (100 * Math.pow(L0 / 100, gL) - L0) * wL;
      lab2rgb(Ln, lab[1] + dA * wAB, lab[2] + dB * wAB, rgbO); r = rgbO[0]; g = rgbO[1]; b = rgbO[2];
    } else if (satF !== 1) { const y = 0.299 * r + 0.587 * g + 0.114 * b; r = y + (r - y) * satF; g = y + (g - y) * satF; b = y + (b - y) * satF; }
    // un-mix the old background from soft hair edges so no grey halo remains
    const a = alpha[i] / 255;
    if (a > 0.15 && a < 0.95 && color.bgMed) {
      const bgc = color.bgMed;
      r = clamp((r - (1 - a) * lut[0][bgc[0]] * 0.4) / (1 - (1 - a) * 0.4), 0, 255);
      g = clamp((g - (1 - a) * lut[1][bgc[1]] * 0.4) / (1 - (1 - a) * 0.4), 0, 255);
      b = clamp((b - (1 - a) * lut[2][bgc[2]] * 0.4) / (1 - (1 - a) * 0.4), 0, 255);
    }
    d[j] = r; d[j + 1] = g; d[j + 2] = b; d[j + 3] = alpha[i];
  }
  sc.putImageData(id, 0, 0);
  A._subj = subj; A._toneKey = toneKey;
  }

  // geometry: head height & position
  const headPx = geo.chin - geo.crown;
  // if the original stops close below the chin, enlarge the head (up to the ICAO 74%) instead of inventing body
  const bodyPx = H - geo.chin;
  const needHead = (1 - P.top) / (1 + bodyPx / headPx);
  let auto = clamp(Math.max(P.head, Math.min(needHead, P.head + 0.05)), P.hmin, P.hmax); // tight crops are filled in rather than zoomed
  // hair cut at the top: the photo's top edge becomes the frame's top edge, so size the head to let the real photo fill the height
  if (geo.crownCut) auto = clamp(Math.max(auto, (geo.chin - geo.crown) / H), P.hmin, P.hmax);
  const headRatio = opt.headPct != null ? clamp(opt.headPct, 0.4, 0.86) : auto;
  const s = (headRatio * outH) / headPx;
  // keep the gap above the head the same share of what is left, so a bigger head does not push the chin off
  const topFrac = clamp(P.top * (1 - headRatio) / (1 - P.head) + (opt.shiftY || 0), 0.015, 1 - headRatio - 0.02);
  const crownOut = topFrac * outH;
  const tx = outW / 2 - geo.cx * s;
  let ty = crownOut - geo.crown * s;
  if (geo.crownCut && ty > 0) ty = 0; // hair cut at the top of the original: let it run off the top edge, no flat white line

  // parts of the frame the original photo does not cover (tight crops): rebuild clothing by mirroring the
  // client's own clothing outward, and complete cut-off hair with a dome of their own hair. The face is never touched.
  const padL = Math.min(W * 0.6, Math.max(0, Math.ceil(tx / s) + 2));
  const padR = Math.min(W * 0.6, Math.max(0, Math.ceil((outW - (tx + W * s)) / s) + 2));
  const padB = Math.min(H * 0.6, Math.max(0, Math.ceil((outH - (ty + H * s)) / s) + 2));
  const hairGap = 0; // cut-off hair is not invented; the photo's top edge is aligned with the frame instead
  const padT = Math.min(H * 0.3, hairGap);
  let src = subj, ox = 0, oy = 0, extended = false, hairFilled = false;
  if (padL > 2 || padR > 2 || padB > 2 || padT > 2) {
    const E = mk(W + padL + padR, H + padT + padB); const ec = E.getContext('2d');
    ec.imageSmoothingQuality = 'high';
    ec.drawImage(subj, padL, padT);
    const yShoulder = Math.max(0, Math.round(geo.chin - geo.faceH * 0.05)); // sides: only from the shoulders down
    const blurPx = Math.max(2, Math.round(geo.faceW / 40));
    const mirrorX = (w, fromLeft) => {
      if (w < 2) return;
      const ex = fromLeft ? 1 : W - 2;
      let yEdge = -1; // where the clothing reaches this edge of the original
      for (let y = yShoulder; y < H; y++) if (alpha[y * W + ex] > 128) { yEdge = y; break; }
      if (yEdge < 0) return;
      const hh = H - yShoulder;
      const t = mk(w, hh); const tc = t.getContext('2d');
      tc.translate(w, 0); tc.scale(-1, 1);
      tc.drawImage(subj, fromLeft ? 0 : W - w, yShoulder, w, hh, 0, 0, w, hh);
      tc.setTransform(1, 0, 0, 1, 0, 0);
      // shoulder line keeps sloping down and outward
      const slope = 0.5, y0 = yEdge - yShoulder, inner = fromLeft ? w : 0, outer = fromLeft ? 0 : w;
      tc.globalCompositeOperation = 'destination-in'; tc.fillStyle = '#000';
      tc.beginPath(); tc.moveTo(inner, y0); tc.lineTo(outer, y0 + w * slope); tc.lineTo(outer, hh + 10); tc.lineTo(inner, hh + 10); tc.closePath(); tc.fill();
      ec.drawImage(t, fromLeft ? 0 : padL + W, padT + yShoulder);
    };
    mirrorX(Math.round(padL), true); mirrorX(Math.round(padR), false);
    if (padB > 2) {
      const w = E.width, h = Math.round(padB), y0 = padT + H - h;
      const t = mk(w, h); const tc = t.getContext('2d');
      tc.translate(0, h); tc.scale(1, -1); tc.drawImage(E, 0, y0, w, h, 0, 0, w, h);
      ec.drawImage(t, 0, padT + H);
    }
    if (padT > 2) {
      // hair span along the top edge
      let x0 = W, x1 = 0;
      for (let x = Math.max(0, Math.round(geo.cx - geo.faceW)); x < Math.min(W, geo.cx + geo.faceW); x++) if (alpha[2 * W + x] > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
      if (x1 > x0) {
        // dome in the colour of the hair at the cut edge, softly edged, overlapping the real hair so there is no seam
        const h = Math.round(padT), ov = Math.max(4, Math.round(geo.faceH * 0.03)), H2 = h + ov;
        let cr = 0, cg = 0, cb = 0, cn = 0;
        for (let y = 0; y < Math.min(H, 8); y++) for (let x = x0; x <= x1; x++) { const i = y * W + x; if (alpha[i] > 200) { const j = i * 4; cr += px[j]; cg += px[j + 1]; cb += px[j + 2]; cn++; } }
        const hc = cn ? [cr / cn, cg / cn, cb / cn] : color.hair;
        const lt = (lut[0] && cn) ? [lut[0][Math.round(hc[0])], lut[1][Math.round(hc[1])], lut[2][Math.round(hc[2])]] : hc;
        const m = mk(W, H2 + 24); const mc = m.getContext('2d');
        mc.filter = `blur(${Math.max(1, Math.round(geo.faceW / 120))}px)`;
        mc.fillStyle = `rgb(${lt.map(v => Math.round(v)).join(',')})`;
        mc.beginPath(); mc.ellipse((x0 + x1) / 2, H2 + 24, (x1 - x0) / 2, H2 + 24, 0, Math.PI, 2 * Math.PI); mc.fill();
        mc.filter = 'none'; mc.globalCompositeOperation = 'source-atop'; mc.globalAlpha = 0.35;
        mc.drawImage(subj, 0, 0, W, Math.min(H, 12), 0, 0, W, H2 + 24); // a little of the real hair texture
        ec.drawImage(m, 0, 0, W, H2, padL, 0, W, H2);
        hairFilled = true;
      }
    }
    src = E; ox = padL; oy = padT;
    extended = (padL + padR) * s / outW > 0.03 || padB * s / outH > 0.02;
  }

  const out = opt.target && opt.target.width === outW && opt.target.height === outH ? opt.target : mk(outW, outH);
  const oc = out.getContext('2d');
  oc.fillStyle = '#fff'; oc.fillRect(0, 0, outW, outH);
  oc.imageSmoothingQuality = 'high';
  oc.drawImage(src, tx - ox * s, ty - oy * s, src.width * s, src.height * s);
  const headTopOut = ty + geo.crown * s;
  return { canvas: out, meta: { headRatio, autoHead: auto, scale: s, extended, hairFilled, headTopOut, chinOut: ty + geo.chin * s, upscaled: s > 1.6, gamma, gain } };
}

// ---------- checks ----------
export function checks(A, R, opt) {
  const p = A.pose, g = A.geo, c = A.color, list = [];
  const add = (level, title, detail) => list.push({ level, title, detail });
  const P = opt.preset, hr = R.meta.headRatio;
  const mm = P.mmH ? ` (${(hr * P.mmH).toFixed(1)} mm of ${P.mmH} mm)` : '';
  const rng = `${Math.round(P.hmin * 100)}–${Math.round(P.hmax * 100)}%`;
  if (hr >= P.hmin - 0.001 && hr <= P.hmax + 0.001) add('pass', `Head height ${Math.round(hr * 100)}% of photo${mm}`, `Top of hair to chin; this format allows ${rng}.`);
  else add('warn', `Head height ${Math.round(hr * 100)}% of photo${mm}`, `Outside ${rng} for this format. Move the Head height slider back into range.`);
  if (opt.enhance !== false) add('pass', 'Matched to your accepted photos', 'Skin brightness and tone set to the accepted photos’ values; lighting evened, skin and grain softened, eyes and hair sharpened. The face is not redrawn.');
  add('pass', 'Head centred, proportions kept', 'Scaled evenly, never stretched or squeezed.');
  if (c.skinL < 70) add('warn', 'Original photo was dark', 'Brightened automatically. Check the face looks natural; retake in better light if it looks grainy.');
  else if (c.skinL > 232) add('warn', 'Original photo was washed out', 'Toned down automatically, but lost detail cannot be recovered. Retake without flash if the face looks pale.');
  else add('pass', 'Brightness and contrast natural', '');
  const gn = R.meta.gain || [1, 1, 1];
  if (Math.max(...gn.map(v => Math.abs(v - 1))) > 0.03) add('pass', 'Colour cast corrected', 'Yellow / red tint from the lighting was neutralised.');
  if (A.faceCount > 1) add('warn', 'More than one face found', 'Only the largest face was used. The photo must show the applicant alone.');
  const yawBad = Math.max(Math.abs(p.yaw), Math.abs(Math.log(p.turn)) * 40);
  if (yawBad > 14) add('fail', 'Head turned to one side', 'Retake facing the camera straight. This cannot be fixed without changing the face.');
  else if (yawBad > 8) add('warn', 'Head slightly turned', 'Check both ears / face edges look equally visible.');
  else add('pass', 'Facing the camera', '');
  if (Math.abs(p.pitch) > 15) add('warn', 'Chin tilted up or down', 'Retake with the head level.');
  add('pass', Math.abs(p.roll) > 0.5 ? `Head tilt straightened (${p.roll.toFixed(1)}°)` : 'Head level', '');
  if (p.eyeOpen < 0.17) add('fail', 'Eyes look closed or half-closed', 'Retake with eyes fully open.');
  else add('pass', 'Eyes open', '');
  if (p.mouthGap > 0.035) add('fail', 'Mouth open', 'Retake with mouth closed.');
  else if ((p.emo.happy || 0) > 0.55) add('warn', 'Smile detected', 'Dubai/ICAO wants a neutral expression. Retake if the smile shows teeth or is wide.');
  else add('pass', 'Neutral expression', '');
  if (p.sharp < 40 && !p.srUsed) add('warn', 'Photo looks soft / blurry', 'Use the original camera file, not a WhatsApp-forwarded copy.');
  if (p.srUsed) add('pass', 'AI sharpening applied', 'The photo was small or soft, so it was upscaled with the built-in AI model for a crisp result.');
  if (!p.srUsed && p.srcFaceH < 220) add('warn', 'Low resolution photo', `The face is only ${Math.round(p.srcFaceH)} px tall in the original. Output will be upscaled and may look soft.`);
  const ratio = Math.max(c.cheekL, c.cheekR) / Math.max(1, Math.min(c.cheekL, c.cheekR));
  if (ratio > 1.35) add('warn', 'Uneven light on the face', 'One side of the face is darker. Shadows on the face are a common rejection reason; retake facing a window or light.');
  if (g.crownCut) add('warn', 'Top of hair was cut off in the original', 'The hair runs off the top edge of the photo. Usually accepted, but if the portal rejects it, retake with space above the head.');
  if (!g.crownFromMatte) add('warn', 'Top of head estimated', 'Hair line could not be traced; check the head size visually.');
  if (R.meta.extended) add('warn', 'Shoulders were cropped in the original', 'The clothing was extended from the client’s own clothes to fill the frame. Check it looks natural.');
  if (c.clothL != null && c.clothL > 215) add('warn', 'White or very light clothing', 'Light clothes blend into the white background, a common rejection reason. Ask the client to wear a darker or coloured top.');
  if (c.bgMed) {
    const [r, gg, b] = c.bgMed; const sat = (Math.max(r, gg, b) - Math.min(r, gg, b)) / Math.max(1, Math.max(r, gg, b));
    add('pass', 'Background replaced with plain white', sat > 0.18 ? 'Original wall was coloured; check hair edges for a colour fringe.' : '');
  }
  return list;
}

// ---------- encoding to a size window ----------
export async function encode(canvas, minKB, maxKB) {
  const blobAt = q => new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
  let lo = 0.5, hi = 1.0, best = null;
  const top = await blobAt(1.0);
  if (top.size / 1024 <= maxKB) {
    if (top.size / 1024 >= minKB) {
      // find the lowest quality still above min? No: highest quality that fits max is top itself.
      return { blob: top, q: 1.0, kb: top.size / 1024, note: '' };
    }
    return { blob: top, q: 1.0, kb: top.size / 1024, note: `Max quality gives ${Math.round(top.size / 1024)} KB, below the ${minKB} KB minimum set. Most portals accept smaller files; lower the minimum if yours does.` };
  }
  for (let k = 0; k < 9; k++) {
    const q = (lo + hi) / 2; const b = await blobAt(q);
    if (b.size / 1024 <= maxKB) { best = { blob: b, q }; lo = q; } else hi = q;
  }
  if (!best) { const b = await blobAt(0.5); best = { blob: b, q: 0.5 }; }
  return { ...best, kb: best.blob.size / 1024, note: '' };
}
export const __mem = () => human ? human.tf.memory() : null;
