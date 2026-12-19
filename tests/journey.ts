import assert from "node:assert/strict";
import { TOTP } from "otpauth";
import type { Trip } from "../packages/protocol/src/index.ts";

const host = process.env.BASE_URL || "http://127.0.0.1:4173";
const emailDomain = process.env.TEST_EMAIL_DOMAIN || "ambupath.local";

export async function call(
  path: string,
  token = "",
  body?: object,
  method = body ? "POST" : "GET",
  status = 200,
) {
  const r = await fetch(host + "/api/v1" + path, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = r.status === 204 ? null : await r.json();
  assert.equal(
    r.status,
    status,
    path + " " + JSON.stringify(data).slice(0, 300),
  );
  return data;
}

export async function signinFull(alias: string) {
  const password = process.env.TEST_STAFF_PASSWORD;
  const secret = process.env.TEST_STAFF_TOTP_SECRET;
  if (!password || !secret) {
    throw new Error(
      "Set TEST_STAFF_PASSWORD and TEST_STAFF_TOTP_SECRET in your environment before running live API/E2E tests.",
    );
  }
  return call("/auth/staff/login", "", {
    email: `${alias}@${emailDomain}`,
    password,
    otp: new TOTP({ secret }).generate(),
  });
}

export const signin = async (alias: string) => (await signinFull(alias)).token;

async function main() {
  await call("/ready");
  const token = await signin("sim");
  const dispatcher = await signin("dispatch");
  await call("/sim/runs", dispatcher, {}, "POST", 403);
  const run = await call("/sim/runs", token, { scenario: 1 });
  let phase = "";
  let done = false;
  for (let i = 0; i < 155; i++) {
    const t: Trip = await call("/incidents/" + run.id, token);
    if (phase !== t.phase || i % 10 === 0)
      console.log(t.phase, t.elapsed, t.s, t.counts, t.timeline[0]);
    phase = t.phase;
    assert.ok(!t.paused);
    if (t.phase === "CLOSED") {
      for (const n of Object.values(t.counts)) assert.ok(n > 0);
      assert.equal(t.ack, "ACCEPTED");
      done = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.ok(done);
  const audit = await call("/audit/verify", await signin("audit"));
  assert.equal(audit.valid, true);
  console.log("Verified end-to-end and audit chain", audit.count);
}

if (process.argv[1]?.endsWith("journey.ts")) await main();
