import { test, expect } from "vitest";
import { generateKeyPairSync, createPublicKey } from "node:crypto";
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
} from "../apps/server/src/trust.ts";
import { verifyFrame, encode, type Frame } from "../apps/server/src/sms.ts";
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
  ).rejects.toThrow();
});
