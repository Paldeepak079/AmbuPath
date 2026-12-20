import type { FastifyInstance } from "fastify";
import type { Journeys } from "./journeys.ts";
import { AheadChannel } from "./ahead.ts";
import { authenticate, sessionKey, destroyPresence } from "./auth.ts";
import { redis, db } from "./storage.ts";
import { broadcast, decrypt, mac, vapidConfig } from "./trust.ts";
import { sendWebPush, type StoredPushSubscription } from "./push.ts";
import {
  hotCellsForRoutes,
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
  ambStatusSchema,
  civReceiptSchema,
  running,
  type Viewer,
  type Trip,
  type Alert,
  type Provenance,
} from "../../../packages/protocol/src/index.ts";
import { z } from "zod";

type Socket = {
  readyState: number;
  bufferedAmount: number;
  send: (data: string) => void;
  close: () => void;
};

export type Peer = {
  presence?: { pid: string; source: string };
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

const send = (
  p: Peer,
  type: string,
  payload: object,
  provenance: Provenance = "LIVE",
) => {
  if (p.ws.readyState === 1 && p.ws.bufferedAmount < 2_000_000)
    p.ws.send(
      JSON.stringify({
        v: 1,
        type,
        id: crypto.randomUUID(),
        seq: ++p.seq,
        ts: new Date().toISOString(),
        provenance,
        payload,
      }),
    );
};

export function realtime(app: FastifyInstance, j: Journeys) {
  const peers = new Set<Peer>();
  const ahead = new AheadChannel(j, peers, (p, jws) =>
    send(p, "alert.a2", { jws }),
  );
  function snapshot(p: Peer) {
    const snap = j.view(p.me);
    if (p.me.role === "AMBULANCE_CREW") {
      for (const trip of snap.trips) {
        const active = j.trips.find((t) => t.id === trip.id);
        Object.assign(trip, {
          canAlertAhead: !!active && ahead.ready(active, p),
        });
      }
    }
    send(p, "snapshot", snap, snap.provenance as Provenance);
  }

  const fatigue = new Fatigue();
  const nodeId = crypto.randomUUID();

  if (process.env.REDIS_PUBSUB === "true") {
    const sub = redis.duplicate();
    sub.on("error", () => {});
    void sub
      .connect()
      .then(() =>
        sub.subscribe("ap:alerts", async (raw) => {
          try {
            const msg = JSON.parse(raw) as {
              origin?: string;
              leg: string;
              alert: Alert;
              provenance: Provenance;
            };
            if (msg.origin === nodeId) return;
            const jws = await broadcast({ ...msg.alert, provenance: msg.provenance });
            for (const p of peers) {
              if (p.me.role === "CIVILIAN_DEVICE" && p.mode === "virtual") {
                send(
                  p,
                  "alert." + msg.alert.stage.toLowerCase(),
                  { jws },
                  msg.provenance,
                );
              }
            }
          } catch {}
        }),
      )
      .catch(() => {});
    app.addHook("onClose", async () => {
      if (sub.isOpen) await sub.quit().catch(() => {});
    });
  }

  const cells = (t: Trip) =>
    hotCellsForRoutes(
      t.options.length ? t.options : [t.route],
      t.posteriors.length ? t.posteriors : [1],
      t.s,
      t.s + (j.config.lead + 120) * Math.max(1, t.v),
      t.v,
    );

  async function directive(p: Peer, t: Trip) {
    const hot = p.gh5
      ? Object.fromEntries(
          Object.entries(cells(t)).filter(([k]) => k.startsWith(p.gh5!)),
        )
      : {};
    const jws = await broadcast(
      { leg: t.leg, cells: hot, seq: p.seq + 1, provenance: t.provenance },
      true,
    );
    p.keys.add(t.leg);
    send(p, "hotcells.update", { jws }, t.provenance);
  }

  async function fanoutLocal(t: Trip, a: Alert, recipient?: string) {
    const jws = await broadcast({ ...a, provenance: t.provenance });
    for (const p of peers) {
      if (
        p.me.role === "CIVILIAN_DEVICE" &&
        (recipient ? recipient === p.me.id : p.mode === "virtual")
      ) {
        if (!p.keys.has(t.leg)) await directive(p, t);
        send(p, "alert." + a.stage.toLowerCase(), { jws }, t.provenance);
      }
    }
  }

  async function pushAdvance(recipientId: string, a: Alert) {
    if (a.stage !== "A1" || !vapidConfig()) return;
    try {
      const row = (
        await db.query(
          "SELECT push_endpoint_enc, locale FROM civilian_devices WHERE id=$1 AND push_endpoint_enc IS NOT NULL",
          [recipientId],
        )
      ).rows[0];
      if (!row?.push_endpoint_enc) return;
      const sub = JSON.parse(
        decrypt(row.push_endpoint_enc),
      ) as StoredPushSubscription;
      const hi = row.locale === "hi";
      const body =
        (a.convoyCount ?? 1) > 1
          ? hi
            ? `${a.convoyCount} एम्बुलेंस आ रही हैं। सुरक्षित तरीके से रास्ता दें।`
            : `${a.convoyCount} ambulances approaching. Plan to give way safely.`
          : hi
            ? "एम्बुलेंस आ रही है। सुरक्षित तरीके से रास्ता देने की तैयारी करें।"
            : "Ambulance approaching on your route. Plan to give way safely.";
      await sendWebPush(sub, {
        title: "AmbuPath Alert",
        body,
        leg: a.leg,
        stage: a.stage,
        tag: a.leg,
      });
    } catch {}
  }

  j.emit = async (t, a, recipient) => {
    await fanoutLocal(t, a, recipient);
    if (recipient) void pushAdvance(recipient, a);
    if (process.env.REDIS_PUBSUB === "true" && redis.isReady && !recipient) {
      await redis
        .publish(
          "ap:alerts",
          JSON.stringify({
            origin: nodeId,
            leg: t.leg,
            alert: a,
            provenance: t.provenance,
          }),
        )
        .catch(() => {});
    }
  };

  j.clearPresence = async (t) => {
    // A reroute also clears tracking. The encounter survives until verified
    // exit or a different approved leg.
    ahead.invalidate(t);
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
          provenance: t.provenance,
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
    p.presence = undefined;
    const data = fix.parse(payload);
    const cell = hash(data.point);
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
    const pid = mac(p.me.id + "|" + Math.floor(now / 86400000));
    const source = crypto.randomUUID();
    const fine = hash(data.point, 7);
    const old = await redis.get("presence:" + pid);
    if (old && JSON.parse(old).cell !== fine)
      await redis.zRem("cell7:" + JSON.parse(old).cell, pid);
    await redis
      .multi()
      .set("pid:" + p.me.id, pid, { EX: 20 })
      .set("presence:" + pid, JSON.stringify({ ...data, cell: fine, source }), {
        EX: 20,
      })
      .zAdd("cell7:" + fine, { score: now, value: pid })
      .zRemRangeByScore("cell7:" + fine, 0, now - 20000)
      .expire("cell7:" + fine, 20)
      .exec();

    p.presence = { pid, source };
    let warned = false;
    for (const t of trips) {
      const q = project(t.route, data.point);
      const dir = direction(data.speed < 1.39 ? null : data.heading, q.heading);
      ahead.observe(t, p, data, q);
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
        provenance: t.provenance,
      };
      const d = decide(p.states.get(t.leg) ?? fresh(), input);
      p.states.set(t.leg, d.state);
      for (const a of d.events) {
        if (a.stage === "A1" && !fatigue.allow(pid, t.leg, now / 1000, 1))
          continue;
        if (warned && a.stage !== "CLEAR") continue;
        const enriched: Alert =
          trips.length > 1 && a.stage !== "CLEAR"
            ? { ...a, convoyCount: trips.length }
            : a;
        await j.emit(t, enriched, p.me.id);
        if (t.leg) {
          await db
            .query(
              "INSERT INTO alert_events(leg_id,stage,recipient_tag,cell_gh6,ttr_at_send_s,corridor_len_m,amb_speed_kmh,channel,degraded,decided_at,config_version,provenance) VALUES($1,$2,decode($3,'hex'),$4,$5,$6,$7,'WS',$8,now(),$9,$10)",
              [
                t.leg,
                a.stage,
                mac(t.leg + ":" + pid),
                cell,
                a.ttr,
                a.L,
                t.v * 3.6,
                a.degraded,
                j.config.version,
                t.provenance,
              ],
            )
            .catch(() => {});
        }
      }
      if (d.events.length) warned = true;
    }
  }

  async function evaluateLiveTrip(t: Trip) {
    if (!running(t.phase) || j.halted) return;
    const hot = cells(t);
    for (const p of peers) {
      if (p.me.role !== "CIVILIAN_DEVICE" || p.mode !== "gps" || !p.gh5)
        continue;
      const pid = await redis.get("pid:" + p.me.id);
      if (!pid) continue;
      const raw = await redis.get("presence:" + pid);
      if (!raw) continue;
      const data = JSON.parse(raw);
      const cell = hash(data.point);
      if (!hot[cell]) continue;
      const q = project(t.route, data.point);
      const dir = direction(data.speed < 1.39 ? null : data.heading, q.heading);
      if (p.presence?.source === data.source) ahead.observe(t, p, data, q);
      const d = decide(p.states.get(t.leg) ?? fresh(), {
        ...eventInput(
          t,
          j.config,
          q.at - t.s,
          dir,
          dir === "SAME" ? data.speed : dir === "ONCOMING" ? -data.speed : 0,
          data.accuracy,
        ),
        onPath: q.lateral <= Math.max(25, 2 * data.accuracy),
        provenance: t.provenance,
      });
      p.states.set(t.leg, d.state);
      for (const a of d.events) {
        if (a.stage === "A1" && !fatigue.allow(pid, t.leg, Date.now() / 1000, 1))
          continue;
        await j.emit(t, a, p.me.id);
        if (t.leg) {
          await db
            .query(
              "INSERT INTO alert_events(leg_id,stage,recipient_tag,cell_gh6,ttr_at_send_s,corridor_len_m,amb_speed_kmh,channel,degraded,decided_at,config_version,provenance) VALUES($1,$2,decode($3,'hex'),$4,$5,$6,$7,'WS',$8,now(),$9,$10)",
              [
                t.leg,
                a.stage,
                mac(t.leg + ":" + pid),
                cell,
                a.ttr,
                a.L,
                t.v * 3.6,
                a.degraded,
                j.config.version,
                t.provenance,
              ],
            )
            .catch(() => {});
        }
      }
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
    // A subscription/first fix can arrive while the mode consent check is pending.
    // Preserve wire order so a late callback cannot resurrect a paused driver.
    let inbox = Promise.resolve();
    let queued = 0;
    ws.on("message", (raw) => {
      if (++queued > 32) {
        ws.close();
        return;
      }
      inbox = inbox
        .then(() => receive(raw))
        .finally(() => {
          queued--;
        });
    });
    async function receive(raw: { toString(): string }) {
      if (ws.readyState !== 1) return;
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
          snapshot(peer);
          return;
        }
        const p = peer;
        p.seen = Date.now();
        if (packet.type === "ping") {
          send(p, "pong", {});
          return;
        }

        // Ambulance real-time telemetry ingestion (`amb.position`, `amb.status`)
        if (p.me.role === "AMBULANCE_CREW" && p.me.device && p.me.sub) {
          if (packet.type === "amb.position") {
            const data = fix.parse(packet.payload);
            const active = j.trips.find(
              (t) =>
                !t.auto &&
                t.ambulance === p.me.sub &&
                running(t.phase) &&
                !t.paused,
            );
            if (!active || active.activationDevice !== p.me.device) return;
            ahead.invalidate(active);
            await j.ingestAmbulanceFix(active, data, p.me.id);
            ahead.track(active, p, data);
            await evaluateLiveTrip(active);
            return;
          }
          if (packet.type === "amb.status") {
            const st = ambStatusSchema.parse(packet.payload);
            const active = j.trips.find(
              (t) => !t.auto && t.ambulance === p.me.sub && running(t.phase),
            );
            if (active && active.activationDevice === p.me.device) {
              ahead.invalidate(active);
              active.degraded = st.status !== "ONLINE";
              await push();
            }
            return;
          }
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
          p.presence = undefined;
          p.last = 0;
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
                send(
                  p,
                  "alert.resume",
                  { jws: await broadcast({ ...t.lastAlert, provenance: t.provenance }) },
                  t.provenance,
                );
            }
        }
        if (packet.type === "civ.subscribe" && p.mode === "gps") {
          p.presence = undefined;
          p.gh5 = z
            .string()
            .regex(/^[0-9bcdefghjkmnpqrstuvwxyz]{5}$/)
            .parse(packet.gh5);
          for (const t of j.trips.filter((t) => running(t.phase)))
            await directive(p, t);
        }
        if (packet.type === "presence.clear" && p.mode === "gps") {
          p.presence = undefined;
          await destroyPresence(p.me.id);
        }
        if (packet.type === "presence.update")
          await presence(p, packet.payload);
        if (packet.type === "civ.receipt") {
          const r = civReceiptSchema.parse(packet.payload);
          if (!ahead.receipt(p, r)) return;
          const legId =
            r.leg && z.uuid().safeParse(r.leg).success ? r.leg : null;
          await db
            .query(
              "INSERT INTO alert_receipts(jti,leg_id,spoken,rejected,displayed_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(jti) DO UPDATE SET spoken=EXCLUDED.spoken, rejected=EXCLUDED.rejected",
              [
                r.alert_jti,
                legId,
                r.spoken,
                r.rejected,
                r.displayed_at ? new Date(r.displayed_at) : null,
              ],
            )
            .catch(() => {});
        }
      } catch {
        ws.close();
      }
    }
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
      snapshot(p);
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

  return { push, revoke, peers, alertAhead: ahead.notify.bind(ahead) };
}
