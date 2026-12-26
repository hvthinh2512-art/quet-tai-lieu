/* Bộ xử lý ảnh, chạy trong Web Worker. Mọi thứ chạy trên máy, không gửi ảnh đi đâu.
   detect : tìm 4 góc tờ giấy
   load   : nạp ảnh gốc
   render : kéo phẳng, xóa bóng, chỉnh sáng, xóa chữ viết tay */
'use strict';

/* ---------- Tìm 4 góc ---------- */

function slide(src, dst, w, h, r, horizontal, isMax) {
  const n = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 1 : w, lineStep = horizontal ? w : 1;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    for (let i = 0; i < n; i++) {
      const a = i - r < 0 ? 0 : i - r, b = i + r >= n ? n - 1 : i + r;
      let v = src[base + a * step];
      for (let k = a + 1; k <= b; k++) {
        const t = src[base + k * step];
        if (isMax ? t > v : t < v) v = t;
      }
      dst[base + i * step] = v;
    }
  }
}

function closing(p, w, h, r) {
  const t = new p.constructor(p.length);
  slide(p, t, w, h, r, true, true); slide(t, p, w, h, r, false, true);
  slide(p, t, w, h, r, true, false); slide(t, p, w, h, r, false, false);
}

function blur(p, w, h, r) {
  const t = new Float32Array(p.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { s += p[y * w + k]; c++; }
    t[y * w + x] = s / c;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { s += t[k * w + x]; c++; }
    p[y * w + x] = s / c;
  }
}

/* Mô hình AI (scanic-ml 0.2.0) chạy bằng onnxruntime-web 1.23.2, nằm cùng thư mục với trang. */
const AI = 224;
let aiReady = null;
function loadAI() {
  return aiReady = aiReady || (async () => {
    importScripts('ort.wasm.min.js');
    const at = f => new URL(f, self.location.href).href;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = { mjs: at('ort-wasm-simd-threaded.mjs'), wasm: at('ort-wasm-simd-threaded.wasm') };
    return ort.InferenceSession.create(at('doccornernet_lean.ort'), { executionProviders: ['wasm'] });
  })().catch(e => { aiReady = null; throw e; });
}

// Thu ảnh về 224x224, lấy trung bình vùng để không bị răng cưa
// win = [trái, trên, phải, dưới] là vùng cần soi, tính theo tỉ lệ ảnh; phần lòi ra ngoài lấy màu mép ảnh
function aiInput(rgba, w, h, win) {
  const out = new Float32Array(AI * AI * 3), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const ox = win[0] * w, oy = win[1] * h, sx = (win[2] - win[0]) * w / AI, sy = (win[3] - win[1]) * h / AI, nx = Math.max(2, Math.ceil(sx)), ny = Math.max(2, Math.ceil(sy));
  for (let y = 0, o = 0; y < AI; y++) for (let x = 0; x < AI; x++, o += 3) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const p = (Math.max(0, Math.min(h - 1, (oy + (y + (j + 0.5) / ny) * sy) | 0)) * w + Math.max(0, Math.min(w - 1, (ox + (x + (i + 0.5) / nx) * sx) | 0))) * 4;
      r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2];
    }
    const n = nx * ny * 255;
    out[o] = (r / n - mean[0]) / std[0]; out[o + 1] = (g / n - mean[1]) / std[1]; out[o + 2] = (b / n - mean[2]) / std[2];
  }
  return out;
}

async function askAI(rgba, w, h, win = [0, 0, 1, 1]) {
  const net = await loadAI();
  const res = await net.run({ [net.inputNames[0]]: new ort.Tensor('float32', aiInput(rgba, w, h, win), [1, AI, AI, 3]) });
  const c = res.coords.data, p = 1 / (1 + Math.exp(-res.score_logit.data[0]));
  return { p, corners: [0, 1, 2, 3].map(i => [win[0] + c[i * 2] * (win[2] - win[0]), win[1] + c[i * 2 + 1] * (win[3] - win[1])]) };
}

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
function quadOk(q) { // lồi, đúng chiều, không quá nhỏ, không góc quá nhọn
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    area += b[0] * c[1] - c[0] * b[1];
    const ux = a[0] - b[0], uy = a[1] - b[1], vx = c[0] - b[0], vy = c[1] - b[1];
    const s = (vx * uy - vy * ux) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-9);
    if (s < 0.5) return false;
  }
  return area / 2;
}

