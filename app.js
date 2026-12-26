'use strict';
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const icon = n => { const t = document.createElement('template'); t.innerHTML = `<svg class="i"><use href="#i-${n}"/></svg>`; return t.content.firstChild; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];
const SRC_MAX = 3200, OUT_MAX = 2400, VIEW_MAX = 1400;
const DEFAULTS = { mode: 'mau', bright: 0, contrast: 50, ink: { blue: false, red: false, level: 50 } };
const MODES = [['mau', 'Rõ chữ'], ['bong', 'Chỉ xóa bóng'], ['xam', 'Xám'], ['dentrang', 'Đen trắng'], ['goc', 'Ảnh gốc']];

let toastT;
function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, 3500); }

/* ---------- Lưu trong máy (IndexedDB) ---------- */
const dbReady = new Promise((ok, no) => {
  const r = indexedDB.open('quet-tai-lieu', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('docs', { keyPath: 'id' }); r.result.createObjectStore('pages', { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function tx(store, mode, fn) {
  const db = await dbReady;
  return new Promise((ok, no) => {
    const t = db.transaction(store, mode), q = fn(t.objectStore(store));
    t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error);
  });
}
const get = (s, id) => tx(s, 'readonly', o => o.get(id));
const put = (s, v) => tx(s, 'readwrite', o => o.put(v));
const del = (s, id) => tx(s, 'readwrite', o => o.delete(id));
// Đọc rồi ghi trong cùng một giao dịch, để hai việc chạy song song không đè nhau
async function patch(store, id, fn) {
  const db = await dbReady;
  return new Promise((ok, no) => {
    const t = db.transaction(store, 'readwrite'), o = t.objectStore(store); let v;
    o.get(id).onsuccess = e => { v = e.target.result; if (v) { fn(v); o.put(v); } };
    t.oncomplete = () => ok(v); t.onerror = t.onabort = () => no(t.error);
  });
}

/* ---------- Gọi bộ xử lý ảnh ---------- */
function makeWorker(file = 'engine.js') {
  const w = new Worker(file), wait = new Map(); let n = 0;
  w.onmessage = e => { const p = wait.get(e.data.id); wait.delete(e.data.id); e.data.err ? p[1](new Error(e.data.err)) : p[0](e.data.res); };
  w.onerror = e => { for (const p of wait.values()) p[1](new Error(e.message || 'Lỗi xử lý ảnh')); wait.clear(); };
  return (msg, move = []) => new Promise((ok, no) => { msg.id = ++n; wait.set(n, [ok, no]); w.postMessage(msg, move); });
}
const finder = makeWorker(), studio = makeWorker(), viewer = makeWorker();

const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const toJpeg = (c, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Không lưu được ảnh')), 'image/jpeg', q));
async function decode(blob) {
  if (window.createImageBitmap) try { return await createImageBitmap(blob); } catch { /* thử cách dưới */ }
  const img = new Image(), url = URL.createObjectURL(blob);
  try { img.src = url; await img.decode(); return img; } finally { URL.revokeObjectURL(url); }
}
function shrink(src, max) {
  const w = src.width, h = src.height, s = Math.min(1, max / Math.max(w, h));
  const c = canvasOf(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(src.el || src, 0, 0, c.width, c.height);
  return c;
}
const pixels = c => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data.buffer;
async function look(c, quick) {
  const s = shrink(c, 640), buf = pixels(s);
  return finder({ cmd: 'detect', quick, buf, w: s.width, h: s.height }, [buf]);
}
async function findCorners(c) {
  try { const r = await look(c); return r.p > 0.5 && r.area ? r.corners : null; } catch (e) { console.warn(e); return null; }
}
function drawResult(r, c = canvasOf(r.w, r.h)) {
  c.width = r.w; c.height = r.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.buf), r.w, r.h), 0, 0);
  return c;
}

/* ---------- Trang: tạo và xử lý nền ---------- */
const events = new EventTarget();
const changed = id => events.dispatchEvent(new CustomEvent('page', { detail: id }));
let queue = Promise.resolve();
const enqueue = job => (queue = queue.then(job).catch(e => { console.error(e); toast('Có trang xử lý bị lỗi: ' + e.message); }));

async function processPage(id, canvas) {
  const pg = await get('pages', id);
  if (!pg || !pg.src) return;
  const c = canvas || shrink(await decode(pg.src), SRC_MAX), buf = pixels(c), stamp = pg.rev;
  const r = await studio({ cmd: 'render', once: true, key: id, buf, w: c.width, h: c.height, corners: pg.corners, maxSide: OUT_MAX, settings: pg.settings, strokes: pg.strokes }, [buf]);
  const o = drawResult(r), out = await toJpeg(o, 0.88), thumb = await toJpeg(shrink(o, 420), 0.8);
  await patch('pages', id, p => { p.out = out; p.thumb = thumb; p.w = r.w; p.h = r.h; p.done = stamp; });
  changed(id);
}

async function newDoc() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const doc = { id: uid(), name: `Tài liệu ${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}h${p(d.getMinutes())}`, at: Date.now(), pages: [] };
  await put('docs', doc);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  return doc.id;
}

// guess: 4 góc thấy lúc ngắm, dùng khi dò lại trên ảnh nét không ra
async function addPage(docId, image, guess) {
  const c = shrink(image, SRC_MAX), id = uid();
  const src = await toJpeg(c, 0.92);
  await put('pages', { id, doc: docId, src, corners: FULL, settings: structuredClone(lastSettings()), strokes: [], rev: 1, done: 0 });
  await patch('docs', docId, d => { d.pages.push(id); d.at = Date.now(); });
  changed(id);
  enqueue(async () => {
    const corners = await findCorners(c) || guess;
    if (corners) await patch('pages', id, p => { p.corners = corners; });
    await processPage(id, c);
  });
  return id;
}

function lastSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('caiDat') || '{}'), ink: { ...DEFAULTS.ink } }; } catch { return DEFAULTS; }
}

