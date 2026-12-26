'use strict';
/* Quét mã và Tạo mã. Dùng chung $, el, icon, go, toast, shrink, pixels, decode, canvasOf, makeWorker của app.js */
let coderW = null;
const coder = (msg, move) => (coderW = coderW || makeWorker('code-worker.js'))(msg, move);

// Mã BIN ngân hàng theo danh sách của VietQR (api.vietqr.io), lấy ngày 27/12/2026
const BANKS = [['970436', 'Vietcombank'], ['970415', 'VietinBank'], ['970418', 'BIDV'], ['970405', 'Agribank'], ['970407', 'Techcombank'], ['970422', 'MB Bank'], ['970416', 'ACB'], ['970432', 'VPBank'], ['970423', 'TPBank'], ['970403', 'Sacombank'], ['970437', 'HDBank'], ['970441', 'VIB'], ['970443', 'SHB'], ['970448', 'OCB'], ['970426', 'MSB'], ['970431', 'Eximbank'], ['970449', 'LPBank'], ['970440', 'SeABank'], ['970428', 'Nam A Bank'], ['970429', 'SCB'],
  ['970425', 'ABBANK'], ['970409', 'Bac A Bank'], ['970438', 'BaoViet Bank'], ['546034', 'CAKE'], ['970444', 'CBBank'], ['422589', 'CIMB'], ['970446', 'Co-opBank'], ['970434', 'Indovina Bank'], ['668888', 'KBank'], ['970452', 'KienLongBank'], ['970462', 'Kookmin Hà Nội'], ['970463', 'Kookmin TP.HCM'], ['970414', 'MBV'], ['971025', 'MoMo'], ['970419', 'NCB'], ['970430', 'PGBank'], ['970412', 'PVcomBank'], ['970400', 'SaigonBank'], ['970424', 'Shinhan Bank'], ['963388', 'Timo'], ['546035', 'Ubank'], ['970454', 'BVBank (Bản Việt)'], ['970427', 'VietABank'], ['970433', 'VietBank'], ['970457', 'Woori'], ['971101', 'ZaloPay']];
const bankName = bin => (BANKS.find(b => b[0] === bin) || [0, 'Ngân hàng mã ' + bin])[1];

/* ---------- VietQR (chuẩn EMV) ---------- */
function crc16(s) {
  let c = 0xffff;
  for (const b of new TextEncoder().encode(s)) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? (c << 1 ^ 0x1021) & 0xffff : c << 1 & 0xffff; }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]/g, '');
function vietqr({ bin, acc, amount, note }) {
  const s = tlv('00', '01') + tlv('01', amount ? '12' : '11')
    + tlv('38', tlv('00', 'A000000727') + tlv('01', tlv('00', bin) + tlv('01', acc)) + tlv('02', 'QRIBFTTA'))
    + tlv('53', '704') + (amount ? tlv('54', String(amount)) : '') + tlv('58', 'VN') + (note ? tlv('62', tlv('08', note)) : '') + '6304';
  return s + crc16(s);
}
function readTlv(s) {
  const o = {};
  for (let i = 0; i < s.length;) { const n = +s.slice(i + 2, i + 4); if (!/^\d{4}/.test(s.slice(i, i + 4)) || i + 4 + n > s.length) return null; o[s.slice(i, i + 2)] = s.slice(i + 4, i + 4 + n); i += 4 + n; }
  return o;
}
function readVietqr(t) {
  if (!/^000201/.test(t) || crc16(t.slice(0, -4)) !== t.slice(-4).toUpperCase()) return null;
  const a = readTlv(t), m = a && a['38'] && readTlv(a['38']), who = m && m['00'] === 'A000000727' && readTlv(m['01'] || '');
  if (!who || !who['00'] || !who['01']) return null;
  const more = a['62'] && readTlv(a['62']);
  return { bin: who['00'], acc: who['01'], amount: +a['54'] || 0, note: more && more['08'] || '', name: a['59'] || '' };
}

