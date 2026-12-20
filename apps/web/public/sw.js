const prefix = "ambupath-app-";
const cache = prefix + "v6";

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

self.addEventListener("push", (e) => {
  const data = (() => {
    try {
      return e.data ? e.data.json() : {};
    } catch {
      return { body: e.data ? e.data.text() : "Ambulance approaching ahead." };
    }
  })();
  e.waitUntil(
    self.registration.showNotification(data.title || "AmbuPath Alert", {
      body: data.body || "Plan to give way safely. Follow traffic rules.",
      tag: data.tag || data.leg || "ambupath-alert",
      icon: "/icon-192.png",
      requireInteraction: data.stage === "A2" || data.stage === "A3",
      data: { url: "/?view=driver" },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = e.notification.data?.url || "/?view=driver";
  e.waitUntil(
    self.clients.matchAll({ type: "window" }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});

self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (
    e.request.method !== "GET" ||
    u.origin !== location.origin ||
    u.pathname.startsWith("/api/") ||
    u.pathname.startsWith("/ws/") ||
    u.pathname.startsWith("/webhooks/")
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