async function importFiles(files, docId) {
  if (!files.length) return;
  const fresh = !docId;
  docId = docId || await newDoc();
  toast('Đang thêm ảnh…');
  let ok = 0;
  for (const f of files) try { await addPage(docId, await decode(f)); ok++; } catch (e) { console.error(e); toast(`Không mở được ảnh ${f.name}`); }
  if (ok === files.length) $('toast').hidden = true;
  if (!ok && fresh) { await del('docs', docId); return; }
  go('#/doc/' + docId);
}

/* ---------- Chuyển màn hình ---------- */
let urls = [], here = {}, leave = null;
const urlOf = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
const go = h => { if (location.hash === h) route(); else location.hash = h; };
async function route() {
  if (leave) { const f = leave; leave = null; f(); }
  const [, view = '', id, extra] = location.hash.split('/');
  here = { view, id, extra };
  const old = urls; urls = [];
  for (const s of ['home', 'doc', 'cam', 'edit', 'scan', 'make']) $(s).hidden = true;
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  if (view === 'doc') await showDoc(id);
  else if (view === 'cam') await showCam(id);
  else if (view === 'page') await showEdit(id);
  else if (view === 'scan') showScan();
  else if (view === 'make') showMake();
  else await showHome();
  old.forEach(URL.revokeObjectURL);
  document.querySelector('meta[name=theme-color]').content = ['cam', 'page', 'scan'].includes(view) ? '#121513' : '#f1f2ee';
}
addEventListener('hashchange', route);

/* ---------- Trang chủ ---------- */
async function showHome() {
  const docs = (await tx('docs', 'readonly', o => o.getAll())).sort((a, b) => b.at - a.at), items = [];
  for (const d of docs) {
    const p = d.pages[0] && await get('pages', d.pages[0]);
    const pic = p && p.thumb ? el('img', { src: urlOf(p.thumb), alt: '' }) : el('div', { className: 'noimg' });
    items.push(el('li', {}, el('a', { href: '#/doc/' + d.id }, pic, el('div', {}, el('b', { textContent: d.name }),
      el('span', { textContent: `${d.pages.length} trang, ${new Date(d.at).toLocaleDateString('vi-VN')}` })))));
  }
  if (here.view) return;
  $('docs').replaceChildren(...items);
  $('homeEmpty').hidden = docs.length > 0;
  $('home').hidden = false;
}
$('goCam').onclick = () => go('#/cam/new');

/* Nút Thêm vào màn hình chính. Chrome Android cho bấm là cài; nơi khác thì chỉ cách làm. */
let installAsk = null;
const asApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const syncInstall = () => { $('goInstall').hidden = asApp(); };
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installAsk = e; syncInstall(); });
addEventListener('appinstalled', () => { installAsk = null; $('goInstall').hidden = true; toast('Đã thêm vào màn hình chính'); });
function installSteps(ua) {
  if (/Zalo|FBAN|FBAV|FB_IAB|Messenger|Instagram/i.test(ua)) return ['Trang đang mở bên trong một app khác nên chưa thêm được.', 'Bấm nút ⋮ hoặc ··· ở góc màn hình, chọn mở bằng trình duyệt (Chrome hoặc Safari).', 'Trong trình duyệt, bấm lại nút này.'];
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return ['Bấm nút Chia sẻ của trình duyệt (hình vuông có mũi tên hướng lên).', 'Kéo xuống, chọn "Thêm vào MH chính".', 'Bấm "Thêm".'];
  if (/Android/i.test(ua)) return ['Bấm nút ⋮ (hoặc nút menu) của trình duyệt.', 'Chọn "Thêm vào màn hình chính" hoặc "Cài đặt ứng dụng".', 'Nếu đã thêm rồi thì mở app bằng biểu tượng "Quét" ngoài màn hình.'];
  return ['Mở trang này bằng Chrome hoặc Edge.', 'Bấm biểu tượng cài đặt ở cuối thanh địa chỉ, hoặc tìm mục cài ứng dụng trong menu.'];
}
$('goInstall').onclick = async () => {
  if (installAsk) {
    const e = installAsk; installAsk = null; // mỗi lời mời chỉ dùng được một lần
    try { await e.prompt(); return; } catch (err) { console.warn(err); }
  }
  $('insB').replaceChildren(...installSteps(navigator.userAgent).map(s => el('li', { textContent: s })));
  $('insDlg').showModal();
};
$('insX').onclick = () => $('insDlg').close();
syncInstall();

