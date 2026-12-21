// Visa photo engine: runs fully in the browser. No photo leaves the device.
// Face landmarks + matting come from Human (github.com/vladmandic/human), MIT licence.
import { Human } from './human.esm.js';
import { upscale4x } from './sr.js?v=2026-12-21.5';


const MODEL_FILES = ['blazeface', 'facemesh', 'iris', 'emotion', 'rvm'];

// head = top of hair to chin as a share of photo height; hmin/hmax = allowed range for that format
export const PRESETS = {
  accepted: { label: 'Leverage Visas • 1165 × 1350 px', w:1165,h:1350,minKB:500,maxKB:1000,head:0.64,hmin:0.61,hmax:0.75,top:0.055,mmH:0 },
  reference: { label:'Accepted archive • 1159 × 1358 px',w:1159,h:1358,minKB:500,maxKB:1000,head:0.65,hmin:0.61,hmax:0.75,top:0.055,mmH:0 },
  narrow: { label:'Accepted archive • 968 × 1300 px',w:968,h:1300,minKB:500,maxKB:1000,head:0.66,hmin:0.60,hmax:0.75,top:0.06,mmH:0 },
  passport: { label:'35 × 45 aspect ratio • 1050 × 1350 px',w:1050,h:1350,minKB:500,maxKB:1000,head:0.67,hmin:0.60,hmax:0.76,top:0.065,mmH:45 },
  dubai: { label:'Custom alternate • 1016 × 1300 px',w:1016,h:1300,minKB:500,maxKB:1000,head:0.66,hmin:0.60,hmax:0.75,top:0.065,mmH:0 },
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
  const files = [...MODEL_FILES, 'wasm'];
  let done = 0;
  const have = m => window.__W && window.__W[m === 'wasm' ? 'tfjs-backend-wasm-simd.wasm' : m + '.bin'];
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
  const k0 = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  let c0 = mk(bmp.width * k0, bmp.height * k0);
  ctx2(c0).drawImage(bmp, 0, 0, c0.width, c0.height);
  if (!(source instanceof ImageBitmap)) bmp.close(); // retain the real photo edges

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
  // Preserve source pixels: no generative super-resolution or face reconstruction.
  const srUsed = false, k0eff = k0, preSR = null;
  const eyeL = mid(f.mesh[33], f.mesh[133]), eyeR = mid(f.mesh[362], f.mesh[263]);
  const roll = Math.atan2(eyeR[1] - eyeL[1], eyeR[0] - eyeL[0]);

  // straighten: rotate whole photo so the eyes are level (no face editing)
  let c1 = c0;
  if (Math.abs(roll) > 0.014) {
    const piv = mid(eyeL, eyeR);
    c1 = mk(c0.width, c0.height); const x = ctx2(c1);
    x.imageSmoothingQuality = 'high';
    // Rotate once; leave uncovered wedges transparent, never duplicate pixels.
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
    if (Math.abs(roll) > 0.014) {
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

  // Never fill missing source pixels. Retain the original source alpha after rotation.
  for (let i=0;i<alpha.length;i++) alpha[i]=Math.min(alpha[i],px[i*4+3]);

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
  const edgeY = Math.max(2, Math.round(H*0.006));
  let edgeHit = 0, edgeN=0;
  for(let x=Math.max(0,Math.round(cx-faceW*.45));x<Math.min(W,Math.round(cx+faceW*.45));x+=2){
    edgeN++; if(alpha[edgeY*W+x]>160)edgeHit++;
  }
  const crownCut = crown <= edgeY || edgeHit/Math.max(1,edgeN)>.24; // head touches top edge of photo
  // hair cut by the top edge: estimate where the top of the hair really is (typically 0.4 face-heights above the forehead)
  if (crownCut) crown = Math.max(0,crown);

  // skin model from cheeks + forehead
  const skin = [];
  for (const i of [50, 280, 101, 330, 205, 425, 151, 9]) skin.push(...samplePatch(px, W, H, m[i], Math.max(2, faceW * 0.025)));
  const cbcr = skin.map(([r, g, b]) => toCbCr(r, g, b));
  const mcb = median(cbcr.map(v => v[0])), mcr = median(cbcr.map(v => v[1]));
  const scb = Math.max(3, Math.sqrt(cbcr.reduce((s, v) => s + (v[0] - mcb) ** 2, 0) / cbcr.length));
  const scr = Math.max(3, Math.sqrt(cbcr.reduce((s, v) => s + (v[1] - mcr) ** 2, 0) / cbcr.length));
  const skinValues=skin.map(([r,g,b])=>lum(r,g,b)).sort((a,b)=>a-b);
  const skinL=median(skinValues),skinHi=skinValues[Math.floor(skinValues.length*.9)]||skinL;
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
    color: { avg, clothL, mcb, mcr, scb, scr, skinL, skinHi, cheekL, cheekR, hair, bgMed },
    pose: { roll: roll * 180 / Math.PI, yaw, pitch, turn, eyeOpen, mouthGap, emo, sharp, srcFaceH: faceH / k0eff, srUsed },
  };
}



// ---------- non-generative portrait finishing ----------
const sideStarts = (A,side) => {
  const {W,H,alpha,geo}=A, x=side===0?2:W-3;
  let n=0;
  for(let y=Math.max(0,Math.round(geo.chin-geo.faceH*.15));y<H;y+=3) if(alpha[y*W+x]>160)n++;
  return n>=5;
};
// A normal source can fill the frame at a reference-like scale; a tight source
// cannot magically acquire new shoulders. Keep the reference scale by default
// instead of forcing maximum zoom. The user can choose "Fill source edges".
export function framePhoto(A,opt){
 const {W,H,geo:g}=A,P=opt.preset,outW=P.w,outH=P.h;
 const headPx=Math.max(1,g.chin-g.crown),leftCut=sideStarts(A,0),rightCut=sideStarts(A,1);
 const sourceHead=headPx/H,sourceTop=g.crown/H,sourceCenter=g.cx/W;
 const preserve=!g.crownCut&&Math.abs(W/H/(outW/outH)-1)<.012&&sourceHead>=P.hmin&&sourceHead<=P.hmax&&sourceTop>=.035&&sourceTop<=.11&&Math.abs(sourceCenter-.5)<=.035;
 const manualHead=opt.headPct!=null,manualTop=opt.headroom!=null||!!opt.shiftY,manualSide=!!opt.shiftX;
 const topBase=clamp(opt.headroom??(P.top+(opt.shiftY||0)),.015,.18);
 const maxTop=manualTop?topBase:.09;
 // Find the least zoom that covers any cut clothing edges, allowing up to 3%
 // horizontal recentering and at most 9% headroom when the user hasn't set it.
 const minBody=(1-maxTop)*headPx/Math.max(1,H-g.crown);
 const cxBias=manualSide?(opt.shiftX||0):0;
 const xlo=manualSide?.5+cxBias:.47,xhi=manualSide?.5+cxBias:.53;
 const minL=leftCut?outW*xlo*headPx/(outH*Math.max(1,g.cx)):0;
 const minR=rightCut?outW*(1-xhi)*headPx/(outH*Math.max(1,W-g.cx)):0;
 const minBoth=leftCut&&rightCut?outW*headPx/(outH*W):0;
 const fillNeed=Math.max(minBody,minL,minR,minBoth);
 const referenceLimit=Math.min(P.hmax,P.head+.045);
 const fillMode=opt.frameMode==='fill'||(opt.frameMode==='smart'&&!preserve&&fillNeed>referenceLimit);
 let auto=P.head;
 if(preserve&&!fillMode)auto=sourceHead;
 else if(fillMode)auto=clamp(Math.max(P.head,fillNeed),P.hmin,.82);
 else if(!g.crownCut&&fillNeed<=referenceLimit)auto=Math.max(P.head,fillNeed);
 const headRatio=manualHead?clamp(opt.headPct,.42,.85):auto;
 const scale=headRatio*outH/headPx;
 let topFrac=clamp(!manualTop&&preserve&&!manualHead&&!fillMode?sourceTop:topBase,.015,.95-headRatio);
 // Only shift when it yields a useful crop without crossing the reference limits.
 const bottomTop=1-(H-g.crown)*scale/outH;
 if(!manualTop&&bottomTop<=maxTop&&bottomTop>topFrac)topFrac=bottomTop;
 let tx=outW*(.5+(opt.shiftX||0))-g.cx*scale;
 if(!manualSide){
   const lo=Math.max(outW*.47-g.cx*scale,rightCut?outW-W*scale:-Infinity);
   const hi=Math.min(outW*.53-g.cx*scale,leftCut?0:Infinity);
   if(lo<=hi+1e-6)tx=lo>hi?(lo+hi)/2:clamp(tx,lo,hi);
 }
 if(preserve&&!manualSide&&!manualHead&&!fillMode)tx=(outW-W*scale)/2;
 const ty=topFrac*outH-g.crown*scale;
 const leftGap=leftCut&&tx>outW*.012,rightGap=rightCut&&tx+W*scale<outW*.988;
 const bottomGap=ty+H*scale<outH*.988;
 return {headRatio,autoHead:auto,scale,tx,ty,leftGap,rightGap,bottomGap,fillNeed,sourceLimited:g.crownCut||fillNeed>P.hmax+.005,sourceHead,sourceTop,autoTight:opt.frameMode==='smart'&&fillMode,preserved:preserve&&!manualHead&&!manualTop&&!manualSide&&!fillMode};
}

export function render(A,opt){
 const {W,H,px,alpha,geo,color}=A, P=opt.preset, outW=P.w,outH=P.h;
 const gain=[1,1,1];
 if(opt.autoColor && color.bgMed){
   const [r,g,b]=color.bgMed, mx=Math.max(r,g,b),mn=Math.min(r,g,b);
   if(mx>75 && (mx-mn)/mx<.22){const avg=(r+g+b)/3;[r,g,b].forEach((v,i)=>gain[i]=clamp(1+(avg/Math.max(v,1)-1)*.65,.90,1.12));}
 }
 // Neutral light-wall evidence permits a stronger studio-style exposure
 // correction, without treating a person's natural skin colour as a target.
 let autoGamma=1,exposure=1,studio=0;
 if(opt.autoColor){
   if(color.bgMed){
     const wall=lum(...color.bgMed),span=Math.max(...color.bgMed)-Math.min(...color.bgMed);
     if(wall>=145&&span<35){
       studio=clamp((240-wall)/72,0,.85);
       if((color.skinHi||color.skinL)>200)studio*=.4;
       autoGamma=1-.34*studio;
       exposure=1+.20*studio;
     }
   }
   if(!studio&&color.skinL>220)autoGamma=1.08;
 }
 const gamma=clamp(autoGamma-(opt.brightness||0)*.013,.53,1.55);
 const contrast=1+(opt.contrast||0)/100;
 const warmth=(opt.warmth||0)/100;
 const strength=opt.enhance===false?0:(opt.enhanceStrength??35)/100;
 const lut=[0,1,2].map(c=>Uint8ClampedArray.from({length:256},(_,v)=>{
   const temp=c===0?1+warmth*.28:c===2?1-warmth*.28:1;
   const k=255*Math.pow(clamp(v*gain[c]*temp*exposure,0,255)/255,gamma);
   return clamp((k-128)*contrast+128,0,255);
 }));
 const key=[gain,gamma,exposure,contrast,warmth,strength,opt.whiteBg!==false,A.maskRevision||0].join('|');
 let subj=A._subj;
 if(!subj||A._toneKey!==key){
   subj=A._subj||mk(W,H);
   const sc=ctx2(subj), id=sc.createImageData(W,H),d=id.data;
   const dark=Math.min(color.cheekL,color.cheekR),light=Math.max(color.cheekL,color.cheekR);
   const dir=color.cheekL<color.cheekR?-1:1;
   const lift=opt.autoColor?clamp(light/Math.max(1,dark)-1,0,.38)*strength:0;
   for(let y=0;y<H;y++)for(let x=0;x<W;x++){
     const i=y*W+x,j=i*4,a=alpha[i]/255;
     const faceMask=clamp(1-Math.abs(y-(geo.forehead+geo.chin)/2)/Math.max(1,geo.faceH),0,1);
     const g=1+lift*faceMask*clamp((x-geo.cx)/(geo.faceW*.5)*dir,0,1);
     for(let c=0;c<3;c++){
       let z=px[j+c];
       // Conservative sharpening uses captured pixels only, with a capped edge response.
       if(strength&&a>.93&&x>0&&x<W-1&&y>0&&y<H-1){
         const nb=(px[j-4+c]+px[j+4+c]+px[j-W*4+c]+px[j+W*4+c])/4;
         z=clamp(z+clamp((z-nb)*strength*1.1,-16,16),0,255);
       }
       d[j+c]=clamp(lut[c][Math.round(z)]*g,0,255);
     }
     d[j+3]=opt.whiteBg===false?px[j+3]:alpha[i];
   }
   sc.putImageData(id,0,0); A._subj=subj;A._toneKey=key;
 }
 const F=framePhoto(A,opt),{headRatio,autoHead,scale,tx,ty,leftGap,rightGap,bottomGap}=F;
 // Only compositing of real source pixels: no cloning or invented clothing.
 const out=opt.target&&opt.target.width===outW&&opt.target.height===outH?opt.target:mk(outW,outH);
 const oc=out.getContext('2d');oc.fillStyle='#fff';oc.fillRect(0,0,outW,outH);oc.imageSmoothingQuality='high';
 oc.drawImage(subj,tx,ty,W*scale,H*scale);
 const headTopOut=ty+geo.crown*scale,chinOut=ty+geo.chin*scale;
 // Inspect actual foreground in shoulder and bottom regions, not a fabricated completion.
 const probe=mk(120,140),pc=ctx2(probe);pc.drawImage(out,0,0,120,140);
 const pd=pc.getImageData(0,0,120,140).data;
 const fill=(x0,x1,y0,y1)=>{let n=0,k=0;for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){let j=(y*120+x)*4;n++;if(Math.min(pd[j],pd[j+1],pd[j+2])<242)k++;}return k/Math.max(1,n);};
 const shoulderL=fill(8,43,112,138),shoulderR=fill(77,112,112,138);
 return {canvas:out,meta:{...F,extended:false,hairFilled:false,headTopOut,chinOut,eyeOut:ty+geo.eyeY*scale,centerOut:tx+geo.cx*scale,shoulderL,shoulderR,upscaled:scale>1.6,gamma,gain,exposure,studio}};
}

