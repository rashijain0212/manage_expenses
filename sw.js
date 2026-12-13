// MoneySpace service worker. Caches only the public app shell so the app
// opens quickly and can show its own offline message. It never touches Google
// requests, so no token, API response or financial data is ever cached.

const CACHE = "moneyspace-shell-v38";
const SHELL = [
  "./", "./index.html", "./styles.css?v=38", "./app.mjs?v=38", "./manifest.webmanifest",
  "./src/analytics.mjs", "./src/auth.mjs", "./src/calc.mjs", "./src/benefits.mjs", "./src/dates.mjs", "./src/datastore.mjs", "./src/drive.mjs", "./src/drivedata.mjs", "./src/drivetest.mjs", "./src/flags.mjs",
  "./src/labels.mjs",
  "./src/merchants.mjs",
  "./src/accountnames.mjs", "./src/importer.mjs", "./src/money.mjs",
  "./src/planner.mjs", "./src/refresh.mjs", "./src/sample.mjs", "./src/schema.mjs", "./src/sheets.mjs",
  "./src/ledger.mjs", "./src/ui/html.mjs", "./src/ui/views.mjs", "./src/vault.mjs", "./src/vaultrecords.mjs", "./src/vaultimport.mjs", "./src/vaultapp.mjs", "./src/vaultcrypto.mjs", "./src/vaultstore.mjs",
  "./src/ui/pages/shared.mjs", "./src/ui/pages/home.mjs", "./src/ui/pages/spending.mjs", "./src/ui/pages/accounts.mjs", "./src/ui/pages/credit.mjs", "./src/ui/pages/vault.mjs", "./src/ui/pages/settings.mjs", "./src/ui/pages/signin.mjs",
  "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("moneyspace-shell-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // Same-origin GETs for shell files only. Everything else goes straight to the network.
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Always revalidate with the server, so a new release is picked up on the
      // next open. The cache is only an offline fallback.
      const fresh = await fetch(request, { cache: "no-cache" });
      if (fresh.ok && SHELL.some((path) => new URL(path, self.registration.scope).href === request.url)) cache.put(request, fresh.clone());
      return fresh;
    } catch {
      return (await cache.match(request)) ?? (request.mode === "navigate" ? await cache.match("./index.html") : Response.error());
    }
  })());
});
