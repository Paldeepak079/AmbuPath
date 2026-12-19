import type { FastifyInstance } from "fastify";
import type { Journeys } from "./journeys.ts";
import { authenticate, sessionKey, destroyPresence } from "./auth.ts";
import { redis, db } from "./storage.ts";
import { broadcast, mac } from "./trust.ts";
import {
  hotCells,
  hash,
  project,
  direction,
} from "../../../packages/core/src/geo.ts";
import {
  decide,
  fresh,
  Fatigue,
  type Encounter,
} from "../../../packages/core/src/engine.ts";
import { eventInput } from "../../sim/src/model.ts";
import {
  fix,
  running,
  type Viewer,
  type Trip,
  type Alert,
} from "../../../packages/protocol/src/index.ts";
import { z } from "zod";
type Socket = {
  readyState: number;
  bufferedAmount: number;
  send: (data: string) => void;
  close: () => void;
};
type Peer = {
  ws: Socket;
  me: Viewer;
  gh5?: string;
  seen: number;
  seq: number;
  mode: "virtual" | "gps" | "off";
  states: Map<string, Encounter>;
  last: number;
  keys: Set<string>;
};
const send = (p: Peer, type: string, payload: object) => {
  if (p.ws.readyState === 1 && p.ws.bufferedAmount < 2_000_000)
    p.ws.send(
      JSON.stringify({
        v: 1,
        type,
        id: crypto.randomUUID(),
        seq: ++p.seq,
        ts: new Date().toISOString(),
        provenance: "SIMULATED",
        payload,
      }),
    );
};
export function realtime(app: FastifyInstance, j: Journeys) {
  const peers = new Set<Peer>(),
    fatigue = new Fatigue();
  const cells = (t: Trip) =>
    hotCells(t.route, t.s, t.s + (j.config.lead + 120) * Math.max(1, t.v), t.v);
  async function directive(p: Peer, t: Trip) {
    const hot = p.gh5
      ? Object.fromEntries(
          Object.entries(cells(t)).filter(([k]) => k.startsWith(p.gh5!)),
        )
      : {};
    const jws = await broadcast(
      { leg: t.leg, cells: hot, seq: p.seq + 1, provenance: "SIMULATED" },
      true,
    );
    p.keys.add(t.leg);
    send(p, "hotcells.update", { jws });
  }
  j.emit = async (t, a, recipient) => {
    const jws = await broadcast({ ...a });
    for (const p of peers)
      if (
        p.me.role === "CIVILIAN_DEVICE" &&
        (recipient ? recipient === p.me.id : p.mode === "virtual")
      ) {
        if (!p.keys.has(t.leg)) await directive(p, t);
        send(p, "alert." + a.stage.toLowerCase(), { jws });
      }
  };
  j.clearPresence = async (t) => {
    for (const p of peers) {
      const state = p.states.get(t.leg);
      if (state && !state.cleared && state.a1) {
        const a: Alert = {
          stage: "CLEAR",
          ttr: 0,
          gap: 0,
          L: 0,
          dir: "SAME",
          cfg: j.config.version,
          leg: t.leg,
          encounter: state.entry,
          degraded: false,
          provenance: "SIMULATED",
        };
        await j.emit(t, a, p.me.id);
      }
      p.states.delete(t.leg);
    }
  };
  async function consent(id: string) {
    return (
      (
        await db.query(
          "SELECT scopes FROM consents WHERE civilian_device_id=$1 AND withdrawn_at IS NULL",
          [id],
        )
      ).rows[0]?.scopes ?? []
    );
  }
  async function presence(p: Peer, payload: unknown) {
    if (p.mode !== "gps" || j.halted || Date.now() - p.last < 700) return;
    const data = fix.parse(payload),
      cell = hash(data.point);
    if (
      !p.gh5 ||
      !cell.startsWith(p.gh5) ||
      Math.abs(Date.now() - data.ts) > 15000
    )
      return;
    const trips = j.trips
      .filter((t) => running(t.phase) && !t.paused && cells(t)[cell])
      .sort((a, b) => a.eta - b.eta);
    if (!trips.length || !(await consent(p.me.id)).includes("location")) return;
    const now = Date.now();
    p.last = now;
    const pid = mac(p.me.id + "|" + Math.floor(now / 86400000)),
      fine = hash(data.point, 7);
    const old = await redis.get("presence:" + pid);
    if (old && JSON.parse(old).cell !== fine)
      await redis.zRem("cell7:" + JSON.parse(old).cell, pid);
    await redis
      .multi()
      .set("pid:" + p.me.id, pid, { EX: 20 })
      .set("presence:" + pid, JSON.stringify({ ...data, cell: fine }), {
        EX: 20,
      })
      .zAdd("cell7:" + fine, { score: now, value: pid })
      .zRemRangeByScore("cell7:" + fine, 0, now - 20000)
      .expire("cell7:" + fine, 20)
      .exec();
    let warned = false;
    for (const t of trips) {
      const q = project(t.route, data.point),
        dir = direction(data.speed < 1.39 ? null : data.heading, q.heading);
      const input = {
        ...eventInput(
          t,
          j.config,
          q.at - t.s,
          dir,
          dir === "SAME" ? data.speed : dir === "ONCOMING" ? -data.speed : 0,
          data.accuracy,
        ),
        onPath: q.lateral <= Math.max(25, 2 * data.accuracy),
      };
      const d = decide(p.states.get(t.leg) ?? fresh(), input);
      p.states.set(t.leg, d.state);
      for (const a of d.events) {
        if (a.stage === "A1" && !fatigue.allow(pid, t.leg, now / 1000, 1))
          continue;
        if (warned && a.stage !== "CLEAR") continue;
        await j.emit(t, a, p.me.id);
      }
      if (d.events.length) warned = true;
    }
  }
  app.get("/ws/v1", { websocket: true }, (ws) => {
    let peer: Peer | undefined;
    const handshake = setTimeout(() => {
      if (!peer) ws.close();
    }, 5000);
    ws.on("close", () => {
      clearTimeout(handshake);
      if (peer) peers.delete(peer);
    });
    ws.on("error", () => ws.close());
    ws.on("message", async (raw) => {
      try {
        const packet = JSON.parse(raw.toString());
        if (!peer) {
          if (packet.type !== "auth") {
            ws.close();
            return;
          }
          const me = await authenticate(packet.token);
          peer = {
            ws,
            me,
            seen: Date.now(),
            seq: 0,
            mode: "off",
            states: new Map(),
            keys: new Set(),
            last: 0,
          };
          peers.add(peer);
          send(peer, "snapshot", j.view(me));
          return;
        }
        const p = peer;
        p.seen = Date.now();
        if (packet.type === "ping") {
          send(p, "pong", {});
          return;
        }
        if (p.me.role !== "CIVILIAN_DEVICE") return;
        if (packet.type === "drive") {
          const next = z.enum(["virtual", "gps", "off"]).parse(packet.mode);
          const scopes = await consent(p.me.id);
          if (
            next !== "off" &&
            (!scopes.includes("alerts") ||
              (next === "gps" && !scopes.includes("location")))
          )
            return;
          p.mode = next;
          p.gh5 = undefined;
          p.states.clear();
          p.keys.clear();
          await destroyPresence(p.me.id);
          if (next === "virtual")
            for (const t of j.trips.filter((t) => running(t.phase))) {
              await directive(p, t);
              if (
                t.lastAlert &&
                !j.halted &&
                (!t.degraded || t.lastAlert.stage === "A1")
              )
                send(p, "alert.resume", {
                  jws: await broadcast({ ...t.lastAlert }),
                });
            }
        }
        if (packet.type === "civ.subscribe" && p.mode === "gps") {
          p.gh5 = z
            .string()
            .regex(/^[0-9bcdefghjkmnpqrstuvwxyz]{5}$/)
            .parse(packet.gh5);
          for (const t of j.trips.filter((t) => running(t.phase)))
            await directive(p, t);
        }
        if (packet.type === "presence.update")
          await presence(p, packet.payload);
      } catch {
        ws.close();
      }
    });
  });
  let frame = 0;
  async function push() {
    frame++;
    for (const p of peers) {
      if (
        Date.now() - p.seen > 11000 ||
        !redis.isReady ||
        !(await redis.exists(sessionKey(p.me.session)))
      ) {
        p.ws.close();
        continue;
      }
      send(p, "snapshot", j.view(p.me));
      if (p.mode !== "off" && !j.halted)
        for (const t of j.trips.filter((t) => running(t.phase) && !t.paused)) {
          if (p.mode === "gps" || !p.keys.has(t.leg) || frame % 10 === 0)
            await directive(p, t);
        }
    }
  }
  function revoke(id: string) {
    for (const p of peers)
      if (p.me.device === id || p.me.id === id) p.ws.close();
  }
  return { push, revoke, peers };
}