/* ---------- Wi-Fi ---------- */
const wifiEsc = s => s.replace(/([\\;,":])/g, '\\$1');
const wifi = ({ ssid, pass, hidden }) => `WIFI:T:${pass ? 'WPA' : 'nopass'};S:${wifiEsc(ssid)};${pass ? `P:${wifiEsc(pass)};` : ''}${hidden ? 'H:true;' : ''};`;
function readWifi(t) {
  if (!/^WIFI:/i.test(t)) return null;
  const o = {}; for (const m of t.slice(5).matchAll(/([A-Z]+):((?:\\.|[^;\\])*);/gi)) o[m[1].toUpperCase()] = m[2].replace(/\\(.)/g, '$1');
  return o.S ? o : null;
}

/* ---------- EAN ---------- */
const eanCheck = d => String((10 - [...d].reduce((s, c, i) => s + c * (i % 2 ? 3 : 1), 0) % 10) % 10);

/* ---------- Hiện kết quả quét ---------- */
const money = n => n.toLocaleString('vi-VN') + ' đ';
function describe(text, format) {
  const v = readVietqr(text); if (v) return { title: 'Mã chuyển khoản', rows: [['Ngân hàng', bankName(v.bin)], ['Số tài khoản', v.acc, 1], v.name && ['Tên trong mã', v.name], ['Số tiền', v.amount ? money(v.amount) : 'Người chuyển tự nhập'], v.note && ['Nội dung', v.note, 1]].filter(Boolean), note: 'Muốn chuyển tiền thì quét mã này bằng app ngân hàng, và xem kỹ tên người nhận trước khi chuyển.' };
  const w = readWifi(text); if (w) return { title: 'Wi-Fi', rows: [['Tên mạng', w.S, 1], ['Mật khẩu', w.P || 'Không có', w.P && 1]], note: 'Chép mật khẩu rồi vào cài đặt Wi-Fi của máy để kết nối.' };
  if (/^https?:\/\/\S+$/i.test(text)) try { const u = new URL(text); return { title: 'Link trang web', rows: [['Trang', u.hostname], ['Địa chỉ đầy đủ', text, 1]], open: [u.href, 'Mở link'], note: 'Chỉ mở khi bạn nhận ra tên trang ở trên.' }; } catch { /* coi như chữ thường */ }
  if (/^tel:[+\d\s().-]+$/i.test(text)) return { title: 'Số điện thoại', rows: [['Số', text.slice(4), 1]], open: [text, 'Gọi'] };
  if (/^(EAN|UPC)/.test(format)) return { title: 'Mã vạch sản phẩm', rows: [['Số mã', text, 1]], open: ['https://www.google.com/search?q=' + encodeURIComponent(text), 'Tìm trên Google'] };
  const matrix = /QR|Matrix|Aztec/i.test(format);
  return { title: matrix ? 'Nội dung mã' : 'Mã vạch', rows: [[matrix ? 'Chữ' : 'Số mã', text, 1]] };
}
async function copy(t) { try { await navigator.clipboard.writeText(t); toast('Đã chép'); } catch { toast('Không chép được, bạn giữ tay vào chữ để chép'); } }
function showResult(r) {
  const d = describe(r.text, r.format);
  $('resT').textContent = d.title;
  $('resB').replaceChildren(...d.rows.map(([k, v, can]) => {
    const row = el('div', { className: 'resrow' }, el('div', {}, el('span', { textContent: k }), el('b', { textContent: v })));
    if (can) row.append(el('button', { className: 'btn', textContent: 'Chép', onclick: () => copy(v) }));
    return row;
  }));
  $('resN').textContent = d.note || ''; $('resN').hidden = !d.note;
  $('resOpen').hidden = !d.open;
  if (d.open) { $('resOpen').textContent = d.open[1]; $('resOpen').href = d.open[0]; }
  $('resDlg').showModal();
}
$('resX').onclick = () => $('resDlg').close();

/* ---------- Màn hình Quét mã ---------- */
function spin(c, a) {
  const o = canvasOf(c.width, c.height), g = o.getContext('2d', { willReadFrequently: true });
  g.translate(c.width / 2, c.height / 2); g.rotate(a); g.drawImage(c, -c.width / 2, -c.height / 2); return o;
}
function unspin([x, y], a, w, h) {
  const X = (x - 0.5) * w, Y = (y - 0.5) * h, s = Math.sin(-a), k = Math.cos(-a);
  return [(X * k - Y * s) / w + 0.5, (X * s + Y * k) / h + 0.5];
}
async function showScan() {
  const v = $('scVideo'), me = { live: true, hold: false }; let track = null;
  $('scan').hidden = false; $('scErr').hidden = true; $('scQ').toggleAttribute('hidden', true); $('scTorch').hidden = true;
  $('scHint').textContent = 'Đang mở máy ảnh…';
  leave = () => { me.live = false; if (me.stream) me.stream.getTracks().forEach(t => t.stop()); v.srcObject = null; };
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('none');
    me.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (!me.live) return me.stream.getTracks().forEach(t => t.stop());
    v.srcObject = me.stream; await v.play();
  } catch (e) {
    if (!me.live) return;
    $('scErrT').textContent = e.name === 'NotAllowedError' ? 'Trang chưa được phép dùng máy ảnh. Hãy cho phép trong cài đặt của trình duyệt, hoặc chọn ảnh có mã.' : 'Không mở được máy ảnh. Bạn vẫn đọc được mã từ ảnh có sẵn.';
    $('scErr').hidden = false; $('scHint').textContent = ''; return;
  }
  track = me.stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  if (caps.torch) {
    let on = false; $('scTorch').hidden = false; $('scTorch').style.color = '';
    $('scTorch').onclick = async () => { try { await track.applyConstraints({ advanced: [{ torch: !on }] }); on = !on; $('scTorch').setAttribute('aria-pressed', on); $('scTorch').style.color = on ? 'var(--amber)' : ''; } catch { toast('Không bật được đèn'); } };
  }
  let last = '', times = 0, shown = '', shownAt = 0, turn = 0;
  const TILT = [0, 0.42, 0, -0.42]; // mã vạch cầm nghiêng thì không đọc được, nên xen kẽ thử xoay khung hình
  while (me.live) {
    const t0 = performance.now();
    if ($('resDlg').open) shownAt = t0;
    if (v.videoWidth && !document.hidden && !$('resDlg').open) {
      const c = shrink({ width: v.videoWidth, height: v.videoHeight, el: v }, 1280), a = TILT[turn], buf = pixels(a ? spin(c, a) : c);
      let list = [];
      try { list = (await coder({ cmd: 'read', buf, w: c.width, h: c.height }, [buf])).map(r => a ? { ...r, quad: r.quad.map(p => unspin(p, a, c.width, c.height)) } : r); if (!list.length) turn = (turn + 1) % 4; $('scHint').textContent = 'Đưa mã QR hoặc mã vạch vào khung hình'; }
      catch (e) { console.warn(e); $('scHint').textContent = 'Chưa tải được bộ đọc mã. Kiểm tra mạng rồi mở lại.'; }
      if (!me.live) return;
      // Nhiều mã cùng lúc thì lấy mã gần giữa khung nhất
      const off = r => Math.hypot(r.quad.reduce((s, p) => s + p[0], 0) / 4 - 0.5, r.quad.reduce((s, p) => s + p[1], 0) / 4 - 0.5);
      const r = list.sort((a, b) => off(a) - off(b))[0];
      $('scQ').toggleAttribute('hidden', !r);
      if (r) {
        $('scLive').setAttribute('viewBox', `0 0 ${v.videoWidth} ${v.videoHeight}`);
        $('scQ').setAttribute('points', r.quad.map(p => p[0] * v.videoWidth + ',' + p[1] * v.videoHeight).join(' '));
        times = r.text === last ? times + 1 : 1; last = r.text;
        if (r.text === shown && performance.now() - shownAt < 1500) shownAt = performance.now(); // mã vừa xem còn trong khung, không bật lại
        else if (times >= (/QR|Matrix|Aztec|PDF/i.test(r.format) ? 1 : 3)) { // mã vạch phải đọc trùng 3 lần cho chắc
          if (navigator.vibrate) navigator.vibrate(60);
          shown = r.text; times = 0; shownAt = performance.now(); showResult(r);
        }
      }
    }
    await new Promise(r => setTimeout(r, Math.max(30, 140 - (performance.now() - t0))));
  }
}
$('goScan').onclick = () => go('#/scan');
$('scX').onclick = () => go('#/');
$('scPick').onclick = $('scPick2').onclick = () => $('scFile').click();
$('scFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const img = await decode(f); let list = [];
    for (const side of [1600, 3200, 800]) { const c = shrink(img, side), buf = pixels(c); list = await coder({ cmd: 'read', photo: true, buf, w: c.width, h: c.height }, [buf]); if (list.length) break; }
    if (list.length) showResult(list[0]); else toast('Không thấy mã nào trong ảnh này');
  } catch (err) { console.error(err); toast('Không đọc được ảnh này'); }
};

/* ---------- Màn hình Tạo mã ---------- */
let kind = 'text', made = null, makeRun = 0;
const KINDS = [['text', 'Link, chữ'], ['bank', 'Chuyển khoản'], ['wifi', 'Wi-Fi'], ['bar', 'Mã vạch']];
$('mkKinds').append(...KINDS.map(([k, n]) => { const b = el('button', { className: 'chip', type: 'button', textContent: n, onclick: () => { kind = k; syncMake(); } }); b.dataset.k = k; return b; }));
$('mkBank').append(...BANKS.map(([b, n]) => el('option', { value: b, textContent: n })));
$('goMake').onclick = () => go('#/make');
$('mkBack').onclick = () => go('#/');

function showMake() {
  try { const s = JSON.parse(localStorage.getItem('nhanTien') || '{}'); if (s.bin && !$('mkAcc').value) { $('mkBank').value = s.bin; $('mkAcc').value = s.acc; $('mkName').value = s.name || ''; } } catch { /* chưa lưu */ }
  $('make').hidden = false; syncMake();
}
function syncMake() {
  for (const b of $('mkKinds').children) b.setAttribute('aria-pressed', b.dataset.k === kind);
  for (const [k] of KINDS) $('mk-' + k).hidden = k !== kind;
  drawMake();
}

// Trả về { text, format, lines } hoặc { ask: lời nhắc } khi còn thiếu
function wanted() {
  const val = id => $(id).value.trim();
  if (kind === 'text') {
    let t = val('mkText'); if (!t) return { ask: 'Nhập link hoặc chữ để tạo mã.' };
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}([/?#]\S*)?$/i.test(t)) t = 'https://' + t;
    if (new TextEncoder().encode(t).length > 1200) return { ask: 'Nội dung dài quá, mã sẽ khó quét. Hãy rút ngắn lại.' };
    return { text: t, format: 'QRCode', lines: [val('mkCap')] };
  }
  if (kind === 'bank') {
    const acc = val('mkAcc').replace(/[\s.-]/g, ''), amount = +$('mkAmt').value.replace(/\D/g, ''), note = plain(val('mkNote')).slice(0, 50).trim();
    if (!acc) return { ask: 'Nhập số tài khoản nhận tiền.' };
    if (!/^[a-z0-9]{4,19}$/i.test(acc)) return { ask: 'Số tài khoản chỉ gồm chữ và số, từ 4 đến 19 ký tự.' };
    localStorage.setItem('nhanTien', JSON.stringify({ bin: $('mkBank').value, acc, name: val('mkName') }));
    return { text: vietqr({ bin: $('mkBank').value, acc, amount, note }), format: 'QRCode', lines: [val('mkName'), bankName($('mkBank').value) + '  ' + acc, amount ? money(amount) : '', note] };
  }
  if (kind === 'wifi') {
    const ssid = $('mkSsid').value, pass = $('mkPass').value;
    if (!ssid.trim()) return { ask: 'Nhập tên Wi-Fi, đúng cả chữ hoa chữ thường.' };
    if (pass && pass.length < 8) return { ask: 'Mật khẩu Wi-Fi có ít nhất 8 ký tự. Để trống nếu mạng không có mật khẩu.' };
    return { text: wifi({ ssid, pass, hidden: $('mkHid').checked }), format: 'QRCode', lines: ['Wi-Fi: ' + ssid, pass && $('mkShow').checked ? 'Mật khẩu: ' + pass : ''] };
  }
  const t = val('mkBar'), cap = val('mkBarCap');
  if (!t) return { ask: 'Nhập số mã của sản phẩm.' };
  if ($('mkBarF').value === 'EAN13') {
    if (!/^\d{12,13}$/.test(t)) return { ask: 'EAN-13 cần 12 số (app tự thêm số cuối) hoặc đủ 13 số.' };
    const full = t.slice(0, 12) + eanCheck(t.slice(0, 12));
    if (t.length === 13 && t !== full) return { ask: `Số cuối không khớp. Với 12 số đầu này, số cuối phải là ${full[12]}.` };
    return { text: full, format: 'EAN13', lines: [cap], digits: full };
  }
  if (!/^[\x20-\x7e]{1,40}$/.test(t)) return { ask: 'Code 128 chỉ nhận chữ không dấu, số và ký hiệu, tối đa 40 ký tự.' };
  return { text: t, format: 'Code128', lines: [cap], digits: t };
}

async function drawMake() {
  const run = ++makeRun, w = wanted(); made = null;
  const off = msg => { $('mkMsg').textContent = msg; $('mkMsg').hidden = false; $('mkCv').hidden = true; $('mkSave').disabled = $('mkShare').disabled = true; };
  if (w.ask) return off(w.ask);
  let r;
  try { r = await coder({ cmd: 'write', text: w.text, format: w.format }); } catch (e) { console.error(e); if (run === makeRun) off('Không tạo được mã này: ' + e.message); return; }
  if (run !== makeRun) return;
  const c = paint(r, w);
  $('mkCv').width = c.width; $('mkCv').height = c.height; $('mkCv').getContext('2d').drawImage(c, 0, 0);
  $('mkCv').hidden = false; $('mkMsg').hidden = true; $('mkSave').disabled = $('mkShare').disabled = false;
  made = { canvas: c, name: { text: 'ma-qr', bank: 'qr-chuyen-khoan', wifi: 'qr-wifi', bar: 'ma-vach-' + (w.digits || '').replace(/[^\w-]+/g, '-') }[kind] };
}

// Vẽ mã nét, có lề trắng đủ rộng để máy nào cũng quét được, kèm chữ bên dưới
function paint(r, w) {
  const bar = w.format !== 'QRCode', quiet = bar ? 11 : 4;
  const u = Math.max(bar ? 3 : 6, Math.floor((bar ? 1100 : 1000) / (r.w + quiet * 2))), W = (r.w + quiet * 2) * u, barH = Math.round(W * 0.32);
  const m = document.createElement('canvas').getContext('2d'), font = (s, b) => `${b ? '700 ' : ''}${s}px system-ui,"Segoe UI",Roboto,sans-serif`;
  const rows = [];
  const wrap = (t, size, bold) => {
    m.font = font(size, bold); let line = '';
    for (const word of t.split(/\s+/)) {
      let part = line ? line + ' ' + word : word;
      if (m.measureText(part).width <= W - 60) { line = part; continue; }
      if (line) rows.push([line, size, bold]);
      line = word; while (m.measureText(line).width > W - 60) { let n = line.length; while (n > 1 && m.measureText(line.slice(0, n)).width > W - 60) n--; rows.push([line.slice(0, n), size, bold]); line = line.slice(n); }
    }
    if (line) rows.push([line, size, bold]);
  };
  if (w.digits) wrap(w.digits, 58, false);
  w.lines.filter(Boolean).forEach((t, i) => wrap(t, i ? 44 : 52, !i));
  const top = quiet * u, codeH = bar ? barH : r.h * u, H = top + codeH + (rows.length ? 24 + rows.reduce((s, x) => s + x[1] * 1.35, 0) : 0) + (rows.length ? 36 : top);
  const c = canvasOf(W, Math.round(H)), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  for (let y = 0; y < (bar ? 1 : r.h); y++) for (let x = 0; x < r.w; x++) if (r.data[y * r.w + x] < 128) g.fillRect((x + quiet) * u, top + (bar ? 0 : y * u), u, bar ? barH : u);
  g.textAlign = 'center'; let y = top + codeH + 24;
  for (const [t, s, b] of rows) { g.font = font(s, b); g.fillText(t, W / 2, y + s); y += s * 1.35; }
  return c;
}
$('mkForm').oninput = e => {
  if (e.target === $('mkAmt')) { const n = +e.target.value.replace(/\D/g, '').slice(0, 12); e.target.value = n ? n.toLocaleString('vi-VN') : ''; }
  drawMake();
};
$('mkForm').onsubmit = e => { e.preventDefault(); if (document.activeElement) document.activeElement.blur(); };
const madeFile = async () => new File([await new Promise(ok => made.canvas.toBlob(ok, 'image/png'))], made.name + '.png', { type: 'image/png' });
$('mkSave').onclick = async () => {
  const f = await madeFile(), u = URL.createObjectURL(f), a = el('a', { href: u, download: f.name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); toast('Đã tải ảnh mã về máy');
};
$('mkShare').hidden = !(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.png', { type: 'image/png' })] }));
$('mkShare').onclick = async () => { try { await navigator.share({ files: [await madeFile()] }); } catch (e) { if (e.name !== 'AbortError') toast('Không chia sẻ được, bạn dùng nút Tải ảnh nhé'); } };

route();