// ---------- checks ----------
export function checks(A,R,opt){
 const p=A.pose,g=A.geo,c=A.color,m=R.meta,P=opt.preset,list=[];
 const add=(level,title,detail='')=>list.push({level,title,detail});
 const head=Math.round(m.headRatio*100), min=Math.round(P.hmin*100),max=Math.round(P.hmax*100);
 add(m.headRatio>=P.hmin-.001&&m.headRatio<=P.hmax+.001?'pass':'warn',`Head height ${head}%`,`Team reference band: ${min}–${max}% (not an immigration verdict).`);
 const top=m.headTopOut/P.h;
 add(top>=.035&&top<=.13?'pass':'warn',`Headroom ${Math.round(top*100)}%`, 'Keep space above all hair or head covering.');
 add(Math.abs(m.centerOut/P.w-.5)<=.035?'pass':'warn','Horizontal alignment','Keep the face close to the centre.');
 if(g.crownCut)add('fail','Hair is cut off in the original','White headroom has been added for preview, but missing hair cannot be recovered. Use a wider original or retake.');
 else if(m.headTopOut<0)add('fail','Hair cut by the selected crop','Reduce head size or move the head down.');
 if(!g.crownFromMatte)add('warn','Crown position estimated','Review the hair boundary and guides manually.');
 if(m.autoTight)add('warn','Tighter crop used automatically','The original is too tight for the accepted-sample framing. A closer crop avoids white strips beside or below cut clothing.');
 if(m.sourceLimited&&!m.leftGap&&!m.rightGap&&!m.bottomGap&&!g.crownCut)add('fail','Source too tightly framed for the reference','Use the uncropped camera image to show more of the shoulders and upper chest.');
 if(m.leftGap||m.rightGap||m.bottomGap)add('fail',m.sourceLimited?'Original photo is too tightly cropped':'Crop has uncovered clothing edges',m.sourceLimited?'The source does not contain enough shoulder / chest pixels for the reference proportions. A wider original is needed; Smart fit can show the closest genuine framing.':'Try Fill source edges or adjust head size and headroom. No clothing has been invented.');
 else if(m.shoulderL<.25||m.shoulderR<.25)add('warn','Review shoulder visibility','Check that both shoulders and enough upper chest remain visible.');
 else add('pass','Shoulders and chest in frame','No synthetic extensions.');
 if(A.faceCount>1)add('fail','Multiple faces detected','Use an image of only the applicant.');
 const yaw=Math.max(Math.abs(p.yaw||0),Math.abs(Math.log(Math.max(.01,p.turn)))*40);
 if(yaw>17)add('fail','Head appears turned','Retake straight-on; the face is not reshaped.');
 else if(yaw>9)add('warn','Review head direction','Check the face and eyes look directly towards the camera.');
 else add('pass','Frontal alignment appears good');
 if(Math.abs(p.pitch||0)>15)add('warn','Review chin angle','Retake if the head is tipped up or down.');
 if(p.eyeOpen<.13)add('warn','Check eye visibility','Eyes may appear partly closed; review manually, including natural eye differences.');
 else add('pass','Eyes appear open','Confirm gaze and absence of glare manually.');
 if(p.mouthGap>.045)add('fail','Mouth may be open','Retake with mouth closed, unless an applicable exception applies.');
 else if(p.mouthGap>.022||(p.emo.happy||0)>.82)add('warn','Review expression','Check for a neutral expression and closed mouth. A classifier cannot reliably judge every expression.');
 else add('pass','Mouth appears closed');
 if(p.srcFaceH<250||p.sharp<40)add('warn','Source detail may be insufficient','Resizing cannot recover uncaptured details. Use the original camera file or retake.');
 else add('pass','Source facial detail looks adequate');
 const ratio=Math.max(c.cheekL,c.cheekR)/Math.max(1,Math.min(c.cheekL,c.cheekR));
 if(ratio>1.5||c.skinL<65||c.skinL>233)add('warn','Review lighting','Deep shadows or clipped highlights may need a retake.');
 else if(m.studio>.12)add('pass','Studio light correction applied','Review natural skin tones and facial detail.');
 else add('pass','No major exposure imbalance detected');
 if(c.clothL!=null&&c.clothL>215)add('warn','Light clothing','Review the shoulder outline against white.');
 add(opt.whiteBg===false?'warn':'pass',opt.whiteBg===false?'Original background retained':'White background applied','Inspect hair, ears, jewellery and shoulder edges at full size.');
 return list;
}

