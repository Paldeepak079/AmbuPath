import { call, signin, signinFull } from "./journey.ts";
import { strict as assert } from "node:assert";
import { Client } from "pg";
import { createClient } from "redis";
import { createHmac } from "node:crypto";
import { hash, position, length } from "../packages/core/src/geo.ts";
import { type Trip } from "../packages/protocol/src/index.ts";
import { setTimeout as sleep } from "node:timers/promises";

const host = process.env.BASE_URL || "http://127.0.0.1:4173";
const adminSession = await signinFull("admin");
const token = adminSession.token;
const supervisor = await signin("supervisor");
const auditor = await signin("audit");

// RBAC & bounds checks
await call("/audit", supervisor, undefined, "GET", 403);
await call("/sim/runs", supervisor, {}, "POST", 403);
await call("/sim/runs", auditor, {}, "POST", 403);
await call("/anomalies", auditor, undefined, "GET", 200);
const metricsRes = await fetch(host + "/api/v1/metrics", {
  headers: { Authorization: "Bearer " + auditor },
});
assert.equal(metricsRes.status, 200);
assert.ok((await metricsRes.text()).includes("ambupath_active_incidents"));
await call(
  "/config/corridor",
  token,
  { lead: 0, action: 1, extent: 1, version: 1 },
  "PUT",
  400,
);
const before = await call("/audit/verify", auditor);
assert.equal(before.valid, true);

// Refresh-token rotation + reuse detection
if (adminSession.refresh_token) {
  const rotated = await call("/auth/refresh", "", {
    refresh_token: adminSession.refresh_token,
  });
  assert.ok(rotated.refresh_token && rotated.token);
  await call(
    "/auth/refresh",
    "",
    { refresh_token: adminSession.refresh_token },
    "POST",
    401,
  );
}

// Re-login after reuse test revoked the family
const adminToken = await signin("admin");
const attempt = await call("/sim/runs", adminToken, { scenario: 1 });
await call(
  "/sim/runs/" + attempt.id + "/control",
  supervisor,
  { action: "pause" },
  "POST",
  403,
);
await call("/sim/runs/" + attempt.id + "/control", adminToken, {
  action: "reset",
});

// HMAC webhook negative test
const badHook = await fetch(host + "/webhooks/sms/inbound", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-AmbuPath-Timestamp": String(Date.now()),
    "X-AmbuPath-Signature": "00".repeat(32),
  },
  body: JSON.stringify({ message: "ACK 1234", gateway: "AGGREGATOR" }),
});
assert.equal(badHook.status, 401);

if (process.env.SMS_WEBHOOK_SECRET) {
  const body = JSON.stringify({ message: "ACK 0000", gateway: "AGGREGATOR" });
  const ts = String(Date.now());
  const sig = createHmac("sha256", process.env.SMS_WEBHOOK_SECRET)
    .update(`${ts}.${body}`)
    .digest("hex");
  const signedHook = await fetch(host + "/webhooks/sms/inbound", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-AmbuPath-Timestamp": ts,
      "X-AmbuPath-Signature": sig,
    },
    body,
  });
  assert.equal(signedHook.status, 404); // valid HMAC, unknown code
}

// Malformed Origin header must return 403 (not 500)
const badOrigin = await fetch(host + "/api/v1/health", {
  headers: { Origin: "not-a-valid-url" },
});
assert.equal(badOrigin.status, 403);

const db = new Client({
  host: "127.0.0.1",
  port: Number(process.env.PGPORT || 55432),
  user: process.env.PGUSER || "ambupath",
  password: process.env.PGPASSWORD || "ambupath_local",
  database: process.env.PGDATABASE || "ambupath",
});
const redis = createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:56379",
});
await db.connect();
await redis.connect();