/* Nhìn vào bên trong tờ giấy: có tay che không, và "dấu vân" để biết trang này chụp chưa */
function inspect(rgba, w, h, corners) {
  const W = 72, H = 96, img = warpTo({ data: rgba, w, h }, corners.map(p => [p[0] * w, p[1] * h]), W, H).data, N = W * H;
  const lum = new Float32Array(N), order = [];
  for (let i = 0; i < N; i++) { lum[i] = (img[i * 4] * 77 + img[i * 4 + 1] * 150 + img[i * 4 + 2] * 29) / 256; order.push(i); }
  order.sort((a, b) => lum[b] - lum[a]);
  const paper = [0, 1, 2].map(ch => { let s = 0; const n = (N * 0.3) | 0; for (let i = 0; i < n; i++) s += img[order[i] * 4 + ch]; return Math.max(20, s / n); });
  // Vùng màu da nối liền từ mép giấy vào trong
  const skin = new Uint8Array(N), stack = [];
  for (let i = 0; i < N; i++) {
    const r = img[i * 4] / paper[0], g = img[i * 4 + 1] / paper[1], b = img[i * 4 + 2] / paper[2], m = Math.max(r, g, b);
    if (r === m && g >= b * 0.97 && (r - b) / m > 0.16 && (r - b) / m < 0.75 && m > 0.2) skin[i] = 1;
  }
  let hand = 0;
  for (let i = 0; i < N; i++) {
    const x = i % W, y = (i / W) | 0;
    if (skin[i] !== 1 || (x > 1 && y > 1 && x < W - 2 && y < H - 2)) continue;
    let n = 0, deep = 0; stack.push(i); skin[i] = 2;
    while (stack.length) {
      const p = stack.pop(), X = p % W, Y = (p / W) | 0; n++;
      if (Math.min(X, Y, W - 1 - X, H - 1 - Y) > 5) deep++;
      if (X && skin[p - 1] === 1) { skin[p - 1] = 2; stack.push(p - 1); }
      if (X < W - 1 && skin[p + 1] === 1) { skin[p + 1] = 2; stack.push(p + 1); }
      if (Y && skin[p - W] === 1) { skin[p - W] = 2; stack.push(p - W); }
      if (Y < H - 1 && skin[p + W] === 1) { skin[p + W] = 2; stack.push(p + W); }
    }
    if (deep > hand) hand = deep;
  }
  // Dấu vân: chi tiết sáng tối sau khi trừ nền, nên không phụ thuộc bóng đổ
  const base = Float32Array.from(lum); blur(base, W, H, 6);
  const mark = new Float32Array(N); for (let i = 0; i < N; i++) mark[i] = lum[i] / Math.max(20, base[i]) - 1;
  blur(mark, W, H, 1);
  return { hand: hand / N, mark };
}

// Soi lại nhiều lần, có phóng vào tờ giấy, rồi lấy giá trị giữa cho từng góc
async function lookCloser(rgba, w, h, first) {
  const all = [first], xs = first.map(p => p[0]), ys = first.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), W = x1 - x0, H = y1 - y0;
  for (const [m, dx, dy] of [[0.08, 0, 0], [0.14, 0.03, -0.03], [0.14, -0.03, 0.03], [0.22, 0, 0]]) {
    const r = await askAI(rgba, w, h, [x0 - W * (m + dx), y0 - H * (m + dy), x1 + W * (m - dx), y1 + H * (m - dy)]);
    if (r.p > 0.5) all.push(r.corners);
  }
  const mid = v => { v.sort((a, b) => a - b); const n = v.length >> 1; return v.length & 1 ? v[n] : (v[n - 1] + v[n]) / 2; };
  return first.map((_, i) => [mid(all.map(c => c[i][0])), mid(all.map(c => c[i][1]))]);
}

// quick: dùng lúc ngắm; ngược lại là ảnh đã chụp
async function detect(rgba, w, h, quick) {
  const r = await askAI(rgba, w, h);
  if (!quick && r.p > 0.3) r.corners = await lookCloser(rgba, w, h, r.corners);
  const raw = r.corners.map(p => [clamp01(p[0]), clamp01(p[1])]);
  const area = quadOk(raw), cx = raw.reduce((s, p) => s + p[0], 0) / 4, cy = raw.reduce((s, p) => s + p[1], 0) / 4;
  if (!area || area < 0.04) return { p: Math.min(r.p, 0.2), corners: raw, area: 0 };
  const out = { p: r.p, corners: raw.map(p => [cx + (p[0] - cx) * 0.994, cy + (p[1] - cy) * 0.994]), area };
  if (quick) Object.assign(out, inspect(rgba, w, h, out.corners));
  return out;
}