// Browser JPEG re-encoding removes source metadata. Replace APP/COM headers with
// one minimal JFIF header with 300 dpi; compressed image data is left untouched.
export async function cleanJpeg(blob){
 const b=new Uint8Array(await blob.arrayBuffer());
 if(b[0]!==255||b[1]!==216)throw Error('Not a JPEG');
 const parts=[b.slice(0,2),new Uint8Array([255,224,0,16,74,70,73,70,0,1,1,1,1,44,1,44,0,0])];
 let i=2;
 while(i<b.length){
   const start=i;if(b[i++]!==255)throw Error('Invalid JPEG segment');
   while(b[i]===255)i++;const marker=b[i++];
   if(marker===218||marker===217){parts.push(b.slice(start));break;}
   if(marker===1||(marker>=208&&marker<=215)){parts.push(b.slice(start,i));continue;}
   const length=b[i]*256+b[i+1],end=i+length;
   if(length<2||end>b.length)throw Error('Invalid JPEG length');
   if(!((marker>=224&&marker<=239)||marker===254))parts.push(b.slice(start,end));
   i=end;
 }
 return new Blob(parts,{type:'image/jpeg'});
}
export async function encode(canvas,minKB,maxKB){
 if(!Number.isFinite(minKB)||!Number.isFinite(maxKB)||minKB<0||maxKB<minKB||maxKB<1)throw Error('Choose a valid KB range.');
 // Decimal KB matches the strict 1,000,000-byte upper limit.
 const blobAt=async q=>cleanJpeg(await new Promise((res,rej)=>canvas.toBlob(b=>b?res(b):rej(Error('JPEG encoding failed')),'image/jpeg',q)));
 const max=maxKB*1000,min=minKB*1000;let blob=await blobAt(1),q=1;
 if(blob.size>max){let lo=0,hi=1,best=null;for(let i=0;i<12;i++){let test=(lo+hi)/2,b=await blobAt(test);if(b.size<=max){best={b,q:test};lo=test;}else hi=test;}if(best){blob=best.b;q=best.q;}else {blob=await blobAt(0);q=0;}}
 const kb=blob.size/1000,valid=blob.size>=min&&blob.size<=max;
 const note=valid?'':blob.size<min?`Highest JPEG quality is only ${Math.round(kb)} KB; no artificial filler added. Retake with a more detailed original or revise the minimum if permitted.`:`Unable to meet the ${maxKB} KB maximum at these dimensions.`;
 return {blob,q,kb,note,valid};
}
export const __mem=()=>human?human.tf.memory():null;

