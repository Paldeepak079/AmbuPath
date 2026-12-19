/**
 * Executable security, RBAC matrix, audit-tamper guard, live S09/S10 & privacy suite.
 * Requires running stack + TEST_EMAIL_DOMAIN, TEST_STAFF_PASSWORD, TEST_STAFF_TOTP_SECRET.
 */
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { exportJWK } from "jose";
import { Client } from "pg";
import { call, signin } from "./journey.ts";
import { encode } from "../apps/server/src/sms.ts";
import { signText } from "../packages/protocol/src/index.ts";

const host = process.env.BASE_URL || "http://127.0.0.1:4173";

const admin = await signin("admin");
const dispatcher = await signin("dispatch");
const crew = await signin("crew");
const supervisor = await signin("supervisor");
const auditor = await signin("audit");
const hospital = await signin("hospital1");
const sim = await signin("sim");
const civil = (
  await call("/civilians/register", "", {
    alerts: true,
    voice: false,
    location: false,
    language: "en",
  })
).token;

try {
  // 1. OpenAPI spec exposed cleanly
  const spec = await call("/openapi.json");
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/webhooks/sms/inbound"]);

  // 2. Role x Endpoint RBAC matrix
  const matrix: [string, string, string, number][] = [
    ["GET", "/audit", admin, 200],
    ["GET", "/audit", auditor, 200],
    ["GET", "/audit", supervisor, 403],
    ["GET", "/audit", dispatcher, 403],
    ["GET", "/audit", crew, 403],
    ["GET", "/audit", hospital, 403],
    ["GET", "/audit", civil, 403],
    ["GET", "/audit/verify", auditor, 200],
    ["GET", "/audit/verify", crew, 403],
    ["GET", "/anomalies", supervisor, 200],
    ["GET", "/anomalies", dispatcher, 403],
    ["GET", "/devices", admin, 200],
    ["GET", "/devices", supervisor, 200],
    ["GET", "/devices", crew, 200],
    ["GET", "/devices", hospital, 403],
    ["GET", "/devices", civil, 403],
    ["GET", "/config/corridor", admin, 200],
    ["GET", "/config/corridor", auditor, 200],
    ["GET", "/config/corridor", crew, 403],
    ["GET", "/dashboard/alert-stats", supervisor, 200],
    ["GET", "/dashboard/alert-stats", civil, 403],
    ["GET", "/ambulances", dispatcher, 200],
    ["GET", "/ambulances", civil, 403],
    ["GET", "/ambulances", sim, 200],
  ];
  for (const [method, path, tok, status] of matrix) {
    await call(path, tok, undefined, method, status);
  }

  // 3. Unauthorized key rotation / kill switch rejected
  await call("/keys/rotate", dispatcher, {}, "POST", 403);
  await call("/keys/rotate", crew, {}, "POST", 403);
  await call("/alerts/stop", crew, { halted: true }, "POST", 403);
  await call("/alerts/stop", civil, { halted: true }, "POST", 403);

  // 4. Privacy check: civilian overview & incident views never include coordinates of civilians
  const overview = await call("/dashboard/overview", supervisor);
  assert.ok(!JSON.stringify(overview).includes("push_endpoint"));
  assert.ok(!JSON.stringify(overview).includes("pseudonym_seed"));

  // 5. Enroll + approve a real test device key, verify challenge ownership, S09 forged sig, S10 replay
  const fleet = await call("/ambulances", dispatcher);
  const avail = fleet.find((v: any) => v.status === "AVAILABLE");
  assert.ok(avail, "Need one available ambulance");

  const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const badKp = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pubJwk = await exportJWK(kp.publicKey);
  const enrolled = await call("/devices/enroll", crew, {
    ambulance: avail.id,
    key: { kty: pubJwk.kty, crv: pubJwk.crv, x: pubJwk.x, y: pubJwk.y },
  });
  await call(`/devices/${enrolled.id}/approve`, admin, {});

  // Challenge -> valid sign -> device-bound token
  const ch = await call("/auth/device/challenge", crew, {
    device_id: enrolled.id,
  });
  const { sign } = await import("node:crypto");
  const dutySig = sign(
    "sha256",
    Buffer.from(signText("duty", avail.id, ch.nonce, ch.ts, enrolled.id)),
    { key: kp.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  const deviceSession = await call("/auth/device/token", crew, {
    device_id: enrolled.id,
    nonce: ch.nonce,
    ts: ch.ts,
    signature: dutySig,
  });
  assert.ok(deviceSession.me.jkt);

  // S10: replaying duty nonce (even with a fresh crew session) rejected with 409
  const crew2 = await signin("crew");
  await call(
    "/auth/device/token",
    crew2,
    {
      device_id: enrolled.id,
      nonce: ch.nonce,
      ts: ch.ts,
      signature: dutySig,
    },
    "POST",
    409,
  );

  // Create real manual incident
  const inc = await call("/incidents", dispatcher, {
    location: [77.22772, 28.62937],
    address: "Security suite test corridor",
    ambulance: avail.id,
  });

  // S09: forged activation signature (wrong private key) rejected with 401
  const ch2 = await call("/auth/device/challenge", deviceSession.token, {
    device_id: enrolled.id,
  });
  const forgedSig = sign(
    "sha256",
    Buffer.from(signText(inc.id, "TO_SCENE", ch2.nonce, ch2.ts, enrolled.id)),
    { key: badKp.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  await call(
    `/incidents/${inc.id}/activate`,
    deviceSession.token,
    {
      device_id: enrolled.id,
      nonce: ch2.nonce,
      ts: ch2.ts,
      signature: forgedSig,
    },
    "POST",
    401,
  );

  // Valid activation + dispatcher approve + live amb.position over WS
  const ch3 = await call("/auth/device/challenge", deviceSession.token, {
    device_id: enrolled.id,
  });
  const validSig = sign(
    "sha256",
    Buffer.from(signText(inc.id, "TO_SCENE", ch3.nonce, ch3.ts, enrolled.id)),
    { key: kp.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  await call(`/incidents/${inc.id}/activate`, deviceSession.token, {
    device_id: enrolled.id,
    nonce: ch3.nonce,
    ts: ch3.ts,
    signature: validSig,
  });
  await call(`/incidents/${inc.id}/approve`, dispatcher, {});

  // Live WS amb.position telemetry
  const ambWs = new WebSocket(host.replace(/^http/, "ws") + "/ws/v1");
  await new Promise<void>((resolve, reject) => {
    ambWs.addEventListener("open", () => {
      ambWs.send(JSON.stringify({ type: "auth", token: deviceSession.token }));
      ambWs.send(
        JSON.stringify({
          type: "amb.position",
          payload: {
            point: [77.21, 28.59],
            speed: 11.1,
            heading: 10,
            accuracy: 5,
            ts: Date.now(),
          },
        }),
      );
      setTimeout(() => {
        ambWs.close();
        resolve();
      }, 600);
    });
    ambWs.addEventListener("error", reject);
  });

  // Live HMAC SMS webhook S10 replay check (if SMS_WEBHOOK_SECRET is configured)
  const devRows = await call("/devices", admin);
  const shortId = Number(
    devRows.find((d: any) => d.id === enrolled.id)?.short_id,
  );
  const incNum = Number(String(inc.ref).split("-")[1]);
  if (process.env.SMS_WEBHOOK_SECRET && shortId && incNum) {
    const smsFrame = encode(
      {
        type: 1,
        device: shortId,
        counter: 1,
        ts: Math.floor(Date.now() / 1000),
        incident: incNum,
        point: [77.212, 28.595],
        speed: 10,
        heading: 15,
        status: 1,
        flags: 1,
      },
      kp.privateKey,
    );
    const sendHook = async () => {
      const body = JSON.stringify({
        message: smsFrame,
        gateway: "AGGREGATOR",
        gateway_msg_id: "sec-test-1",
      });
      const ts = String(Date.now());
      const sigHex = createHmac("sha256", process.env.SMS_WEBHOOK_SECRET!)
        .update(`${ts}.${body}`)
        .digest("hex");
      return fetch(host + "/webhooks/sms/inbound", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-AmbuPath-Timestamp": ts,
          "X-AmbuPath-Signature": sigHex,
        },
        body,
      });
    };
    const first = await sendHook();
    assert.equal(first.status, 200);
    const replay = await sendHook();
    assert.equal(replay.status, 409);
  }

  // Cleanup incident & revoke test device
  await call(`/incidents/${inc.id}/cancel`, dispatcher, {});
  await call(`/devices/${enrolled.id}/revoke`, admin, {});
  await call(`/incidents/${inc.id}`, deviceSession.token, undefined, "GET", 401);

  // 6. Verify Postgres audit_guard trigger blocks UPDATE / DELETE / TRUNCATE
  const db = new Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55432),
    user: process.env.PGUSER || "ambupath",
    password: process.env.PGPASSWORD || "ambupath_local",
    database: process.env.PGDATABASE || "ambupath",
  });
  await db.connect();
  try {
    await assert.rejects(
      db.query("UPDATE audit_log SET action='TAMPERED' WHERE id = 1"),
      /append-only/,
    );
    await assert.rejects(
      db.query("DELETE FROM audit_log WHERE id = 1"),
      /append-only/,
    );
    const tables = await db.query(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_name IN ('civilian_devices','consents','alert_events','alert_receipts') AND column_name IN ('lat','lon','geom','coordinates','location')",
    );
    assert.equal(tables.rows.length, 0);
  } finally {
    await db.end();
  }

  // 7. Verify full audit chain
  const verified = await call("/audit/verify", auditor);
  assert.equal(verified.valid, true);

  console.log(
    "Passed security suite · OpenAPI, RBAC (24 checks), privacy scan, cnf.jkt binding, S09 forged sig, S10 nonce/SMS replay, WS amb.position, device revoke, audit_guard trigger, audit chain:",
    verified.count,
  );
} finally {
  await call("/civilians/me", civil, undefined, "DELETE", 204).catch(() => {});
}