const civil = await call("/civilians/register", "", {
  alerts: true,
  voice: false,
  location: true,
  language: "en",
});
const subscription = {
  endpoint: "https://push.example.invalid/ambupath-test",
  expirationTime: null,
  keys: { p256dh: "synthetic-public-key", auth: "synthetic-auth" },
};
const registerPush = "/civilians/me/push-subscription";
await call(registerPush, "", subscription, "POST", 401);
await call(registerPush, adminToken, subscription, "POST", 403);
await call(registerPush, civil.token, subscription);
const stored = await db.query(
  "SELECT push_endpoint_enc FROM civilian_devices WHERE id=$1",
  [civil.me.id],
);
const encrypted = stored.rows[0].push_endpoint_enc;
assert.ok(Buffer.isBuffer(encrypted) && encrypted.length > 0);
assert.equal(encrypted.includes(subscription.endpoint), false);
assert.equal((await call("/civilians/me/data", civil.token)).push_enabled, true);
const pidKey = "pid:" + civil.me.id;
const sim = await call("/sim/runs", adminToken, { scenario: 7, seed: 22 });
const ws = new WebSocket(host.replace(/^http/, "ws") + "/ws/v1");
const send = (obj: object) => ws.send(JSON.stringify(obj));
const waitFor = async (fn: () => Promise<unknown>, s = 15) => {
  for (let i = 0; i < s * 4; i++) {
    if (await fn()) return;
    await sleep(250);
  }
  throw Error("Timed out");
};
let snapshot = false;
let closedDuringConsent = false;
ws.addEventListener("open", () => send({ type: "auth", token: civil.token }));
ws.addEventListener("message", (raw) => {
  if (JSON.parse(raw.data).type === "snapshot") snapshot = true;
});
ws.addEventListener("close", () => {
  closedDuringConsent = true;
});
const heartbeat = setInterval(() => {
  if (ws.readyState === 1) send({ type: "ping" });
}, 3500);
try {
  await waitFor(async () => snapshot);
  send({ type: "drive", mode: "gps" });
  await sleep(500);
  const sample = async (point: [number, number]) => {
    send({ type: "civ.subscribe", gh5: hash(point, 5) });
    await sleep(250);
    send({
      type: "presence.update",
      payload: { point, speed: 2, heading: 20, accuracy: 4, ts: Date.now() },
    });
    await sleep(900);
  };
  await sample([0, 0]);
  assert.equal(await redis.exists(pidKey), 0);
  const trip = async () =>
    (await call("/incidents/" + sim.id, adminToken)) as Trip;
  await waitFor(async () => (await trip()).phase === "EN_ROUTE_SCENE");
  const t = await trip();
  const p = position(t.route, Math.min(length(t.route) - 200, t.s + 900));
  await sample(p);
  const pid = await redis.get(pidKey);
  assert.ok(pid);
  const ttl = await redis.ttl("presence:" + pid);
  assert.ok(ttl > 0 && ttl <= 20);
  const own = await call("/civilians/me/data", civil.token);
  assert.ok(own.scopes.includes("location"));
  // Consent update must purge presence WITHOUT forcibly dropping the WebSocket.
  closedDuringConsent = false;
  await call(
    "/civilians/me/consent",
    civil.token,
    { alerts: false, voice: false, location: false, language: "hi" },
    "PUT",
  );
  await sleep(300);
  assert.equal(closedDuringConsent, false);
  assert.equal(await redis.exists("presence:" + pid), 0);

  // Privacy schema check: no durable coordinate columns on civilian/alert tables
  const tables = await db.query(
    "SELECT table_name,column_name FROM information_schema.columns WHERE table_name IN ('civilian_devices','consents','alert_events','alert_receipts') AND column_name IN ('lat','lon','geom','coordinates','location')",
  );
  assert.equal(tables.rows.length, 0);

  await waitFor(async () => {
    const a = await trip();
    return a.degraded && a.sms > 0;
  });
  await waitFor(async () => !(await trip()).degraded);
  const sms = await db.query(
    "SELECT signature_valid, gateway FROM sms_messages ORDER BY received_at DESC LIMIT 1",
  );
  assert.equal(sms.rows[0].signature_valid, true);
  assert.equal(sms.rows[0].gateway, "SIMULATED");

  // Delete civilian data -> 204 and token revoked
  await call("/civilians/me", civil.token, undefined, "DELETE", 204);
  await call("/civilians/me/data", civil.token, undefined, "GET", 401);
  assert.equal(
    (
      await db.query("SELECT 1 FROM civilian_devices WHERE id=$1", [
        civil.me.id,
      ])
    ).rowCount,
    0,
  );
  console.log(
    "Passed · RBAC, refresh rotation/reuse, HMAC webhook, origin check, hot-cell gating, TTL, consent WS persistence, erasure, SMS, recovery",
  );
} finally {
  clearInterval(heartbeat);
  ws.close();
  await call("/sim/runs/" + sim.id + "/control", adminToken, {
    action: "reset",
  });
  await redis.quit();
  await db.end();
}