/* ---------- Một tài liệu ---------- */
async function showDoc(id) {
  const d = await get('docs', id);
  if (!d) return go('#/');
  const cards = [];
  for (const [i, pid] of d.pages.entries()) {
    const p = await get('pages', pid); if (!p) continue;
    const pic = el('button', { className: 'pic', onclick: () => go('#/page/' + pid) }, p.thumb ? el('img', { src: urlOf(p.thumb), alt: '' }) : 'Đang xử lý…');
    pic.setAttribute('aria-label', `Sửa trang ${i + 1}`);
    const btn = (n, label, off, fn) => { const b = el('button', { className: 'ico', disabled: off, onclick: fn }, icon(n)); b.setAttribute('aria-label', `${label} trang ${i + 1}`); return b; };
    const move = async by => { await patch('docs', id, v => { const at = v.pages.indexOf(pid); v.pages.splice(at, 1); v.pages.splice(at + by, 0, pid); }); showDoc(id); };
    cards.push(el('li', {}, pic, el('div', { className: 'row' },
      btn('back', 'Đưa lên trước', i === 0, () => move(-1)), el('span', { textContent: i + 1 }),
      btn('next', 'Đưa ra sau', i === d.pages.length - 1, () => move(1)),
      btn('del', 'Xóa', false, async () => {
        if (!await ask(`Xóa trang ${i + 1}?`, 'Trang này sẽ mất hẳn khỏi máy.')) return;
        await patch('docs', id, v => { v.pages = v.pages.filter(x => x !== pid); }); await del('pages', pid); showDoc(id);
      }))));
    // Trang còn dở (ví dụ tắt app giữa chừng) thì làm tiếp
    if (p.done !== p.rev && !pending.has(pid)) { pending.add(pid); enqueue(() => processPage(pid)).then(() => pending.delete(pid)); }
  }
  if (here.view !== 'doc' || here.id !== id) return;
  if (document.activeElement !== $('docName')) $('docName').value = d.name;
  $('pages').replaceChildren(...cards);
  $('docPdf').disabled = !cards.length;
  $('doc').hidden = false;
}
const pending = new Set();
events.addEventListener('page', () => { if (here.view === 'doc') showDoc(here.id); });
$('docBack').onclick = () => go('#/');
$('docCam').onclick = () => go('#/cam/' + here.id);
$('docName').onchange = e => { const v = e.target.value.trim(); if (v) patch('docs', here.id, d => { d.name = v; }); };
$('docName').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('docDel').onclick = async () => {
  const id = here.id, d = await get('docs', id);
  if (!await ask('Xóa tài liệu này?', `"${d.name}" và ${d.pages.length} trang bên trong sẽ mất hẳn khỏi máy.`)) return;
  for (const p of d.pages) await del('pages', p);
  await del('docs', id); go('#/');
};
function ask(title, text) {
  $('askT').textContent = title; $('askP').textContent = text; $('ask').showModal();
  return new Promise(ok => { $('askYes').onclick = () => { ok(true); $('ask').close(); }; $('askNo').onclick = () => $('ask').close(); $('ask').onclose = () => ok(false); });
}

document.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => $('pick').click());
$('pick').onchange = $('sys').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  await importFiles(files, here.id && here.id !== 'new' ? here.id : null);
};

/* ---------- Máy ảnh ---------- */
let cam = null;
async function showCam(id) {
  $('cam').hidden = false; $('camErr').hidden = true; $('liveQ').toggleAttribute('hidden', true);
  $('last').hidden = true; $('lastGap').hidden = false; $('camDone').disabled = id === 'new';
  $('hint').textContent = 'Đang mở máy ảnh…'; $('torch').hidden = true; $('ring').setAttribute('stroke-dasharray', '0 100');
  const me = cam = { doc: id === 'new' ? null : id, n: 0, quad: null, shooting: false, live: true, last: null, changed: false, left: false, auto: () => $('auto').getAttribute('aria-pressed') === 'true' };
  leave = () => { me.live = false; if (me.stream) me.stream.getTracks().forEach(t => t.stop()); $('video').srcObject = null; };
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('none');
    me.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
    if (!me.live) return me.stream.getTracks().forEach(t => t.stop());
    $('video').srcObject = me.stream; await $('video').play();
  } catch (e) {
    if (!me.live) return;
    $('camErrT').textContent = e.name === 'NotAllowedError' ? 'Trang chưa được phép dùng máy ảnh. Hãy cho phép trong cài đặt của trình duyệt, hoặc dùng nút dưới đây.' : 'Không mở được máy ảnh trong trang này. Bạn vẫn chụp được bằng máy ảnh của điện thoại.';
    $('camErr').hidden = false; $('hint').textContent = ''; return;
  }
  const track = me.stream.getVideoTracks()[0], caps = track.getCapabilities ? track.getCapabilities() : {};
  if (caps.torch) {
    $('torch').hidden = false; $('torch').setAttribute('aria-pressed', false); $('torch').style.color = '';
    $('torch').onclick = async () => { const on = $('torch').getAttribute('aria-pressed') !== 'true'; try { await track.applyConstraints({ advanced: [{ torch: on }] }); $('torch').setAttribute('aria-pressed', on); $('torch').style.color = on ? 'var(--amber)' : ''; } catch { toast('Không bật được đèn'); } };
  }
  if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  watch(me);
}

/* Luật tự chụp. Chỉ chụp khi: AI chắc chắn có giấy, thấy đủ 4 góc, không có tay che,
   giữ yên đủ lâu, và trang này chưa chụp. */
const HOLD = 1000, SURE = 0.85, SEEN = 0.5, HAND = 0.07;
const gap = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));