/* ---------- Kéo phẳng ---------- */

// Ma trận đưa ô vuông đơn vị (u,v) về tứ giác q
function homography(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}
function invert(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C || 1e-12;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / D);
}

function outSize(q, maxSide, sw, sh) {
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(len(q[0], q[1]), len(q[3], q[2])), H = Math.max(len(q[0], q[3]), len(q[1], q[2]));
  // Chụp nghiêng làm tờ giấy trông lùn đi. Tính lại tỉ lệ thật với ống kính chính thông thường
  // của điện thoại (tiêu cự khoảng 0,78 lần cạnh dài của ảnh).
  const m = homography(q), f = 0.78 * Math.max(sw, sh);
  const real = i => Math.hypot((m[i] - m[6 + i] * sw / 2) / f, (m[3 + i] - m[6 + i] * sh / 2) / f, m[6 + i]);
  const wh = Math.min(W / H * 1.5, Math.max(W / H / 1.5, real(0) / real(1)));
  if (wh > W / H) W = H * wh; else H = W / wh;
  const ratio = Math.max(W, H) / Math.min(W, H);
  if (Math.abs(ratio / Math.SQRT2 - 1) < 0.08) { // gần khổ A4 thì ép đúng tỉ lệ A4
    if (H >= W) H = W * Math.SQRT2; else W = H * Math.SQRT2;
  }
  const s = Math.min(1, maxSide / Math.max(W, H));
  return [Math.max(16, Math.round(W * s)), Math.max(16, Math.round(H * s))];
}

function warp(src, q, maxSide) { return warpTo(src, q, ...outSize(q, maxSide, src.w, src.h)); }
function warpTo(src, q, W, H) {
  const m = homography(q);
  const out = new Uint8ClampedArray(W * H * 4), S = src.data, sw = src.w, sh = src.h;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++, o += 4) {
      const u = (x + 0.5) / W, z = 1 / (m[6] * u + m[7] * v + 1);
      let X = (m[0] * u + m[1] * v + m[2]) * z - 0.5, Y = (m[3] * u + m[4] * v + m[5]) * z - 0.5;
      X = X < 0 ? 0 : X > sw - 1.001 ? sw - 1.001 : X;
      Y = Y < 0 ? 0 : Y > sh - 1.001 ? sh - 1.001 : Y;
      const xi = X | 0, yi = Y | 0, fx = X - xi, fy = Y - yi, i = (yi * sw + xi) * 4, j = i + sw * 4;
      const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
      out[o] = S[i] * a + S[i + 4] * b + S[j] * c + S[j + 4] * d;
      out[o + 1] = S[i + 1] * a + S[i + 5] * b + S[j + 1] * c + S[j + 5] * d;
      out[o + 2] = S[i + 2] * a + S[i + 6] * b + S[j + 2] * c + S[j + 6] * d;
      out[o + 3] = 255;
    }
  }
  return { data: out, w: W, h: H };
}

/* ---------- Nền giấy (để xóa bóng) ---------- */

function paperBackground(img) {
  const { data, w, h } = img, b = Math.max(2, Math.round(Math.max(w, h) / 150));
  const gw = Math.ceil(w / b), gh = Math.ceil(h / b);
  const g = [0, 1, 2].map(() => new Float32Array(gw * gh));
  const cnt = new Uint32Array(64), sum = new Float64Array(64 * 3);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    cnt.fill(0); sum.fill(0);
    let n = 0;
    for (let y = gy * b; y < Math.min(h, gy * b + b); y++) for (let x = gx * b; x < Math.min(w, gx * b + b); x++) {
      const i = (y * w + x) * 4, l = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 10;
      cnt[l]++; sum[l * 3] += data[i]; sum[l * 3 + 1] += data[i + 1]; sum[l * 3 + 2] += data[i + 2]; n++;
    }
    // Trung bình của 30% điểm sáng nhất trong ô: chính là màu giấy
    let c = 0, r = 0, gg = 0, bb = 0;
    for (let l = 63; l >= 0 && c < n * 0.3; l--) { c += cnt[l]; r += sum[l * 3]; gg += sum[l * 3 + 1]; bb += sum[l * 3 + 2]; }
    const k = gy * gw + gx;
    g[0][k] = r / c; g[1][k] = gg / c; g[2][k] = bb / c;
  }
  for (const p of g) { closing(p, gw, gh, 4); blur(p, gw, gh, 1); blur(p, gw, gh, 1); }
  return { g, gw, gh, b };
}

