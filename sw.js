// Guarito: sempre busca a versão mais nova na internet; sem internet, abre a última cópia guardada.
const CACHE = "guarito-v1";
const BASE = ["./", "index.html", "fonts.css", "manifest.webmanifest", "icones/icone-192.png",
  "fonts/QGYvz_MVcBeNP4NJtEtqUYLknw.woff2", "fonts/QGYvz_MVcBeNP4NJuktqUYLkn8BJ.woff2"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  if (/\.apk$/i.test(new URL(req.url).pathname)) return;            // o instalador não entra na cópia guardada
  if (req.headers.has("range")) return;                                // a conferência de versão nova lê só o começo da página
  e.respondWith(
    fetch(req, { cache: "no-cache" }).then(res => {
      if (res.ok) { const copia = res.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || (req.mode === "navigate" ? caches.match("index.html") : Response.error())))
  );
});
