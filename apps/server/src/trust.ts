import {
  generateKeyPairSync,
  createHash,
  createHmac,
  randomBytes,
  argon2Sync,
  timingSafeEqual,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  createCipheriv,
  createDecipheriv,
  type KeyObject,
} from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { SignJWT, jwtVerify, exportJWK, calculateJwkThumbprint } from "jose";
import * as OTPAuth from "otpauth";
import type { Viewer } from "../../../packages/protocol/src/index.ts";

const dir =
  (process.env.KEY_DIR || ".data") +
  (process.env.VITEST_POOL_ID ? "/" + process.env.VITEST_POOL_ID : "");
mkdirSync(dir, { recursive: true });

function material(name: string, build: () => string) {
  const path = dir + "/" + name;
  if (!existsSync(path))
    writeFileSync(path, build(), { mode: 0o600, flag: "wx" });
  return readFileSync(path, "utf8");
}

const key = (name: string) =>
  createPrivateKey(
    material(name, () =>
      generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    ),
  );

const master = Buffer.from(
  process.env.MASTER_KEY_HEX ||
    material("master", () => randomBytes(32).toString("hex")),
  "hex",
);

const root = key("root.pem");
const jwtKey = key("jwt.pem");
export const simulatorKey = key("fleet.pem");

export const smsWebhookSecret =
  process.env.SMS_WEBHOOK_SECRET ||
  material("sms_webhook_secret", () => randomBytes(32).toString("hex"));

export function vapidConfig() {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:ops@ambupath.local";
  if (!pub || !priv) return null;
  return { publicKey: pub, privateKey: priv, subject };
}

export const sha = (x: string | Buffer) =>
  createHash("sha256").update(x).digest("hex");

export const mac = (x: string) =>
  createHmac("sha256", master).update(x).digest("hex");

export function hmacVerify(
  secret: string,
  timestamp: string,
  body: string,
  signatureHex: string,
  maxSkewMs = 300_000,
) {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > maxSkewMs)
    return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signatureHex.trim(), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function encrypt(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", master, iv);
  const msg = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), msg]);
}

export function decrypt(value: Buffer) {
  const cipher = createDecipheriv("aes-256-gcm", master, value.subarray(0, 12));
  cipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([
    cipher.update(value.subarray(28)),
    cipher.final(),
  ]).toString();
}

export function hashPassword(
  password: string,
  salt = randomBytes(16).toString("hex"),
) {
  const result = argon2Sync("argon2id", {
    message: password,
    nonce: Buffer.from(salt, "hex"),
    parallelism: 1,
    memory: 19456,
    passes: 2,
    tagLength: 32,
  });
  return salt + "." + result.toString("hex");
}

export function passwordOK(stored: string, pw: string) {
  const parts = stored.split(".");
  if (parts.length !== 2) return false;
  const expected = Buffer.from(stored);
  const actual = Buffer.from(hashPassword(pw, parts[0]));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const totp = (secret: string) =>
  new OTPAuth.TOTP({ issuer: "AmbuPath", secret });

export const nonce = () => randomBytes(24).toString("base64url");
export const generateRefreshToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => sha(token);

export const sig = (value: string | Buffer, k: KeyObject) =>
  sign("sha256", Buffer.from(value), {
    key: k,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");

export const valid = (value: string | Buffer, s: string, k: KeyObject) =>
  verify(
    "sha256",
    Buffer.from(value),
    { key: k, dsaEncoding: "ieee-p1363" },
    Buffer.from(s, "base64url"),
  );

export const publicInfo = async (k: KeyObject) => {
  const jwk = await exportJWK(createPublicKey(k));
  return { ...jwk, kid: await calculateJwkThumbprint(jwk) };
};

export const rootInfo = () => publicInfo(root);

let signing = key(material("current", () => "initial") + ".pem");
export const activeKey = () => publicInfo(signing);

export function rotate() {
  const name = nonce();
  signing = key(name + ".pem");
  writeFileSync(dir + "/current", name, { mode: 0o600 });
}

function jws(
  data: object,
  typ: string,
  k: KeyObject,
  kid: string,
  ttl: number,
  extra?: Record<string, unknown>,
) {
  return new SignJWT({ ...data, ...(extra ?? {}) })
    .setProtectedHeader({ typ, alg: "ES256", kid })
    .setIssuer("ambupath")
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttl)
    .setJti(crypto.randomUUID())
    .sign(k);
}

export async function keySet() {
  return jws(
    { keys: [await activeKey()] },
    "ambupath-keys+jws",
    root,
    (await rootInfo()).kid,
    600,
  );
}

export async function broadcast(
  data: Record<string, unknown>,
  hot = false,
) {
  return jws(
    data,
    hot ? "ambupath-hot+jws" : "ambupath-alert+jws",
    signing,
    (await activeKey()).kid,
    hot ? 30 : data.priority === "high" ? 5 : 60,
  );
}

export const issue = (me: Viewer) =>
  jws(
    { me },
    "JWT",
    jwtKey,
    "session",
    900,
    me.jkt ? { cnf: { jkt: me.jkt } } : undefined,
  );

export async function readSession(token: string) {
  const { payload } = await jwtVerify(token, createPublicKey(jwtKey), {
    algorithms: ["ES256"],
    issuer: "ambupath",
    typ: "JWT",
  });
  const me = payload.me as Viewer;
  const cnf = payload.cnf as { jkt?: string } | undefined;
  if (me.device && (!cnf?.jkt || cnf.jkt !== me.jkt)) {
    throw new Error("DEVICE_BINDING_MISMATCH");
  }
  return me;
}
