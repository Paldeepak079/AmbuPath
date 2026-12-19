/**
 * Live WebSocket + HTTP load check against a running AmbuPath server.
 * Usage: BASE_URL=http://127.0.0.1:4173 CLIENTS=25 DURATION_MS=10000 pnpm exec tsx tests/load.ts
 */
import { performance } from "node:perf_hooks";

const host = process.env.BASE_URL || "http://127.0.0.1:4173";
const clients = Number(process.env.CLIENTS || 20);
const durationMs = Number(process.env.DURATION_MS || 8000);

async function registerClient() {
  const r = await fetch(host + "/api/v1/civilians/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      alerts: true,
      voice: false,
      location: false,
      language: "en",
    }),
  });
  if (!r.ok) throw new Error(`Register failed: ${r.status}`);
  return r.json() as Promise<{ token: string }>;
}

const lat: number[] = [];
const sessions = await Promise.all(
  Array.from({ length: clients }, () => registerClient()),
);

const sockets = sessions.map((s) => {
  const ws = new WebSocket(host.replace(/^http/, "ws") + "/ws/v1");
  let pingAt = 0;
  ws.addEventListener("open", () =>
    ws.send(JSON.stringify({ type: "auth", token: s.token })),
  );
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.type === "pong" && pingAt) {
      lat.push(performance.now() - pingAt);
      pingAt = 0;
    }
  });
  const iv = setInterval(() => {
    if (ws.readyState === 1) {
      pingAt = performance.now();
      ws.send(JSON.stringify({ type: "ping" }));
    }
  }, 2000);
  return { ws, iv };
});

await new Promise((r) => setTimeout(r, durationMs));
for (const { ws, iv } of sockets) {
  clearInterval(iv);
  ws.close();
}
await Promise.all(
  sessions.map((s) =>
    fetch(host + "/api/v1/civilians/me", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + s.token },
    }),
  ),
);

lat.sort((a, b) => a - b);
const p50 = lat[Math.floor(lat.length * 0.5)] ?? 0;
const p95 = lat[Math.ceil(lat.length * 0.95) - 1] ?? 0;
console.log({
  clients,
  durationMs,
  samples: lat.length,
  p50ms: +p50.toFixed(2),
  p95ms: +p95.toFixed(2),
});
