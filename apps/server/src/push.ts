import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  randomBytes,
} from "node:crypto";
import { SignJWT } from "jose";
import { vapidConfig } from "./trust.ts";

function hkdfExtract(salt: Buffer, ikm: Buffer) {
  return createHmac("sha256", salt).update(ikm).digest();
}

function hkdfExpand(prk: Buffer, info: Buffer, len: number) {
  const out: Buffer[] = [];
  let prev = Buffer.alloc(0);
  let counter = 1;
  while (Buffer.concat(out).length < len) {
    prev = createHmac("sha256", prk)
      .update(Buffer.concat([prev, info, Buffer.from([counter++])]))
      .digest();
    out.push(prev);
  }
  return Buffer.concat(out).subarray(0, len);
}

/**
 * Encrypts a Web Push payload according to RFC 8291 (aes128gcm content encoding).
 */
export function encryptWebPushPayload(
  payload: string | Buffer,
  p256dhBase64Url: string,
  authBase64Url: string,
  salt: Buffer = randomBytes(16),
) {
  const uaPub = Buffer.from(p256dhBase64Url, "base64url");
  const authSecret = Buffer.from(authBase64Url, "base64url");
  if (uaPub.length !== 65 || uaPub[0] !== 0x04) {
    throw new Error("Invalid client p256dh public key");
  }
  if (authSecret.length !== 16) {
    throw new Error("Invalid client auth secret");
  }

  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey(null, "uncompressed");
  const shared = ecdh.computeSecret(uaPub);

  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPub,
    asPub,
  ]);
  const ikm = hkdfExpand(hkdfExtract(authSecret, shared), keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(
    prk,
    Buffer.from("Content-Encoding: aes128gcm\0", "utf8"),
    16,
  );
  const nonce = hkdfExpand(
    prk,
    Buffer.from("Content-Encoding: nonce\0", "utf8"),
    12,
  );

  const plaintext = Buffer.concat([
    Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8"),
    Buffer.from([0x02]),
  ]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([
    cipher.update(plaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(16 + 4 + 1 + asPub.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPub.length;
  asPub.copy(header, 21);

  return { body: Buffer.concat([header, encrypted]), asPub, salt };
}

function importVapidPrivateKey(rawPrivate: string, rawPublic: string) {
  const trimmed = rawPrivate.trim();
  if (trimmed.includes("BEGIN")) return createPrivateKey(trimmed);
  const pub = Buffer.from(rawPublic.trim(), "base64url");
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error("Invalid VAPID_PUBLIC_KEY (expected uncompressed 65-byte P-256 base64url)");
  }
  return createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: trimmed,
      x: pub.subarray(1, 33).toString("base64url"),
      y: pub.subarray(33, 65).toString("base64url"),
    },
  });
}

export async function generateVapidAuthHeader(
  endpoint: string,
  subject: string,
  publicKey: string,
  privateKey: string,
) {
  const aud = new URL(endpoint).origin;
  const key = importVapidPrivateKey(privateKey, publicKey);
  const jwt = await new SignJWT({ aud, sub: subject })
    .setProtectedHeader({ typ: "JWT", alg: "ES256" })
    .setExpirationTime(Math.floor(Date.now() / 1000) + 12 * 3600)
    .sign(key);
  return `vapid t=${jwt}, k=${publicKey}`;
}

export type StoredPushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export async function sendWebPush(
  sub: StoredPushSubscription,
  data: Record<string, unknown>,
  opts: { urgency?: "high" | "normal"; ttl?: number } = {},
) {
  const cfg = vapidConfig();
  if (!cfg) return { sent: false, reason: "VAPID_UNCONFIGURED" as const };
  const { body } = encryptWebPushPayload(
    JSON.stringify(data),
    sub.keys.p256dh,
    sub.keys.auth,
  );
  const auth = await generateVapidAuthHeader(
    sub.endpoint,
    cfg.subject,
    cfg.publicKey,
    cfg.privateKey,
  );
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(opts.ttl ?? 60),
      Urgency: opts.urgency ?? "high",
    },
    body,
    signal: AbortSignal.timeout(5000),
  });
  return { sent: res.ok, status: res.status };
}