// Độ giống nhau của hai trang (1 là y hệt), có dò lệch vài điểm ảnh
function sameness(a, b) {
  const W = 72, H = 96; let best = -1;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    let s = 0, u = 0, v = 0;
    for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) { const p = a[y * W + x], q = b[(y + dy) * W + x + dx]; s += p * q; u += p * p; v += q * q; }
    best = Math.max(best, s / Math.sqrt(u * v + 1e-9));
  }
  return best;
}

// Bao nhiêu phần khung hình đã đổi (0 là y nguyên)
function differs(a, b) {
  if (!a || !b) return 1;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 36) n++;
  return n / (a.length / 4);
}

async function watch(me) {
  const v = $('video'), small = canvasOf(1, 1); const cell = canvasOf(24, 24); let trail = [], miss = 0, since = 0, steady = 0, gone = 0, first = true, before = null, anchor = null;
  while (me.live) {
    const t0 = performance.now();
    if (v.videoWidth && !me.shooting && !document.hidden) {
      if (first) $('hint').textContent = 'Đang chuẩn bị nhận diện giấy…';
      const s = 320 / Math.max(v.videoWidth, v.videoHeight);
      small.width = Math.round(v.videoWidth * s); small.height = Math.round(v.videoHeight * s);
      small.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0, small.width, small.height);
      const g = cell.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(small, 0, 0, 24, 24);
      const now = new Uint8Array(pixels(cell)), buf = pixels(small);
      let r = null, broken = false;
      try { r = await finder({ cmd: 'detect', quick: true, buf, w: small.width, h: small.height }, [buf]); } catch (e) { broken = true; console.warn(e); }
      if (!me.live) return;
      if (me.shooting) { since = steady = 0; continue; }
      if (broken) {
        $('hint').textContent = 'Chưa tải được bộ nhận diện giấy. Bạn vẫn bấm nút để chụp được.'; me.quad = null; drawLive(null);
        await new Promise(r => setTimeout(r, 3000)); continue;
      }
      first = false;
      const seen = r.p > SEEN && r.area > 0;
      if (seen) {
        // Góc AI báo có thể rung nhẹ dù cảnh đứng yên, nên lấy giá trị giữa của vài khung gần nhất
        if (trail.length && gap(r.corners, trail[trail.length - 1]) > 0.15) trail = [];
        trail.push(r.corners); if (trail.length > 5) trail.shift();
        me.quad = r.corners.map((_, i) => [0, 1].map(k => trail.map(c => c[i][k]).sort((a, b) => a - b)[trail.length >> 1]));
        miss = 0; gone = 0;
        const moved = differs(now, before) > 0.08 || (since && differs(now, anchor) > 0.15);
        const cut = r.corners.some(p => p[0] < 0.006 || p[1] < 0.006 || p[0] > 0.994 || p[1] > 0.994);
        const handy = r.hand > HAND, small = r.area < 0.12;
        // Trang vừa chụp còn nằm đó thì không chụp nữa. Nếu giấy đã rời khung hẳn, nới ra một chút để trang cùng mẫu vẫn chụp được.
        const done = me.last && r.mark && sameness(me.last, r.mark) > (me.left ? 0.6 : 0.5);
        const still = !moved && trail.length > 2, ok = r.p > SURE && !cut && !handy && !small && !done && still;
        if (me.last && !me.changed && (handy || !still || (r.mark && !done))) me.changed = true; // khung cảnh có đổi từ lần chụp trước
        if (ok && (!me.last || me.changed)) { if (!since) { since = performance.now(); anchor = now; } steady++; } else since = steady = 0;
        $('hint').textContent = cut ? 'Lùi máy ra một chút để thấy đủ 4 góc' : small ? 'Đưa máy lại gần hơn' : !me.auto() ? 'Đã thấy giấy, bấm nút để chụp'
          : done || (me.last && !me.changed) ? 'Đã chụp trang này. Đặt trang khác, hoặc bấm nút' : handy ? 'Bỏ tay ra khỏi tờ giấy, hoặc tự bấm nút' : 'Giữ yên tay…';
      } else {
        since = steady = 0;
        if (++miss > 4) { me.quad = null; trail = []; $('hint').textContent = 'Đưa cả tờ giấy vào khung'; }
        if (me.last && ++gone > 5) me.left = me.changed = true;
      }
      before = now;
      const p = me.auto() && since ? Math.min(1, (performance.now() - since) / HOLD) : 0;
      $('ring').setAttribute('stroke-dasharray', `${p * 100} 100`);
      drawLive(me.quad);
      if (p >= 1 && steady >= 5) { since = steady = 0; await shoot(true); }
    }
    await new Promise(r => setTimeout(r, Math.max(30, 110 - (performance.now() - t0))));
  }
}
function drawLive(q) {
  const v = $('video'), W = v.videoWidth, H = v.videoHeight;
  $('live').setAttribute('viewBox', `0 0 ${W} ${H}`);
  $('liveQ').toggleAttribute('hidden', !q);
  if (q) $('liveQ').setAttribute('points', q.map(p => p[0] * W + ',' + p[1] * H).join(' '));
}

