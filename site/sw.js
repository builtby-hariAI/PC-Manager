/* Built by Hari - MIT License. Caches the page shell so the site works offline once loaded. */
var C = 'bbh-site-v3';
var FILES = ['./', 'index.html', 'pc-manager.html', 'hariai.html', 'style.css', 'app.js', 'favicon.svg', 'icons/pc-manager/favicon.svg', 'icons/hariai/favicon.svg', 'fonts/inter-latin-400.woff2', 'fonts/inter-latin-500.woff2', 'fonts/inter-latin-600.woff2', 'fonts/inter-latin-700.woff2'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(C).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== C; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(function (r) {
    var cp = r.clone();
    caches.open(C).then(function (c) { c.put(e.request, cp); });
    return r;
  }).catch(function () { return caches.match(e.request, { ignoreSearch: true }); }));
});
