const prefix = "ambupath-app-",
  cache = prefix + "v2";
self.addEventListener("install", (e) =>
  e.waitUntil(
    (async () => {
      const c = await caches.open(cache);
      const doc = await fetch("/", { cache: "reload" });
      const html = await doc.clone().text();
      const deps = Array.from(
        html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g),
        (m) => m[1],
      );
      await c.addAll([
        ...deps,
        "/icon.svg",
        "/app.webmanifest",
        "/icon-192.png",
        "/icon-512.png",
      ]);
      await c.put("/", doc);
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && key !== cache) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (
    e.request.method !== "GET" ||
    u.origin !== location.origin ||
    u.pathname.startsWith("/api/") ||
    u.pathname.startsWith("/ws/")
  )
    return;
  if (u.pathname === "/") {
    e.respondWith(fetch(e.request).catch(() => caches.match("/")));
    return;
  }
  e.respondWith(
    (async () => {
      const prior = await caches.match(e.request);
      if (prior) return prior;
      const response = await fetch(e.request);
      if (
        response.ok &&
        (u.pathname.startsWith("/assets/") || u.pathname === "/map.geojson")
      )
        await (await caches.open(cache)).put(e.request, response.clone());
      return response;
    })(),
  );
});
