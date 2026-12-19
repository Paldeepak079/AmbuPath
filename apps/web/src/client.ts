import { TOTP } from "otpauth";
import { signText, type Viewer } from "../../../packages/protocol/src/index.ts";
export type Session = { token: string; me: Viewer; expires: number };
export const stored = (): Session | null =>
  JSON.parse(sessionStorage.getItem("ap") || "null");
export function remember(s: Session | null) {
  if (s) sessionStorage.setItem("ap", JSON.stringify(s));
  else sessionStorage.removeItem("ap");
}
export async function request<T = any>(
  url: string,
  data?: unknown,
  method = data === undefined ? "GET" : "POST",
): Promise<T> {
  const token = stored()?.token;
  const res = await fetch("/api/v1" + url, {
    method,
    headers: {
      ...(method === "POST" ? { "Idempotency-Key": crypto.randomUUID() } : {}),
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (res.status === 204) return null as T;
  const result = await res.json();
  if (!res.ok) {
    if (
      res.status === 401 &&
      token &&
      stored()?.token === token &&
      url !== "/auth/staff/login"
    )
      window.dispatchEvent(new Event("session-expired"));
    throw Error(result.title || "Request failed");
  }
  return result;
}
export function demoLogin(alias: string) {
  return request<Session>("/auth/staff/login", {
    email: alias + "@demo.local",
    password: "DelhiDemo!26",
    otp: new TOTP({ secret: "JBSWY3DPEHPK3PXP" }).generate(),
  });
}
export async function keypair(vehicle: string): Promise<CryptoKeyPair> {
  const open = indexedDB.open("ap-keys", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("units");
  const db = await new Promise<IDBDatabase>((ok, fail) => {
    open.onsuccess = () => ok(open.result);
    open.onerror = () => fail(open.error);
  });
  const get = db.transaction("units").objectStore("units").get(vehicle);
  const existing = await new Promise<CryptoKeyPair | undefined>((ok, fail) => {
    get.onsuccess = () => ok(get.result);
    get.onerror = () => fail(get.error);
  });
  if (existing) return existing;
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const put = db
    .transaction("units", "readwrite")
    .objectStore("units")
    .put(pair, vehicle);
  await new Promise<void>((ok, fail) => {
    put.onsuccess = () => ok();
    put.onerror = () => fail(put.error);
  });
  return pair;
}
export async function signed(
  vehicle: string,
  device: string,
  id: string,
  leg: string,
) {
  const { privateKey } = await keypair(vehicle);
  const { nonce, ts } = await request("/auth/device/challenge", {
    device_id: device,
  });
  const bytes = new TextEncoder().encode(signText(id, leg, nonce, ts, device));
  const raw = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    bytes,
  );
  const signature = btoa(String.fromCharCode(...new Uint8Array(raw)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return { device_id: device, nonce, ts, signature };
}
export function seconds(n: number) {
  return (
    Math.floor(n / 60)
      .toString()
      .padStart(2, "0") +
    ":" +
    Math.round(n % 60)
      .toString()
      .padStart(2, "0")
  );
}
export function km(n: number) {
  return n >= 1000 ? (n / 1000).toFixed(1) + " km" : Math.round(n) + " m";
}
export const label = (s: string) =>
  s
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/^./, (x) => x.toUpperCase());
export type Do = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;
