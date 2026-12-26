/* Đọc và tạo mã bằng zxing-wasm 3.1.9, chạy trên máy, không gửi gì đi đâu. */
'use strict';
importScripts('zxing.js');
ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => new URL(f, self.location.href).href } });

const FORMATS = ['QRCode', 'MicroQRCode', 'DataMatrix', 'Aztec', 'PDF417', 'EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'Code93', 'ITF', 'Codabar'];

self.onmessage = async e => {
  const m = e.data;
  try {
    let res = null;
    if (m.cmd === 'read') {
      const found = await ZXingWASM.readBarcodes(new ImageData(new Uint8ClampedArray(m.buf), m.w, m.h),
        { formats: FORMATS, tryHarder: true, tryRotate: true, tryInvert: !!m.photo, tryDownscale: true, maxNumberOfSymbols: 8 });
      res = found.filter(r => r.isValid && r.text).map(r => {
        const p = r.position;
        return { text: r.text, format: r.format, quad: [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map(c => [c.x / m.w, c.y / m.h]) };
      });
    } else if (m.cmd === 'write') {
      const r = await ZXingWASM.writeBarcode(m.text, { format: m.format, scale: 1, addQuietZones: false, addHRT: false, options: m.format === 'QRCode' ? 'ecLevel=M' : '' });
      if (r.error || !r.symbol) throw new Error(r.error || 'Không tạo được mã');
      res = { w: r.symbol.width, h: r.symbol.height, data: new Uint8Array(r.symbol.data) };
    }
    self.postMessage({ id: m.id, res });
  } catch (err) { self.postMessage({ id: m.id, err: String(err && err.message || err) }); }
};
