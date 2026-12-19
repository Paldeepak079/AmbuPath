import { type KeyObject } from "node:crypto";
import { sig, valid } from "./trust.ts";
import type { Point } from "../../../packages/protocol/src/index.ts";
export type Frame = {
  type: 1 | 2 | 3 | 4;
  device: number;
  counter: number;
  ts: number;
  point: Point;
  speed: number;
  heading: number;
  incident: number;
  status: number;
  flags: number;
  triage?: number[];
};
export function encode(f: Frame, key: KeyObject) {
  const b = Buffer.alloc(32);
  b[0] = 1;
  b[1] = f.type;
  b.writeUInt32BE(f.device, 2);
  b.writeUInt32BE(f.counter, 6);
  b.writeUInt32BE(f.ts, 10);
  if (f.type === 4) {
    if (!f.triage || f.triage.length !== 9) throw Error("Missing triage codes");
    const [cat, complaint, age, sex, ...vitals] = f.triage;
    b.set([cat, complaint, age, sex], 14);
    b.writeUInt16BE(f.flags, 18);
    b.writeUInt32BE(f.incident, 20);
    b.set(vitals, 24);
  } else {
    b.writeInt32BE(Math.round(f.point[1] * 1e6), 14);
    b.writeInt32BE(Math.round(f.point[0] * 1e6), 18);
    b.writeUInt16BE(Math.round(f.speed * 10), 22);
    b.writeUInt16BE(Math.round(f.heading) % 360, 24);
    b.writeUInt32BE(f.incident, 26);
    b[30] = f.status;
    b[31] = f.flags;
  }
  return (
    "AP1." +
    Buffer.concat([b, Buffer.from(sig(b, key), "base64url")]).toString(
      "base64url",
    )
  );
}
export type Window = { high: number; bits: number };
export function verifyFrame(
  text: string,
  key: KeyObject,
  device: number,
  incident: number,
  seen: Window,
  now: number,
) {
  if (!/^AP1\.[\w-]{128}$/.test(text)) throw Error("FRAME_FORMAT");
  const raw = Buffer.from(text.slice(4), "base64url"),
    b = raw.subarray(0, 32);
  if (
    b[0] !== 1 ||
    ![1, 2, 3, 4].includes(b[1]) ||
    b.readUInt32BE(2) !== device ||
    !valid(b, raw.subarray(32).toString("base64url"), key)
  )
    throw Error("SIGNATURE_INVALID");
  const count = b.readUInt32BE(6),
    delta = count - seen.high,
    age = Math.abs(now - b.readUInt32BE(10));
  if (!count || delta <= -32 || (delta <= 0 && seen.bits & (1 << -delta)))
    throw Error("REPLAY_DETECTED");
  if (b[1] === 3 && age > 120) throw Error("STALE_ACTIVATION");
  if (b.readUInt32BE(b[1] === 4 ? 20 : 26) !== incident)
    throw Error("WRONG_INCIDENT");
  const point: Point = [b.readInt32BE(18) / 1e6, b.readInt32BE(14) / 1e6];
  if (
    b[1] !== 4 &&
    (Math.abs(point[0]) > 180 ||
      Math.abs(point[1]) > 90 ||
      b.readUInt16BE(24) > 359 ||
      b[30] > 4)
  )
    throw Error("FRAME_RANGE");
  seen.bits =
    (delta > 0
      ? (delta >= 32 ? 0 : seen.bits << delta) | 1
      : seen.bits | (1 << -delta)) >>> 0;
  seen.high = Math.max(count, seen.high);
  return {
    type: b[1],
    count,
    stale: age > 900,
    point: b[1] === 4 ? undefined : point,
    speed: b.readUInt16BE(22) / 10,
    triage: b[1] === 4 ? Array.from(b.subarray(14, 29)) : undefined,
  };
}
