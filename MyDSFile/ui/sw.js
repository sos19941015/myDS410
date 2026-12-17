const CACHE = "mydsfile-v3";
const STATIC_ASSETS = [
  "./libheif-bundle.js",
  "./qrcode.js",
  "./images/icon_192.png",
  "./images/icon_512.png"
];
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.concat(STATIC_ASSETS)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith("/webapi/") || url.pathname.startsWith("/webman/login.cgi") || url.pathname.startsWith("/webman/logout.cgi")) {
    return;
  }
  if (e.request.method !== "GET") return;

  // Heavy immutable assets: cache-first
  if (url.pathname.endsWith("libheif-bundle.js") || url.pathname.includes("/images/icon_")) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
    return;
  }

  // App shell (HTML/JS/CSS): network-first with cache fallback so SPK upgrades apply immediately
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