async function shoot(auto) {
  const me = cam, v = $('video');
  if (!me || !me.live || me.shooting || !v.videoWidth) return;
  me.shooting = true;
  try {
    const guess = me.quad; let image = null;
    // Khung hình video đủ nét thì lấy luôn; không đủ thì nhờ máy ảnh chụp ảnh riêng
    if (Math.min(v.videoWidth, v.videoHeight) < 1400 && window.ImageCapture) try {
      const photo = new ImageCapture(me.stream.getVideoTracks()[0]).takePhoto();
      image = await decode(await Promise.race([photo, new Promise((_, no) => setTimeout(() => no(new Error('chậm')), 3000))]));
    } catch { image = null; }
    const own = !image;
    if (own) { image = canvasOf(v.videoWidth, v.videoHeight); image.getContext('2d').drawImage(v, 0, 0); }
    // Soi lại chính tấm vừa chụp: tự chụp mà ảnh không ra tờ giấy thì bỏ, không lưu
    const seen = await look(image, true).catch(() => null);
    if (auto && !(seen && seen.p > SURE && seen.hand < HAND && (!own || gap(seen.corners, guess) < 0.1))) { me.shooting = false; return; }
    $('flash').classList.remove('on'); void $('flash').offsetWidth; $('flash').classList.add('on');
    if (navigator.vibrate) navigator.vibrate(40);
    if (!me.doc) me.doc = await newDoc();
    await addPage(me.doc, image, own ? guess : null);
    me.last = seen && seen.mark || null; me.changed = me.left = false;
    me.n++;
    if (me.live) {
      $('lastImg').src = shrink(image, 160).toDataURL('image/jpeg', 0.7); $('lastN').textContent = me.n;
      $('last').hidden = false; $('lastGap').hidden = true; $('camDone').disabled = false;
    }
  } catch (e) { console.error(e); toast('Chưa chụp được: ' + e.message); }
  me.shooting = false;
}
$('shot').onclick = () => $('camErr').hidden ? shoot(false) : $('sys').click();
$('auto').onclick = e => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', on); localStorage.setItem('tuChup', on ? 1 : 0); };
$('auto').setAttribute('aria-pressed', localStorage.getItem('tuChup') !== '0');
$('camDone').onclick = $('last').onclick = $('camX').onclick = () => go(cam && cam.doc ? '#/doc/' + cam.doc : '#/');
$('sysCam').onclick = () => $('sys').click();

/* ---------- Sửa trang ---------- */
let ed = null, tab = 'light';
async function showEdit(id) {
  let pg = await get('pages', id); const doc = pg && await get('docs', pg.doc);
  if (!doc) return go('#/');
  if (!pg.done) { toast('Đang xử lý trang này…'); await queue; $('toast').hidden = true; pg = await get('pages', id); } // chờ canh góc xong
  const full = await decode(pg.src), c = shrink(full, 2000);
  if (here.id !== id) return;
  const me = ed = { id, doc, pg, src: c, sent: false, dirty: false, zoom: { s: 1, x: 0, y: 0 }, brush: 'erase', alive: true };
  leave = () => {
    me.alive = false;
    if (me.dirty) saveEdit(me).then(() => { pending.add(id); enqueue(() => processPage(id)).then(() => pending.delete(id)); });
  };
  const at = doc.pages.indexOf(id);
  $('edT').textContent = `Trang ${at + 1}/${doc.pages.length}`;
  $('edPrev').disabled = at <= 0; $('edNext').disabled = at >= doc.pages.length - 1;
  $('edPrev').onclick = () => location.replace('#/page/' + doc.pages[at - 1]);
  $('edNext').onclick = () => location.replace('#/page/' + doc.pages[at + 1]);
  $('cropImg').src = urlOf(pg.src);
  $('cv').width = $('cv').height = 1;
  $('edit').hidden = false;
  setTab(tab);
}
const saveEdit = me => patch('pages', me.id, p => { p.corners = me.pg.corners; p.settings = me.pg.settings; p.strokes = me.pg.strokes; p.rev++; });
$('edBack').onclick = $('edDone').onclick = () => go('#/doc/' + ed.doc.id);

function setTab(t) {
  tab = t;
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === t));
  for (const x of ['crop', 'light', 'erase']) $('p-' + x).hidden = x !== t;
  $('crop').hidden = t !== 'crop'; $('stage').hidden = t === 'crop';
  syncPanel();
  if (t === 'crop') drawCrop(); else { layout(); preview(); }
}
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => setTab(b.dataset.tab));

function syncPanel() {
  const s = ed.pg.settings, on = (b, v) => b.setAttribute('aria-pressed', !!v);
  [...$('modes').children].forEach(b => on(b, b.dataset.m === s.mode));
  $('bright').value = $('brightO').value = s.bright; $('contrast').value = $('contrastO').value = s.contrast;
  on($('inkB'), s.ink.blue); on($('inkR'), s.ink.red);
  $('level').value = $('levelO').value = s.ink.level; $('level').disabled = !(s.ink.blue || s.ink.red);
  document.querySelectorAll('[data-brush]').forEach(b => on(b, b.dataset.brush === ed.brush));
  $('sizeO').value = $('size').value; $('undo').disabled = !ed.pg.strokes.length;
  $('erNote').textContent = ed.brush === 'erase' ? 'Tô lên chữ cần xóa (bút đen cũng được). Chụm hai ngón để phóng to.' : 'Tô lên chỗ bị xóa nhầm để lấy lại. Chụm hai ngón để phóng to.';
}
$('modes').append(...MODES.map(([m, name]) => { const b = el('button', { className: 'pill', textContent: name, onclick: () => edit(s => { s.mode = m; }, true) }); b.dataset.m = m; return b; }));

