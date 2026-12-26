// Có mạng thì lấy bản mới, mất mạng thì dùng bản đã lưu. Bộ AI nặng và không đổi nên lưu rồi dùng luôn.
const CACHE = 'quet-tai-lieu';
const AI = ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'doccornernet_lean.ort', 'zxing.js', 'zxing_full.wasm'];
const FILES = ['./', 'index.html', 'app.js', 'engine.js', 'codes.js', 'code-worker.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', ...AI];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const fresh = () => fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  });
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  e.respondWith(AI.includes(url.pathname.split('/').pop())
    ? saved().then(r => r || fresh())
    : fresh().catch(async () => await saved() || Response.error()));
});
