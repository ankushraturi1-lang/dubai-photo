// Free AI upscaler: Real-ESRGAN "realesr-general-x4v3" (BSD-3-Clause, github.com/xinntao/Real-ESRGAN),
// re-implemented on the bundled TensorFlow.js. Runs on the viewer's computer; nothing is uploaded.
let net = null;

function b64ToF32(b64) {
  const bin = atob(b64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Float32Array(u.buffer);
}

export function initSR(tf) {
  if (net) return net;
  const w = b64ToF32(window.__W['sr.bin']); let off = 0;
  const layers = window.__SR_MANIFEST.map(m => {
    if (m.t === 'conv') {
      const n = m.shape.reduce((a, b) => a * b, 1);
      const k = tf.tensor4d(w.subarray(off, off + n), m.shape); off += n;
      const b = tf.tensor1d(w.subarray(off, off + m.shape[3])); off += m.shape[3];
      return { t: 'conv', k, b };
    }
    const a = tf.tensor1d(w.subarray(off, off + m.n)); off += m.n;
    return { t: 'prelu', a };
  });
  const forward = x => tf.tidy(() => {
    let y = x;
    for (const L of layers) y = L.t === 'conv' ? tf.add(tf.conv2d(y, L.k, 1, 'same'), L.b) : tf.prelu(y, L.a);
    y = tf.depthToSpace(y, 4, 'NHWC');
    const [, h, wd] = x.shape;
    return tf.clipByValue(tf.add(y, tf.image.resizeNearestNeighbor(x, [h * 4, wd * 4])), 0, 1);
  });
  net = { forward };
  return net;
}

// upscale a canvas 4x in overlapping tiles; returns a new canvas
export async function upscale4x(tf, canvas, onProgress = () => {}, isCancelled = () => false) {
  const { forward } = initSR(tf);
  const W = canvas.width, H = canvas.height;
  const tile = tf.getBackend() === 'webgl' ? 128 : 80, pad = 32;
  const out = document.createElement('canvas'); out.width = W * 4; out.height = H * 4;
  const oc = out.getContext('2d');
  const src = tf.tidy(() => tf.div(tf.cast(tf.browser.fromPixels(canvas), 'float32'), 255));
  const tiles = [];
  for (let y = 0; y < H; y += tile) for (let x = 0; x < W; x += tile) tiles.push([x, y]);
  let done = 0;
  try {
    for (const [x, y] of tiles) {
      if (isCancelled()) throw Error("Cancelled");
      const x0 = Math.max(0, x - pad), y0 = Math.max(0, y - pad);
      const x1 = Math.min(W, x + tile + pad), y1 = Math.min(H, y + tile + pad);
      const res = tf.tidy(() => {
        const t = tf.expandDims(tf.slice(src, [y0, x0, 0], [y1 - y0, x1 - x0, 3]), 0);
        const o = tf.squeeze(forward(t), [0]);
        const cw = Math.min(tile, W - x), ch = Math.min(tile, H - y);
        return tf.slice(o, [(y - y0) * 4, (x - x0) * 4, 0], [ch * 4, cw * 4, 3]);
      });
      const [th, tw] = res.shape;
      const data = await res.data(); res.dispose();
      const id = oc.createImageData(tw, th);
      for (let i = 0, j = 0; i < tw * th; i++, j += 3) { id.data[i * 4] = data[j] * 255; id.data[i * 4 + 1] = data[j + 1] * 255; id.data[i * 4 + 2] = data[j + 2] * 255; id.data[i * 4 + 3] = 255; }
      oc.putImageData(id, x * 4, y * 4);
      onProgress(++done / tiles.length);
      await new Promise(r => setTimeout(r, 0)); // keep the page responsive
    }
  } finally { src.dispose(); }
  return out;
}

// test hook: run the network on a raw float array (for checking against the reference implementation)
export async function __forwardRaw(tf, arr, h, w) {
  const { forward } = initSR(tf);
  const o = forward(tf.tensor4d(arr, [1, h, w, 3]));
  const d = await o.data(); o.dispose(); return Array.from(d);
}