function bgRow(bg, y, w, out) {
  const { g, gw, gh, b } = bg;
  let Y = (y + 0.5) / b - 0.5; Y = Y < 0 ? 0 : Y > gh - 1 ? gh - 1 : Y;
  const y0 = Y | 0, y1 = Math.min(gh - 1, y0 + 1), fy = Y - y0;
  for (let ch = 0; ch < 3; ch++) {
    const p = g[ch];
    for (let x = 0; x < w; x++) {
      let X = (x + 0.5) / b - 0.5; X = X < 0 ? 0 : X > gw - 1 ? gw - 1 : X;
      const x0 = X | 0, x1 = x0 + 1 < gw ? x0 + 1 : x0, fx = X - x0;
      const a = p[y0 * gw + x0] * (1 - fx) + p[y0 * gw + x1] * fx, c = p[y1 * gw + x0] * (1 - fx) + p[y1 * gw + x1] * fx;
      out[x * 3 + ch] = a * (1 - fy) + c * fy;
    }
  }
}

const ONE = 220; // giá trị ứng với "đúng bằng màu giấy"
function flatten(img, bg) {
  const { data, w, h } = img, out = new Uint8ClampedArray(w * h * 3), row = new Float32Array(w * 3);
  for (let y = 0; y < h; y++) {
    bgRow(bg, y, w, row);
    for (let x = 0, i = y * w * 4, o = y * w * 3; x < w; x++, i += 4, o += 3) {
      out[o] = data[i] / Math.max(24, row[x * 3]) * ONE;
      out[o + 1] = data[i + 1] / Math.max(24, row[x * 3 + 1]) * ONE;
      out[o + 2] = data[i + 2] / Math.max(24, row[x * 3 + 2]) * ONE;
    }
  }
  return out;
}

/* ---------- Xóa chữ viết tay ---------- */

// Tìm nét mực màu (bút xanh, bút đỏ). Chữ in đen không có màu nên được giữ.
function inkMask(flat, w, h, ink, mask) {
  const N = w * h, seed = (0.31 - ink.level * 0.0024) * ONE, weak = seed * 0.42;
  const c = new Uint8Array(N); // 2 = chắc chắn là mực, 1 = có thể
  for (let i = 0, o = 0; i < N; i++, o += 3) {
    const r = flat[o], g = flat[o + 1], b = flat[o + 2];
    let v = 0;
    if (ink.blue && b >= g - 4 && b > r) v = b - r;
    if (ink.red && r > g && r > b) v = Math.max(v, r - Math.max(g, b));
    c[i] = v > seed ? 2 : v > weak ? 1 : 0;
  }
  const px = Math.max(w, h) / 2400, minSize = Math.max(5, 30 * px * px), stack = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (c[i] !== 2) continue;
    let head = 0, tail = 0; stack[tail++] = i; c[i] = 3;
    while (head < tail) {
      const p = stack[head++], x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (c[q] === 1 || c[q] === 2) { c[q] = 3; stack[tail++] = q; }
      }
    }
    if (tail >= minSize) for (let t = 0; t < tail; t++) mask[stack[t]] = 1;
  }
  // Nới vùng xóa ra viền nét mực, trừ chỗ là chữ in đen
  const R = Math.max(1, Math.round(3 * px)), wide = new Uint8Array(N);
  slide(mask, c, w, h, R, true, true); slide(c, wide, w, h, R, false, true);
  for (let i = 0, o = 0; i < N; i++, o += 3) {
    if (!wide[i] || mask[i]) continue;
    const r = flat[o], g = flat[o + 1], b = flat[o + 2], l = (r + g + b) / 3;
    if (l > 0.5 * ONE || Math.max(r, g, b) - Math.min(r, g, b) > 0.1 * ONE) mask[i] = 1;
  }
}