function edit(fn, remember) {
  fn(ed.pg.settings); ed.dirty = true;
  if (remember) { const { mode, bright, contrast } = ed.pg.settings; localStorage.setItem('caiDat', JSON.stringify({ mode, bright, contrast })); }
  syncPanel(); preview();
}
$('bright').oninput = e => edit(s => { s.bright = +e.target.value; }, true);
$('contrast').oninput = e => edit(s => { s.contrast = +e.target.value; }, true);
$('level').oninput = e => edit(s => { s.ink.level = +e.target.value; });
$('inkB').onclick = () => edit(s => { s.ink.blue = !s.ink.blue; });
$('inkR').onclick = () => edit(s => { s.ink.red = !s.ink.red; });
$('size').value = 18; $('size').oninput = () => { $('sizeO').value = $('size').value; };
document.querySelectorAll('[data-brush]').forEach(b => b.onclick = () => { ed.brush = b.dataset.brush; syncPanel(); });
$('undo').onclick = () => { ed.pg.strokes.pop(); ed.dirty = true; syncPanel(); preview(); };

async function applyAll(copy) {
  const from = ed.pg.settings, others = ed.doc.pages.filter(p => p !== ed.id);
  for (const id of others) {
    await patch('pages', id, p => { copy(p.settings, from); p.rev++; });
    pending.add(id); enqueue(() => processPage(id)).then(() => pending.delete(id));
  }
  toast(others.length ? `Đã dùng cho ${others.length} trang còn lại` : 'Tài liệu này chỉ có một trang');
}
$('all').onclick = () => applyAll((to, s) => { to.mode = s.mode; to.bright = s.bright; to.contrast = s.contrast; });
$('inkAll').onclick = () => applyAll((to, s) => { to.ink = { ...s.ink }; });

// Mỗi lúc chỉ xem trước một lần; chỉnh liên tục thì lấy lần cuối
async function preview() {
  const me = ed;
  if (me.running) { me.again = true; return; }
  me.running = true;
  const slow = setTimeout(() => { $('busy').hidden = false; }, 250);
  try {
    do {
      me.again = false;
      const msg = { cmd: 'render', key: me.id, w: me.src.width, h: me.src.height, corners: me.pg.corners, maxSide: VIEW_MAX, settings: me.pg.settings, strokes: me.pg.strokes }, move = [];
      if (!me.sent) { msg.buf = pixels(me.src); move.push(msg.buf); me.sent = true; }
      const r = await viewer(msg, move);
      if (!me.alive) return;
      const first = $('cv').width !== r.w || $('cv').height !== r.h;
      drawResult(r, $('cv')); if (first) layout();
    } while (me.again);
  } catch (e) { console.error(e); if (me.alive) toast('Không xem trước được: ' + e.message); }
  finally { me.running = false; clearTimeout(slow); $('busy').hidden = true; }
}

/* Phóng to, kéo và tô */
function layout(keep) {
  const cv = $('cv'), box = $('stage').getBoundingClientRect(); if (!ed || !box.width || cv.width < 2) return;
  const fit = Math.min((box.width - 20) / cv.width, (box.height - 20) / cv.height), z = ed.zoom;
  if (!keep) Object.assign(z, { s: 1, x: 0, y: 0 });
  z.fit = fit;
  const k = fit * z.s, w = cv.width * k, h = cv.height * k;
  const lim = (v, size, view) => size <= view ? (view - size) / 2 : Math.min(10, Math.max(view - size - 10, v));
  z.left = lim((box.width - w) / 2 + z.x, w, box.width); z.top = lim((box.height - h) / 2 + z.y, h, box.height);
  z.x = z.left - (box.width - w) / 2; z.y = z.top - (box.height - h) / 2;
  cv.style.transform = `translate(${z.left}px,${z.top}px) scale(${k})`;
}
addEventListener('resize', () => { if (here.view === 'page' && ed) { tab === 'crop' ? drawCrop() : layout(true); } });

