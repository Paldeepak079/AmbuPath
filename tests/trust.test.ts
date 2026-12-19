import { test, expect } from "vitest";
import {
  generateKeyPairSync,
  createPublicKey,
  createHmac,
  createECDH,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { jwtVerify, importJWK } from "jose";
import {
  encryptWebPushPayload,
  generateVapidAuthHeader,
} from "../apps/server/src/push.ts";
import {
  sig,
  valid,
  simulatorKey,
  encrypt,
  decrypt,
  hashPassword,
  passwordOK,
  broadcast,
  rootInfo,
  keySet,
  hmacVerify,
  issue,
  readSession,
} from "../apps/server/src/trust.ts";
import {
  verifyFrame,
  encode,
  parseHospitalAckSms,
  formatHospitalPreAlertSms,
  type Frame,
} from "../apps/server/src/sms.ts";
import { Verifier } from "../apps/pwa/src/verify.ts";
import { signText } from "../packages/protocol/src/index.ts";
const key = createPublicKey(simulatorKey);
const frame: Frame = {
  device: 12,
  type: 1,
  counter: 35,
  ts: 10000,
  incident: 22,
  point: [77.216, 28.611],
  status: 1,
  speed: 12.3,
  heading: 144,
  flags: 1,
};
const send = (f: Partial<Frame> = {}) =>
  encode({ ...frame, ...f }, simulatorKey);
const read = (txt: string, w = { high: 0, bits: 0 }) =>
  verifyFrame(txt, key, 12, 22, w, 10000);
test("single-segment SMS and anti-replay window", () => {
  const w = { high: 0, bits: 0 },
    txt = send();
  expect(txt).toHaveLength(132);
  expect(read(txt, w).point).toEqual(frame.point);
  expect(() => read(txt, w)).toThrow("REPLAY");
  expect(read(send({ counter: 34 }), w).count).toBe(34);
  expect(() => read(send({ counter: 34 }), w)).toThrow("REPLAY");
  expect(() => read(send({ counter: 3 }), w)).toThrow("REPLAY");
  expect(read(send({ counter: 4 }), w).count).toBe(4);
});
test("stale activation, corruption, wrong incident, wrong key", () => {
  expect(() => read(send({ type: 3, ts: 9700 }))).toThrow("STALE");
  expect(read(send({ ts: 1000 })).stale).toBe(true);
  expect(() => read(send({ incident: 24 }))).toThrow("WRONG");
  expect(() => read(send().slice(0, 80))).toThrow("FORMAT");
  expect(() =>
    read(
      encode(
        frame,
        generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
      ),
    ),
  ).toThrow("SIGNATURE");
  expect(
    read(send({ type: 4, triage: [1, 2, 3, 1, 65, 55, 16, 97, 15] })).type,
  ).toBe(4);
});
test("signature covers identity, leg and nonce", () => {
  const a = signText("i", "TO_SCENE", "abc", 100, "v"),
    s = sig(a, simulatorKey);
  expect(valid(a, s, key)).toBe(true);
  expect(valid(a + "x", s, key)).toBe(false);
});
test("credential and envelope roundtrip", () => {
  const h = hashPassword("secret");
  expect(passwordOK(h, "secret")).toBe(true);
  expect(passwordOK(h, "other")).toBe(false);
  const cipher = encrypt("envelope");
  expect(decrypt(cipher)).toBe("envelope");
  cipher[12] ^= 1;
  expect(() => decrypt(cipher)).toThrow();
});
test("browser verifies root, directives, alert expiry scope and replay", async () => {
  const verify = new Verifier(await rootInfo(), keySet);
  const body = { leg: "test", stage: "A2", provenance: "SIMULATED" };
  await expect(verify.check(await broadcast(body), false)).rejects.toThrow(
    "Inactive",
  );
  await verify.check(
    await broadcast({ ...body, cells: { abcdef: 2 }, seq: 1 }, true),
    true,
  );
  expect(verify.cadence("abcdef")).toBe(2);
  const a = await broadcast(body);
  expect((await verify.check(a, false))?.stage).toBe("A2");
  await expect(verify.check(a, false)).rejects.toThrow();
  await expect(verify.check(a.slice(0, -5) + "aaaaa", false)).rejects.toThrow();
  await expect(
    verify.check(await broadcast({ ...body, provenance: "LIVE" }), false),
  ).resolves.toMatchObject({ stage: "A2", provenance: "LIVE" });
  await expect(
    verify.check(await broadcast({ ...body, provenance: "STUBBED" }), false),
  ).rejects.toThrow();
});

test("device-bound JWT carries and verifies cnf.jkt", async () => {
  const tok = await issue({
    id: "u1",
    role: "AMBULANCE_CREW",
    name: "Crew",
    device: "d1",
    jkt: "thumb-123",
    session: "s1",
  });
  const parsed = await readSession(tok);
  expect(parsed.jkt).toBe("thumb-123");
  const unbound = await issue({
    id: "u1",
    role: "AMBULANCE_CREW",
    name: "Crew",
    device: "d1",
    session: "s1",
  });
  await expect(readSession(unbound)).rejects.toThrow("DEVICE_BINDING_MISMATCH");
});

test("webhook HMAC verification and hospital SMS ACK parsing", () => {
  const secret = "test-webhook-secret";
  const body = JSON.stringify({ message: "ACK 4821" });
  const ts = String(Date.now());
  const mac = createHmac("sha256", secret)
    .update(`${ts}.${body}`)
    .digest("hex");
  expect(hmacVerify(secret, ts, body, mac)).toBe(true);
  expect(hmacVerify(secret, ts, body + "!", mac)).toBe(false);
  expect(hmacVerify(secret, String(Date.now() - 400_000), body, mac)).toBe(
    false,
  );
  const text = formatHospitalPreAlertSms(
    "DEL-0042",
    {
      category: "IMMEDIATE",
      complaint: "STROKE",
      age: "ELDERLY",
      sex: "F",
      flags: ["STROKE_TEAM"],
    },
    540,
    "4821",
  );
  expect(text).toContain("ACK 4821");
  expect(parseHospitalAckSms("ACK 4821")).toEqual({
    status: "ACCEPTED",
    code: "4821",
    reason: "",
  });
  expect(parseHospitalAckSms("DECL 4821 Capacity full")).toEqual({
    status: "DECLINED",
    code: "4821",
    reason: "Capacity full",
  });
  expect(parseHospitalAckSms("hello")).toBeNull();
});

test("published SMS reference test vectors verify cleanly", () => {
  const vectors = JSON.parse(
    readFileSync("tests/vectors/sms-frame.json", "utf8"),
  );
  const pub = createPublicKey({ format: "jwk", key: vectors.publicKeyJwk });
  for (const v of vectors.vectors) {
    const out = verifyFrame(
      v.frame,
      pub,
      v.device,
      v.incident,
      { high: 0, bits: 0 },
      v.now,
    );
    expect(out.type).toBe(v.expected.type);
    expect(out.count).toBe(v.expected.count);
  }
});

test("RFC 8291 Web Push encryption round-trips and VAPID ES256 JWT verifies", async () => {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const uaPub = ua.getPublicKey(null, "uncompressed");
  const auth = randomBytes(16);
  const payload = JSON.stringify({ title: "AmbuPath Alert", stage: "A1" });

  const { body } = encryptWebPushPayload(
    payload,
    uaPub.toString("base64url"),
    auth.toString("base64url"),
  );

  // Decrypt as the browser push service / user agent per RFC 8291
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  expect(rs).toBe(4096);
  const idlen = body[20];
  const asPub = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);

  const shared = ua.computeSecret(asPub);
  const hkdf = (s: Buffer, ikm: Buffer, info: Buffer, len: number) => {
    const prk = createHmac("sha256", s).update(ikm).digest();
    return createHmac("sha256", prk)
      .update(Buffer.concat([info, Buffer.from([1])]))
      .digest()
      .subarray(0, len);
  };
  const ikm = hkdf(
    auth,
    shared,
    Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]),
    32,
  );
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const dec = createDecipheriv("aes-128-gcm", cek, nonce);
  dec.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([
    dec.update(ciphertext.subarray(0, ciphertext.length - 16)),
    dec.final(),
  ]);
  expect(plain.at(-1)).toBe(0x02);
  expect(plain.subarray(0, -1).toString("utf8")).toBe(payload);

  // VAPID ES256 header
  const vapid = createECDH("prime256v1");
  vapid.generateKeys();
  const pubB64 = vapid.getPublicKey(null, "uncompressed").toString("base64url");
  const privB64 = vapid.getPrivateKey().toString("base64url");
  const hdr = await generateVapidAuthHeader(
    "https://push.example.org/send/123",
    "mailto:ops@ambupath.local",
    pubB64,
    privB64,
  );
  const match = hdr.match(/^vapid t=([^,]+), k=(.+)$/);
  expect(match).toBeTruthy();
  expect(match![2]).toBe(pubB64);
  const pubBytes = vapid.getPublicKey(null, "uncompressed");
  const key = await importJWK(
    {
      kty: "EC",
      crv: "P-256",
      x: pubBytes.subarray(1, 33).toString("base64url"),
      y: pubBytes.subarray(33, 65).toString("base64url"),
    },
    "ES256",
  );
  const verified = await jwtVerify(match![1], key, { algorithms: ["ES256"] });
  expect(verified.payload.aud).toBe("https://push.example.org");
});