// Optional, explicitly labelled, local AI detail preview. Never reconstruct missing
// hair, shoulders or change the geometry. Re-encode through the same JPEG pipeline.
let srLoading;
export async function enhanceDraft(canvas,onProgress=()=>{},isCancelled=()=>false){
 if(!human)throw Error('Wait for the local models to be ready.');
 if(backendInUse==='cpu')throw Error('AI preview needs the browser graphics or fast CPU engine. Normal editing is still available.');
 if(!window.__W?.['sr.bin']||!window.__SR_MANIFEST){
   if(!srLoading)srLoading=loadScript('models/sr.bin.js').catch(e=>{srLoading=null;throw e;});
   await srLoading;
 }
 const inputScale=Math.min(1,512/Math.max(canvas.width,canvas.height));
 const small=mk(canvas.width*inputScale,canvas.height*inputScale);
 const sx=ctx2(small);sx.imageSmoothingQuality='high';sx.drawImage(canvas,0,0,small.width,small.height);
 const up=await upscale4x(human.tf,small,onProgress,isCancelled);
 if(isCancelled())throw Error('Cancelled');
 const original=mk(canvas.width,canvas.height),ox=ctx2(original);
 ox.drawImage(canvas,0,0);
 const model=mk(canvas.width,canvas.height),mx=ctx2(model);
 mx.imageSmoothingQuality='high';mx.drawImage(up,0,0,model.width,model.height);
 const a=ox.getImageData(0,0,original.width,original.height);
 const b=mx.getImageData(0,0,model.width,model.height).data;
 // Blend only up to 9 channel levels of AI detail. White backdrop stays white.
 // All original geometry, colors and details remain the basis of the result.
 for(let j=0;j<a.data.length;j+=4){
   if(Math.min(a.data[j],a.data[j+1],a.data[j+2])>=247)continue;
   for(let c=0;c<3;c++)a.data[j+c]=clamp(a.data[j+c]+clamp((b[j+c]-a.data[j+c])*.45,-9,9),0,255);
 }
 ox.putImageData(a,0,0);
 return original;
}
