/* Training app service worker. Scope: /apps2/gym/ */
const C = "training-v10", TILES = "training-tiles", LIBS = "training-libs";
const FILES = ["./", "index.html", "app.js", "program.json", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png",
   "img/cable_curl.webp", "img/cable_row.webp", "img/chinup.webp", "img/db_bench.webp", "img/db_curl.webp", "img/db_shoulder.webp", "img/hack_squat.webp", "img/hammer_curl.webp", "img/incline_db.webp", "img/lateral.webp", "img/leg_curl.webp", "img/machine_shoulder.webp", "img/seated_leg_curl.webp"];
self.addEventListener("install", e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("training-") && x !== C && x !== TILES && x !== LIBS).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
async function trimTiles() { try { const c = await caches.open(TILES), k = await c.keys(); if (k.length > 600) for (const r of k.slice(0, k.length - 600)) await c.delete(r); } catch (e) {} }
self.addEventListener("fetch", e => {
  const r = e.request; if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.hostname === "api.github.com") return; // sync: never cache
  if (u.hostname === "tile.openstreetmap.org") {
    e.respondWith(caches.open(TILES).then(c => c.match(r).then(hit => hit || fetch(r).then(res => { if (res && (res.ok || res.type === "opaque")) { c.put(r, res.clone()); trimTiles(); } return res; }).catch(() => hit || Response.error()))));
    return;
  }
  if (u.origin !== location.origin) {
    if (/^(unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(u.hostname))
      e.respondWith(caches.open(LIBS).then(c => c.match(r).then(hit => hit || fetch(r).then(res => { if (res && (res.ok || res.type === "opaque")) c.put(r, res.clone()); return res; }))));
    return;
  }
  if (!u.pathname.includes("/gym/")) return;
  if (r.mode === "navigate" || u.pathname.endsWith(".json")) {
    const key = r.mode === "navigate" ? "index.html" : u.pathname.split("/").pop();
    e.respondWith(fetch(r, { cache: "no-store" }).then(res => { if (res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(key, cp)); } return res; })
      .catch(() => caches.open(C).then(c => c.match(key, { ignoreSearch: true })).then(h => h || caches.match("./"))));
    return;
  }
  e.respondWith(caches.match(r, { ignoreSearch: true }).then(hit => { const net = fetch(r).then(res => { if (res && res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); } return res; }).catch(() => hit); return hit || net; }));
});