function paintStrokes(mask, w, h, strokes, q, src) {
  const inv = invert(homography(q)), big = Math.max(w, h);
  for (const s of strokes) {
    const val = s.m === 'keep' ? 0 : 1, r = s.r * big, pts = [];
    for (let i = 0; i < s.p.length; i += 2) {
      const x = s.p[i] * src.w, y = s.p[i + 1] * src.h, z = inv[6] * x + inv[7] * y + inv[8];
      pts.push([(inv[0] * x + inv[1] * y + inv[2]) / z * w, (inv[3] * x + inv[4] * y + inv[5]) / z * h]);
    }
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + r));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + r));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        let t = ((x - a[0]) * dx + (y - a[1]) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = x - a[0] - dx * t, ey = y - a[1] - dy * t;
        if (ex * ex + ey * ey <= r * r) mask[y * w + x] = val;
      }
    }
  }
}

/* ---------- Ghép lại ---------- */

function curve(mode, bright, contrast) {
  const lut = new Uint8ClampedArray(256), c = contrast - 50;
  for (let i = 0; i < 256; i++) {
    const n = i / ONE;
    if (mode === 'goc') lut[i] = 128 + (i - 128) * (1 + c / 80) + bright * 1.2;
    else if (mode === 'bong') lut[i] = 252 * Math.pow(Math.min(1, n * 1.02), 1.1 + c / 60) + bright * 1.2;
    else {
      const hi = mode === 'dentrang' ? 0.8 - bright * 0.003 + c * 0.002 : 0.92 - bright * 0.003;
      const lo = mode === 'dentrang' ? hi - 0.22 : 0.3 + c * 0.005;
      lut[i] = 255 * (n - lo) / Math.max(0.05, hi - lo);
    }
  }
  return lut;
}

let source = null, flatCache = null;

function render(corners, maxSide, st, strokes) {
  const q = corners.map(p => [p[0] * source.w, p[1] * source.h]);
  const key = source.key + JSON.stringify(corners) + maxSide;
  if (!flatCache || flatCache.key !== key) {
    const img = warp(source, q, maxSide), bg = paperBackground(img);
    flatCache = { key, img, bg, flat: flatten(img, bg) };
  }
  const { img, bg, flat } = flatCache, { w, h } = img;
  let mask = null;
  const ink = st.ink && (st.ink.blue || st.ink.red);
  if (ink || strokes.length) {
    mask = new Uint8Array(w * h);
    if (ink) inkMask(flat, w, h, st.ink, mask);
    paintStrokes(mask, w, h, strokes, q, source);
  }
  const out = new Uint8ClampedArray(w * h * 4), lut = curve(st.mode, st.bright, st.contrast);
  const raw = st.mode === 'goc', mono = st.mode === 'xam' || st.mode === 'dentrang', row = new Float32Array(w * 3);
  for (let y = 0; y < h; y++) {
    if (raw && mask) bgRow(bg, y, w, row);
    for (let x = 0, i = y * w; x < w; x++, i++) {
      const o = i * 4, f = i * 3, gone = mask && mask[i];
      let r, g, b;
      if (raw) {
        if (gone) { r = row[x * 3]; g = row[x * 3 + 1]; b = row[x * 3 + 2]; }
        else { r = img.data[o]; g = img.data[o + 1]; b = img.data[o + 2]; }
        r = Math.round(r); g = Math.round(g); b = Math.round(b);
      } else if (gone) r = g = b = ONE;
      else { r = flat[f]; g = flat[f + 1]; b = flat[f + 2]; }
      if (mono) r = g = b = (r * 77 + g * 150 + b * 29) >> 8;
      out[o] = lut[r]; out[o + 1] = lut[g]; out[o + 2] = lut[b]; out[o + 3] = 255;
    }
  }
  return { data: out, w, h };
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.cmd === 'detect') self.postMessage({ id: m.id, res: await detect(new Uint8ClampedArray(m.buf), m.w, m.h, m.quick) });
    else if (m.cmd === 'warm') { await loadAI(); self.postMessage({ id: m.id, res: true }); }
    else if (m.cmd === 'render') {
      if (m.buf) { source = { key: m.key, data: new Uint8ClampedArray(m.buf), w: m.w, h: m.h }; flatCache = null; }
      if (!source || source.key !== m.key) throw new Error('Chưa nạp ảnh');
      const r = render(m.corners, m.maxSide, m.settings, m.strokes || []);
      if (m.once) source = flatCache = null;
      self.postMessage({ id: m.id, res: { buf: r.data.buffer, w: r.w, h: r.h } }, [r.data.buffer]);
    }
  } catch (err) { self.postMessage({ id: m.id, err: String(err && err.message || err) }); }
};