const fingers = new Map(); let stroke = null, pinch = null;
function toCanvas(e) {
  const b = $('stage').getBoundingClientRect(), z = ed.zoom, k = z.fit * z.s;
  return [(e.clientX - b.left - z.left) / k, (e.clientY - b.top - z.top) / k];
}
function zoomAt(cx, cy, s) {
  const b = $('stage').getBoundingClientRect(), z = ed.zoom, old = z.fit * z.s, px = (cx - b.left - z.left) / old, py = (cy - b.top - z.top) / old;
  z.s = Math.min(8, Math.max(1, s));
  const k = z.fit * z.s;
  z.x = cx - b.left - px * k - (b.width - $('cv').width * k) / 2; z.y = cy - b.top - py * k - (b.height - $('cv').height * k) / 2;
  layout(true);
}
const st = $('stage');
st.onpointerdown = e => {
  if (!ed || !ed.zoom.fit) return;
  st.setPointerCapture(e.pointerId); fingers.set(e.pointerId, e);
  if (fingers.size === 2) {
    if (stroke) { stroke = null; preview(); } // hai ngón là phóng to, bỏ nét vừa chạm
    const [a, b] = [...fingers.values()];
    pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: ed.zoom.s, x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  } else if (fingers.size === 1 && tab === 'erase') {
    stroke = { pts: [toCanvas(e)], r: $('size').value / 2 / ed.zoom.s / ed.zoom.fit };
    dab();
  }
};
st.onpointermove = e => {
  const last = fingers.get(e.pointerId); if (!last) return;
  fingers.set(e.pointerId, e);
  if (fingers.size === 2 && pinch) {
    const [a, b] = [...fingers.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2;
    ed.zoom.x += x - pinch.x; ed.zoom.y += y - pinch.y; pinch.x = x; pinch.y = y; layout(true);
    zoomAt(x, y, pinch.s * d / pinch.d);
  } else if (stroke) { stroke.pts.push(toCanvas(e)); dab(); }
  else if (tab !== 'erase' && !pinch) { ed.zoom.x += e.clientX - last.clientX; ed.zoom.y += e.clientY - last.clientY; layout(true); }
};
st.onpointerup = st.onpointercancel = e => {
  fingers.delete(e.pointerId);
  if (!fingers.size) pinch = null;
  if (!stroke) return;
  const cv = $('cv'), q = ed.pg.corners, m = toSource(q);
  ed.pg.strokes.push({ m: ed.brush, r: stroke.r / Math.max(cv.width, cv.height), p: stroke.pts.flatMap(p => m(p[0] / cv.width, p[1] / cv.height)) });
  stroke = null; ed.dirty = true; syncPanel(); preview();
};
st.onwheel = e => { e.preventDefault(); if (ed) zoomAt(e.clientX, e.clientY, ed.zoom.s * Math.exp(-e.deltaY / 400)); };
function dab() {
  const g = $('cv').getContext('2d'), p = stroke.pts, a = p[Math.max(0, p.length - 2)], b = p[p.length - 1];
  g.strokeStyle = ed.brush === 'erase' ? 'rgba(245,185,10,.55)' : 'rgba(40,140,90,.55)';
  g.lineWidth = stroke.r * 2; g.lineCap = 'round'; g.beginPath(); g.moveTo(...a); g.lineTo(b[0] + 0.01, b[1]); g.stroke();
}
// Đổi vị trí trên trang đã kéo phẳng về ảnh gốc. Tọa độ góc tính theo tỉ lệ nên không cần kích thước ảnh.
function toSource([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3, a = x1 - x2, b = x3 - x2, c = y1 - y2, d = y3 - y2, D = a * d - b * c || 1e-9;
  const g = (sx * d - b * sy) / D, h = (a * sy - sx * c) / D;
  return (u, v) => { const z = g * u + h * v + 1; return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / z, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / z]; };
}

/* Cắt 4 góc */
function drawCrop() {
  const W = ed.src.width, H = ed.src.height, s = $('cropS'), box = s.getBoundingClientRect(), pad = 26;
  // Chừa lề để chạm được góc nằm sát mép ảnh
  const k = Math.min((box.width - pad * 2) / W, (box.height - pad * 2) / H), ox = (box.width - W * k) / 2, oy = (box.height - H * k) / 2;
  Object.assign($('cropImg').style, { left: ox + 'px', top: oy + 'px', width: W * k + 'px', height: H * k + 'px' });
  ed.view = { k, ox, oy, W, H };
  s.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  const pts = ed.pg.corners.map(p => [ox + p[0] * W * k, oy + p[1] * H * k]);
  s.innerHTML = `<polygon class="quad" points="${pts.map(p => p.join()).join(' ')}"/>` + pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="11" fill="#f5b90a" fill-opacity=".9" stroke="#121513" stroke-width="2"/>`).join('');
}
let grab = null;
$('cropS').onpointerdown = e => {
  const b = $('cropS').getBoundingClientRect(), { k, ox, oy, W, H } = ed.view, x = e.clientX - b.left, y = e.clientY - b.top;
  let best = 60; grab = null;
  ed.pg.corners.forEach((p, i) => { const px = ox + p[0] * W * k, py = oy + p[1] * H * k, d = Math.hypot(px - x, py - y); if (d < best) { best = d; grab = { i, dx: px - x, dy: py - y }; } });
  if (grab) { $('cropS').setPointerCapture(e.pointerId); dragCorner(e); }
};
$('cropS').onpointermove = e => { if (grab) dragCorner(e); };
$('cropS').onpointerup = $('cropS').onpointercancel = () => { grab = null; $('loupe').hidden = true; };
function dragCorner(e) {
  const b = $('cropS').getBoundingClientRect(), { k, ox, oy, W, H } = ed.view, cl = v => Math.min(1, Math.max(0, v));
  const p = [cl((e.clientX - b.left + grab.dx - ox) / k / W), cl((e.clientY - b.top + grab.dy - oy) / k / H)];
  const next = ed.pg.corners.map((q, i) => i === grab.i ? p : q);
  // Không cho kéo chéo thành hình nơ
  for (let i = 0; i < 4; i++) { const [a, c, d] = [next[i], next[(i + 1) % 4], next[(i + 2) % 4]]; if ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0]) < 0.002) return; }
  ed.pg.corners = next; ed.dirty = true; drawCrop();
  const lp = $('loupe'), g = lp.getContext('2d'), R = 232, z = 40 / k; lp.hidden = false;
  lp.style.left = p[0] > 0.5 ? '10px' : 'auto'; lp.style.right = p[0] > 0.5 ? 'auto' : '10px';
  g.fillStyle = '#121513'; g.fillRect(0, 0, R, R); g.drawImage(ed.src, p[0] * W - z / 2, p[1] * H - z / 2, z, z, 0, 0, R, R);
  g.strokeStyle = '#f5b90a'; g.lineWidth = 3; g.beginPath(); g.moveTo(R / 2, R / 2 - 26); g.lineTo(R / 2, R / 2 + 26); g.moveTo(R / 2 - 26, R / 2); g.lineTo(R / 2 + 26, R / 2); g.stroke();
}
$('cAuto').onclick = async () => { const me = ed, c = await findCorners(me.src); if (!c) return toast('Không thấy rõ mép giấy, bạn kéo tay giúp nhé'); me.pg.corners = c; me.dirty = true; if (me.alive) drawCrop(); };
$('cFull').onclick = () => { ed.pg.corners = FULL; ed.dirty = true; drawCrop(); };
$('cRot').onclick = () => { const c = ed.pg.corners; ed.pg.corners = [c[3], c[0], c[1], c[2]]; ed.dirty = true; setTab('light'); toast('Đã xoay 90°'); };

/* ---------- PDF ---------- */
function buildPdf(pages, size, title) {
  const enc = new TextEncoder(), parts = [], offs = []; let pos = 0;
  const add = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
  const obj = (n, ...body) => { offs[n] = pos; add(`${n} 0 obj\n`); body.forEach(add); add('\nendobj\n'); };
  const f = n => n.toFixed(2);
  add('%PDF-1.4\n'); add(new Uint8Array([37, 226, 227, 207, 211, 10]));
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Title <FEFF${[...Array(title.length)].map((_, i) => title.charCodeAt(i).toString(16).padStart(4, '0')).join('')}> >>`);
  pages.forEach((p, i) => {
    const n = 4 + i * 3, land = p.w > p.h; let W, H;
    if (size === 'a4') { W = land ? 841.89 : 595.28; H = land ? 595.28 : 841.89; }
    else { const s = 841.89 / Math.max(p.w, p.h); W = p.w * s; H = p.h * s; }
    const s = Math.min(W / p.w, H / p.h), w = p.w * s, h = p.h * s;
    const draw = `q ${f(w)} 0 0 ${f(h)} ${f((W - w) / 2)} ${f((H - h) / 2)} cm /I Do Q`;
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(W)} ${f(H)}] /Resources << /XObject << /I ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpg.length} >>\nstream\n`, p.jpg, '\nendstream');
  });
  const start = pos, count = 4 + pages.length * 3;
  add(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) add(String(offs[n]).padStart(10, '0') + ' 00000 n \n');
  add(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

let pdf = null, pdfRun = 0;
async function makePdf() {
  const run = ++pdfRun; pdf = null; $('pdfSave').disabled = $('pdfShare').disabled = true;
  const say = t => { if (run === pdfRun) $('pdfInfo').textContent = t; };
  try {
    say('Đang ghép PDF…');
    await queue;
    const d = await get('docs', here.id), list = [], light = $('pdfQ').value === 'lo';
    for (const [i, id] of d.pages.entries()) {
      if (run !== pdfRun) return;
      say(`Đang ghép trang ${i + 1}/${d.pages.length}…`);
      let p = await get('pages', id);
      if (!p.out || p.done !== p.rev) { await enqueue(() => processPage(id)); p = await get('pages', id); }
      if (!p.out) throw new Error(`trang ${i + 1} chưa xử lý được`);
      let blob = p.out, w = p.w, h = p.h;
      if (light) { const c = shrink(await decode(blob), 1600); blob = await toJpeg(c, 0.6); w = c.width; h = c.height; }
      list.push({ jpg: new Uint8Array(await blob.arrayBuffer()), w, h });
    }
    if (run !== pdfRun) return;
    pdf = buildPdf(list, $('pdfSize').value, d.name);
    const mb = pdf.size / 1048576;
    say(`${list.length} trang, ${mb < 1 ? Math.ceil(pdf.size / 1024) + ' KB' : mb.toFixed(1).replace('.', ',') + ' MB'}`);
    $('pdfSave').disabled = $('pdfShare').disabled = false;
  } catch (e) { console.error(e); say('Không ghép được PDF: ' + e.message); }
}
const pdfFile = () => new File([pdf], ($('pdfName').value.trim() || 'Tài liệu').replace(/[\\/:*?"<>|\n]+/g, '-').replace(/\.pdf$/i, '') + '.pdf', { type: 'application/pdf' });
$('docPdf').onclick = () => {
  $('pdfName').value = $('docName').value.trim(); $('pdfDlg').showModal();
  $('pdfShare').hidden = !(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] }));
  $('pdfSave').classList.toggle('main', $('pdfShare').hidden);
  makePdf();
};
$('pdfSize').onchange = $('pdfQ').onchange = makePdf;
$('pdfX').onclick = () => $('pdfDlg').close();
$('pdfDlg').onclose = () => { pdfRun++; };
$('pdfSave').onclick = () => {
  const f = pdfFile(), u = URL.createObjectURL(f), a = el('a', { href: u, download: f.name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000);
  $('pdfDlg').close(); toast('Đã tải PDF về máy');
};
$('pdfShare').onclick = async () => {
  try { await navigator.share({ files: [pdfFile()] }); $('pdfDlg').close(); }
  catch (e) { if (e.name !== 'AbortError') toast('Không chia sẻ được, bạn dùng nút Tải về nhé'); }
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// Màn hình đầu tiên được mở ở cuối codes.js, khi mọi thứ đã nạp xong
// Nạp sẵn bộ nhận diện để mở máy ảnh là dùng được ngay
setTimeout(() => finder({ cmd: 'warm' }).catch(() => {}), 800);
