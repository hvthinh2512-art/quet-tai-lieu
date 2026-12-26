/* Bộ xử lý ảnh, chạy trong Web Worker. Không dùng thư viện ngoài, không gửi ảnh đi đâu.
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

const angDiff = (a, b) => { const d = Math.abs(a - b) % 180; return d > 90 ? 180 - d : d; };

function meet(l1, l2) {
  const d = l1.c * l2.s - l1.s * l2.c;
  if (Math.abs(d) < 1e-6) return null;
  return [(l1.rho * l2.s - l2.rho * l1.s) / d, (l1.c * l2.rho - l2.c * l1.rho) / d];
}

function detect(rgba, w, h) {
  const N = w * h, big = Math.max(w, h), k = big / 320;
  const planes = [0, 1, 2].map(ch => {
    const p = new Float32Array(N);
    for (let i = 0; i < N; i++) p[i] = rgba[i * 4 + ch];
    closing(p, w, h, Math.round(3 * k)); // làm chữ in biến mất, chỉ còn mép giấy
    blur(p, w, h, Math.max(1, Math.round(k)));
    return p;
  });

  const mag = new Float32Array(N), gxA = new Float32Array(N), gyA = new Float32Array(N);
  const hist = new Uint32Array(1025);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    for (const p of planes) {
      const gx = (p[i + 1] - p[i - 1]) * 2 + p[i - w + 1] - p[i - w - 1] + p[i + w + 1] - p[i + w - 1];
      const gy = (p[i + w] - p[i - w]) * 2 + p[i + w - 1] - p[i - w - 1] + p[i + w + 1] - p[i - w + 1];
      const m = Math.hypot(gx, gy);
      if (m > mag[i]) { mag[i] = m; gxA[i] = gx; gyA[i] = gy; }
    }
    hist[Math.min(1024, mag[i] | 0)]++;
  }
  let acc = 0, p98 = 1024;
  while (p98 > 0 && (acc += hist[p98]) < N * 0.02) p98--;
  const thr = Math.max(14, p98 * 0.22);

  // Giữ lại đúng đường mép (mỏng 1 điểm ảnh) rồi bỏ phiếu Hough
  const ori = new Uint8Array(N), diag = Math.ceil(Math.hypot(w, h)), RW = diag * 2 + 1;
  const votes = new Float32Array(180 * RW), edges = [];
  const cos = new Float32Array(180), sin = new Float32Array(180);
  for (let t = 0; t < 180; t++) { cos[t] = Math.cos(t * Math.PI / 180); sin[t] = Math.sin(t * Math.PI / 180); }
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, m = mag[i];
    if (m < thr) continue;
    const dx = Math.round(gxA[i] / m), dy = Math.round(gyA[i] / m);
    if (mag[i + dy * w + dx] > m || mag[i - dy * w - dx] >= m) continue;
    const deg = (Math.round(Math.atan2(gyA[i], gxA[i]) * 180 / Math.PI) + 360) % 180;
    ori[i] = deg + 1;
    edges.push(i);
    const wt = 0.5 + Math.min(1, m / (p98 + 1)) * 0.5;
    for (let d = -3; d <= 3; d++) {
      const t = (deg + d + 180) % 180;
      votes[t * RW + Math.round(x * cos[t] + y * sin[t]) + diag] += wt;
    }
  }

  const peaks = [], minVotes = Math.min(w, h) * 0.16;
  for (let t = 0; t < 180; t++) for (let r = 1; r < RW - 1; r++) {
    const v = votes[t * RW + r] + 0.5 * (votes[t * RW + r - 1] + votes[t * RW + r + 1]);
    if (v > minVotes) peaks.push({ v, t, rho: r - diag });
  }
  peaks.sort((a, b) => b.v - a.v);
  const hs = [], vs = [];
  for (const p of peaks) {
    const list = p.t > 45 && p.t < 135 ? hs : vs;
    if (list.length >= 9) { if (hs.length >= 9 && vs.length >= 9) break; continue; }
    const l = { t: p.t, rho: p.rho, c: cos[p.t], s: sin[p.t] };
    // Hai đường coi là một nếu cắt ngang giữa ảnh ở gần nhau và cùng hướng
    const near = list.some(q => {
      if (angDiff(q.t, l.t) > 7) return false;
      const a = (q.rho - q.c * w / 2 - q.s * h / 2) * (Math.abs(q.t - l.t) > 90 ? -1 : 1);
      return Math.abs(a - (l.rho - l.c * w / 2 - l.s * h / 2)) < 7 * k;
    });
    if (!near) list.push(l);
  }
  if (hs.length < 2 || vs.length < 2) return null;

  const reach = Math.max(2, Math.round(2 * k));
  function support(a, b, cx, cy) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(8, Math.round(L / (3 * k)));
    let nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    if ((cx - a[0]) * nx + (cy - a[1]) * ny < 0) { nx = -nx; ny = -ny; }
    const deg = (Math.atan2(ny, nx) * 180 / Math.PI + 360) % 180;
    let s = 0;
    for (let q = 0; q <= n; q++) {
      const px = a[0] + (b[0] - a[0]) * q / n, py = a[1] + (b[1] - a[1]) * q / n;
      for (let o = 0; o <= reach * 2; o++) {
        const off = o & 1 ? (o + 1) >> 1 : -(o >> 1);
        const x = Math.round(px + nx * off), y = Math.round(py + ny * off);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = y * w + x;
        if (ori[i] && angDiff(ori[i] - 1, deg) < 14) {
          s += gxA[i] * nx + gyA[i] * ny > 0 ? 1 : 0.7; // giấy thường sáng hơn mặt bàn
          break;
        }
      }
    }
    return s / (n + 1);
  }

  let best = null;
  const mx = w * 0.03, my = h * 0.03;
  const okPt = p => p && p[0] > -mx && p[1] > -my && p[0] < w + mx && p[1] < h + my;
  for (let a = 0; a < hs.length; a++) for (let b = a + 1; b < hs.length; b++) {
    const yA = (hs[a].rho - hs[a].c * w / 2) / hs[a].s, yB = (hs[b].rho - hs[b].c * w / 2) / hs[b].s;
    if (Math.abs(yA - yB) < h * 0.15) continue;
    const top = yA < yB ? hs[a] : hs[b], bot = yA < yB ? hs[b] : hs[a];
    for (let c = 0; c < vs.length; c++) for (let d = c + 1; d < vs.length; d++) {
      const xA = (vs[c].rho - vs[c].s * h / 2) / vs[c].c, xB = (vs[d].rho - vs[d].s * h / 2) / vs[d].c;
      if (Math.abs(xA - xB) < w * 0.15) continue;
      const lef = xA < xB ? vs[c] : vs[d], rig = xA < xB ? vs[d] : vs[c];
      const q = [meet(top, lef), meet(top, rig), meet(bot, rig), meet(bot, lef)];
      if (!q.every(okPt)) continue;
      let area = 0, ok = true;
      for (let i = 0; i < 4 && ok; i++) {
        const p0 = q[(i + 3) % 4], p1 = q[i], p2 = q[(i + 1) % 4];
        area += p1[0] * p2[1] - p2[0] * p1[1];
        const ux = p0[0] - p1[0], uy = p0[1] - p1[1], vx = p2[0] - p1[0], vy = p2[1] - p1[1];
        const co = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-6);
        if (Math.abs(co) > 0.62 || vx * uy - vy * ux < 0) ok = false;
      }
      const frac = area / 2 / N;
      if (!ok || frac < 0.1) continue;
      const cx = (q[0][0] + q[2][0]) / 2, cy = (q[0][1] + q[2][1]) / 2;
      let sum = 0, min = 1;
      for (let i = 0; i < 4; i++) {
        const s = support(q[i], q[(i + 1) % 4], cx, cy);
        sum += s; if (s < min) min = s;
        if (min < 0.35) break;
      }
      if (min < 0.35) continue;
      const score = (sum / 4 * 0.6 + min * 0.4) * (0.6 + 0.4 * Math.sqrt(frac));
      if (!best || score > best.score) best = { score, q, lines: [top, rig, bot, lef] };
    }
  }
  if (!best || best.score < 0.42) return null;

  // Tinh chỉnh từng cạnh bằng các điểm mép nằm sát cạnh đó
  const fit = best.lines.map((l, i) => {
    const a = best.q[i], b = best.q[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    let n = 0, sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
    for (const e of edges) {
      const x = e % w, y = (e / w) | 0, along = (x - a[0]) * ux + (y - a[1]) * uy;
      if (along < L * 0.03 || along > L * 0.97) continue;
      if (Math.abs((x - a[0]) * -uy + (y - a[1]) * ux) > 2.2 * k || angDiff(ori[e] - 1, l.t) > 10) continue;
      n++; sx += x; sy += y; xx += x * x; yy += y * y; xy += x * y;
    }
    if (n < 10) return l;
    const mxx = sx / n, myy = sy / n;
    const th = 0.5 * Math.atan2(2 * (xy / n - mxx * myy), (xx / n - mxx * mxx) - (yy / n - myy * myy));
    const c = -Math.sin(th), s = Math.cos(th);
    return { c, s, rho: mxx * c + myy * s };
  });
  let q = [meet(fit[0], fit[3]), meet(fit[0], fit[1]), meet(fit[2], fit[1]), meet(fit[2], fit[3])];
  if (!q.every(okPt)) q = best.q;
  // Thụt vào một chút để không dính viền bàn
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const clamp = v => Math.min(1, Math.max(0, v));
  return {
    score: best.score,
    corners: q.map(p => [clamp((cx + (p[0] - cx) * 0.993 + 0.5) / w), clamp((cy + (p[1] - cy) * 0.993 + 0.5) / h)])
  };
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

function warp(src, q, maxSide) {
  const [W, H] = outSize(q, maxSide, src.w, src.h), m = homography(q);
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

self.onmessage = e => {
  const m = e.data;
  try {
    if (m.cmd === 'detect') self.postMessage({ id: m.id, res: detect(new Uint8ClampedArray(m.buf), m.w, m.h) });
    else if (m.cmd === 'render') {
      if (m.buf) { source = { key: m.key, data: new Uint8ClampedArray(m.buf), w: m.w, h: m.h }; flatCache = null; }
      if (!source || source.key !== m.key) throw new Error('Chưa nạp ảnh');
      const r = render(m.corners, m.maxSide, m.settings, m.strokes || []);
      if (m.once) source = flatCache = null;
      self.postMessage({ id: m.id, res: { buf: r.data.buffer, w: r.w, h: r.h } }, [r.data.buffer]);
    }
  } catch (err) { self.postMessage({ id: m.id, err: String(err && err.message || err) }); }
};
