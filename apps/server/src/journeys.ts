import { lab, deviate } from "./scenarios.ts";
import { createPublicKey, randomUUID } from "node:crypto";
import { hospitals, fleet, uuid } from "../../../infra/seeds/delhi.ts";
import {
  type Config,
  type Trip,
  scenes,
  ended,
  running,
  legType,
  type Alert,
  type Triage,
  type Role,
  type Viewer,
  simRoles,
} from "../../../packages/protocol/src/index.ts";
import {
  position,
  bearing,
  length,
  posterior,
} from "../../../packages/core/src/geo.ts";
import { rank } from "../../../packages/core/src/hospital.ts";
import {
  runState,
  startLeg,
  tick,
  assumptions,
  type RunState,
} from "../../sim/src/model.ts";
import { db, redis, save, audit } from "./storage.ts";
import { routes, travelTimes } from "./routing.ts";
import { simulatorKey, sha, sig, valid, mac, nonce } from "./trust.ts";
import { encode, verifyFrame } from "./sms.ts";
import { signText } from "../../../packages/protocol/src/index.ts";
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  ok: unknown,
  message = "INCIDENT_STATE_INVALID",
  status = 409,
): asserts ok {
  if (!ok) throw new ApiError(status, message);
}
export function roles(me: Viewer, ...allowed: Role[]) {
  check(allowed.includes(me.role), "FORBIDDEN", 403);
}
export const newFaults = () => ({
  link: false,
  noise: false,
  congestion: false,
  dropout: false,
  delay: false,
});
export class Journeys {
  models = new Map<string, RunState>();
  config: Config;
  trips: Trip[];
  halted: boolean;
  emit: (t: Trip, a: Alert, recipient?: string) => Promise<void> =
    async () => {};
  clearPresence: (t: Trip) => Promise<void> = async () => {};
  constructor(d: { config: Config; trips: Trip[]; halted: boolean }) {
    this.config = d.config;
    this.trips = d.trips;
    this.halted = d.halted;
    for (const t of this.trips)
      if (running(t.phase)) {
        this.models.set(t.id, runState(t));
        t.paused = true;
        t.degraded = true;
        t.lastAlert = undefined;
      }
  }
  find(id: string) {
    const t = this.trips.find((t) => t.id === id);
    check(t, "NOT_FOUND", 404);
    return t;
  }
  line(t: Trip, text: string) {
    t.timeline.unshift({ text, at: t.elapsed });
    t.timeline = t.timeline.slice(0, 80);
  }
  async record(t: Trip, action: string, actor: string, text: string) {
    this.line(t, text);
    await save(t);
    await audit(actor, action, t.id);
  }
  async create(
    actor: string,
    scene: number,
    ambulance: string,
    auto = false,
    scenario = 1,
    seed = 42,
    mode: Trip["mode"] = "AMBUPATH",
  ) {
    const v = fleet.find((v) => v.id === ambulance);
    check(v && scenes[scene], "Unknown unit or scene", 400);
    check(
      !this.trips.some((t) => t.ambulance === ambulance && !ended(t.phase)),
      "Unit already assigned",
    );
    const location = scenes[scene].point,
      options = await routes(v.point, location);
    const id = randomUUID(),
      seq = (await db.query("SELECT nextval('incident_ref_seq') n")).rows[0].n;
    const ref = "DEL-" + String(seq).padStart(4, "0");
    const t: Trip = {
      id,
      ref,
      ambulance,
      scene: scenes[scene].name,
      location,
      phase: "ASSIGNED",
      request: null,
      auto,
      scenario,
      seed,
      mode,
      created: Date.now(),
      leg: "",
      route: options[0],
      options,
      posteriors: posterior(options, []),
      s: 0,
      elapsed: 0,
      stamp: 0,
      v: 0,
      speed: auto ? 15 : 1,
      eta: Math.round(options[0].duration),
      L: 0,
      gate: null,
      fixAge: 0,
      degraded: false,
      noise: 4,
      sms: 0,
      paused: false,
      rank: [],
      declined: [],
      faults: newFaults(),
      counts: { A1: 0, A2: 0, A3: 0, CLEAR: 0 },
      timeline: [],
      provenance: "SIMULATED",
      version: this.config.version,
    };
    await db.query(
      "INSERT INTO incidents(id,ref,short_ref,status,scene_location,scene_address,created_by,ambulance_id,provenance) VALUES($1,$2,$3,'ASSIGNED',ST_MakePoint($4,$5)::geography,$6,$7,$8,'SIMULATED')",
      [id, ref, seq, ...location, t.scene, actor, ambulance],
    );
    if (auto) {
      t.runId = randomUUID();
      await db.query(
        "INSERT INTO sim_runs(id,scenario_id,seed,config_version,mode,assumptions,status,started_at) VALUES($1,$2,$3,$4,$5,$6,'RUNNING',now())",
        [t.runId, uuid(399 + scenario), seed, t.version, mode, assumptions],
      );
    }
    if (auto) await lab(t);
    this.trips.unshift(t);
    await this.record(
      t,
      "INCIDENT_ASSIGNED",
      actor,
      "Incident created · " + v.call + " assigned",
    );
    return t;
  }
  async request(
    t: Trip,
    actor: string,
    device?: string,
    signature?: string,
    n?: string,
    ts?: number,
  ) {
    check(
      !t.request &&
        (t.phase === "ASSIGNED" ||
          (t.phase === "ON_SCENE" && t.destination && t.ack === "ACCEPTED")),
    );
    const leg = legType(t);
    if (t.auto) {
      const challenge = nonce(),
        time = Date.now(),
        body = signText(t.id, leg, challenge, time, "sim");
      const signature = sig(body, simulatorKey);
      check(valid(body, signature, createPublicKey(simulatorKey)));
      t.signature = signature;
      t.nonce = challenge;
    } else {
      check(
        device && signature && n && ts && Math.abs(Date.now() - ts) < 60000,
        "SIGNATURE_INVALID",
        401,
      );
      const d = (
        await db.query(
          "SELECT d.* FROM devices d JOIN crew_sessions s ON s.device_id=d.id WHERE d.id=$1 AND d.status='ACTIVE' AND d.ambulance_id=$2 AND s.user_id=$3 AND s.ended_at IS NULL",
          [device, t.ambulance, actor],
        )
      ).rows[0];
      check(
        d &&
          valid(
            signText(t.id, leg, n, ts, device),
            signature,
            createPublicKey({ format: "jwk", key: d.public_key_jwk }),
          ),
        "SIGNATURE_INVALID",
        401,
      );
      check(
        (await redis.getDel("nonce:" + device + ":" + n)) === actor,
        "REPLAY_DETECTED",
      );
      t.signature = signature;
      t.nonce = n;
      t.activationDevice = device;
    }
    t.request = actor;
    t.stamp = t.elapsed;
    await this.record(
      t,
      "ACTIVATION_REQUESTED",
      actor,
      "Crew signature verified · awaiting dispatch",
    );
  }
  async approve(t: Trip, actor: string) {
    check(
      t.request &&
        t.signature &&
        t.nonce &&
        !this.halted &&
        ["ASSIGNED", "ON_SCENE"].includes(t.phase),
    );
    if (!t.auto) {
      check(actor !== t.request, "Separate dispatcher required", 403);
      check(
        (
          await db.query(
            "SELECT d.id FROM devices d JOIN crew_sessions s ON d.id=s.device_id WHERE d.id=$1 AND d.status='ACTIVE' AND s.ended_at IS NULL AND s.user_id=$2",
            [t.activationDevice, t.request],
          )
        ).rowCount,
        "DEVICE_REVOKED",
        403,
      );
    }
    const leg = legType(t);
    if (leg === "TO_HOSPITAL") {
      check(t.destination && t.ack === "ACCEPTED");
      const target = hospitals.find((h) => h.id === t.destination)!;
      t.options = await routes(t.location, target.point);
      t.route = t.options[0];
      t.posteriors = posterior(t.options, []);
    }
    if (t.convoy) t.convoy = { s: 0, v: 0 };
    t.leg = randomUUID();
    const line =
      "LINESTRING(" + t.route.points.map((p) => p.join(" ")).join(",") + ")";
    await db.query(
      "INSERT INTO incident_legs(id,incident_id,leg_type,origin,destination,planned_route,emergency_mode_at,activation_device_id,activation_signature,activation_nonce,config_version,provenance) VALUES($1,$2,$3,ST_StartPoint($4::geometry)::geography,ST_EndPoint($4::geometry)::geography,$4::geography,now(),$5,$6,$7,$8,'SIMULATED')",
      [
        t.leg,
        t.id,
        leg,
        "SRID=4326;" + line,
        t.activationDevice || null,
        Buffer.from(t.signature, "base64url"),
        t.nonce,
        this.config.version,
      ],
    );
    t.paused = false;
    t.request = null;
    t.signature = undefined;
    t.nonce = undefined;
    t.phase = leg === "TO_SCENE" ? "EN_ROUTE_SCENE" : "TRANSPORTING";
    startLeg(t, this.config);
    this.models.set(t.id, runState(t));
    await this.record(
      t,
      "EMERGENCY_ACTIVATED",
      actor,
      "Dispatcher approved · " +
        (leg === "TO_SCENE" ? "en route to scene" : "transporting to hospital"),
    );
  }
  async score(t: Trip) {
    check(t.triage);
    const times = await travelTimes(t.location, hospitals);
    if (t.faults.congestion) for (const id in times) times[id] *= 1.7;
    t.rank = rank(t.triage, hospitals, times, t.declined, Date.now());
    await db.query(
      "INSERT INTO hospital_recommendations(incident_id,algo_version,config_version,inputs,ranked,excluded) VALUES($1,'rules-1',$2,$3,$4,$5)",
      [
        t.id,
        this.config.version,
        t.triage,
        JSON.stringify(t.rank.filter((r) => !r.excluded.length)),
        JSON.stringify(t.rank.filter((r) => r.excluded.length)),
      ],
    );
  }
  async triage(t: Trip, data: Triage, actor: string) {
    check(t.phase === "ON_SCENE" && !t.destination);
    t.triage = data;
    await this.score(t);
    await db.query(
      "INSERT INTO triage_records(incident_id,triage_category,complaint,age_band,sex,flags,vitals,provenance) VALUES($1,$2,$3,$4,$5,$6,$7,'SIMULATED') ON CONFLICT(incident_id) DO UPDATE SET triage_category=$2,complaint=$3,age_band=$4,sex=$5,flags=$6,vitals=$7,recorded_at=now()",
      [
        t.id,
        data.category,
        data.complaint,
        data.age,
        data.sex,
        data.flags,
        data.vitals ?? null,
      ],
    );
    t.stamp = t.elapsed;
    await this.record(
      t,
      "TRIAGE_SAVED",
      actor,
      "Triage saved · destinations ranked",
    );
  }
  async select(t: Trip, id: string, actor: string) {
    check(t.phase === "ON_SCENE" && t.triage && !t.destination);
    await this.score(t);
    const r = t.rank.find((h) => h.id === id);
    check(
      r && !r.excluded.length,
      "Hospital unavailable · review recommendations",
    );
    await db.query(
      "INSERT INTO hospital_notifications(incident_id,hospital_id,payload,eta_seconds,channel,provenance) VALUES($1,$2,$3,$4,'WS','SIMULATED')",
      [t.id, id, t.triage, Math.round(r.eta)],
    );
    t.destination = id;
    t.ack = "PENDING";
    t.stamp = t.elapsed;
    t.eta = Math.round(r.eta);
    await this.record(
      t,
      "HOSPITAL_SELECTED",
      actor,
      "Pre-alert sent · " + hospitals.find((h) => h.id === id)!.name,
    );
  }
  async ack(
    t: Trip,
    status: "ACCEPTED" | "DECLINED",
    actor: string,
    reason = "",
  ) {
    check(t.phase === "ON_SCENE" && t.destination && t.ack === "PENDING");
    await db.query(
      "UPDATE hospital_notifications SET ack_status=$1,ack_at=now(),decline_reason=$2 WHERE incident_id=$3 AND hospital_id=$4 AND ack_status='PENDING'",
      [status, reason, t.id, t.destination],
    );
    t.ack = status;
    t.stamp = t.elapsed;
    if (status === "DECLINED") {
      t.declined.push(t.destination);
      t.destination = undefined;
      await this.score(t);
    }
    await this.record(
      t,
      "HOSPITAL_" + status,
      actor,
      status === "ACCEPTED"
        ? "Hospital accepted · ready for transport"
        : "Hospital declined · recommendations updated",
    );
  }
  async clear(t: Trip) {
    await this.clearPresence(t);
    if (t.lastAlert && t.lastAlert.stage !== "CLEAR") {
      t.lastAlert = { ...t.lastAlert, stage: "CLEAR", gap: 0, ttr: 0 };
      t.counts.CLEAR++;
      await this.emit(t, t.lastAlert);
    }
    this.models.delete(t.id);
  }
  async finish(t: Trip, actor: string, cancel = false) {
    check(!ended(t.phase) && (cancel || t.phase === "AT_HOSPITAL"));
    await this.clear(t);
    t.phase = cancel ? "CANCELLED" : "CLOSED";
    t.request = null;
    t.eta = 0;
    t.degraded = false;
    if (t.runId)
      await db.query(
        "UPDATE sim_runs SET status=$2,finished_at=now() WHERE id=$1",
        [t.runId, cancel ? "STOPPED" : "DONE"],
      );
    await this.record(
      t,
      t.phase,
      actor,
      cancel ? "Response stopped" : "Handover complete · incident closed",
    );
  }
  async arrive(t: Trip, actor: string) {
    check(running(t.phase));
    await this.clear(t);
    t.phase = t.phase === "EN_ROUTE_SCENE" ? "ON_SCENE" : "AT_HOSPITAL";
    t.s = length(t.route);
    if (t.convoy) t.convoy.s = t.s;
    t.eta = 0;
    t.stamp = t.elapsed;
    t.v = 0;
    t.degraded = false;
    t.gate = null;
    t.L = 0;
    await this.record(
      t,
      t.phase,
      actor,
      t.phase === "ON_SCENE" ? "Arrived at scene" : "Arrived at hospital",
    );
  }
  async sms(t: Trip, m: RunState) {
    const incident = Number(t.ref.split("-")[1]),
      point = position(t.route, m.trueS);
    const ts = Math.floor(Date.now() / 1000),
      device = 1;
    const frame = encode(
      {
        type: 1,
        device,
        ts,
        counter: ++m.counter,
        incident,
        point,
        speed: t.v,
        heading: bearing(point, position(t.route, m.trueS + 10)),
        status: t.phase === "TRANSPORTING" ? 3 : 1,
        flags: 1,
      },
      simulatorKey,
    );
    const key = "sms:" + t.leg;
    const seen = JSON.parse((await redis.get(key)) || '{"high":0,"bits":0}');
    const verified = verifyFrame(
      frame,
      createPublicKey(simulatorKey),
      device,
      incident,
      seen,
      ts,
    );
    await redis.set(key, JSON.stringify(seen), { EX: 86400 });
    await db.query(
      "INSERT INTO sms_messages(direction,frame_type,counter,frame_ts,signature_valid,parsed,raw_hash,gateway,provenance) VALUES('INBOUND','POSITION',$1,now(),true,$2,$3,'SIMULATED','SIMULATED')",
      [verified.count, verified, Buffer.from(sha(frame), "hex")],
    );
    t.sms++;
    m.lastFix = m.trueS;
    m.delay = m.age;
    this.line(t, "Simulated SMS · signed frame verified");
  }
  async transition(t: Trip) {
    if (!t.auto || this.halted) return;
    const dt = t.elapsed - t.stamp;
    if (
      t.phase === "ASSIGNED" ||
      (t.phase === "ON_SCENE" && t.ack === "ACCEPTED")
    ) {
      if (dt >= 20 && !t.request) await this.request(t, "sim");
      else if (dt >= 30 && t.request) await this.approve(t, "sim");
    } else if (t.phase === "ON_SCENE" && dt >= 30) {
      if (!t.triage)
        await this.triage(
          t,
          {
            category: "IMMEDIATE",
            complaint: "STROKE",
            age: "ADULT",
            sex: "U",
            flags: ["STROKE_TEAM"],
          },
          "sim",
        );
      else if (!t.destination) {
        const best = t.rank.find((h) => !h.excluded.length);
        if (best) await this.select(t, best.id, "sim");
        else {
          t.paused = true;
          this.line(t, "No eligible hospital · review capacity");
        }
      } else if (t.ack === "PENDING")
        await this.ack(
          t,
          t.scenario === 12 && !t.declined.length ? "DECLINED" : "ACCEPTED",
          "sim",
        );
    } else if (t.phase === "AT_HOSPITAL" && dt >= 30)
      await this.finish(t, "sim");
  }
  async advance(t: Trip) {
    if (t.paused || ended(t.phase)) return;
    t.version = this.config.version;
    const rows: any[] = [];
    for (let i = 0; i < t.speed && !ended(t.phase) && !t.paused; i++) {
      t.elapsed++;
      if (!running(t.phase)) {
        await this.transition(t);
        continue;
      }
      const m = this.models.get(t.id)!;
      const was = t.degraded;
      const step = tick(t, m, this.config, !this.halted);
      if (
        t.scenario === 5 &&
        t.phase === "EN_ROUTE_SCENE" &&
        t.forkAt &&
        t.options[1] &&
        t.s >= t.forkAt
      ) {
        await deviate(t);
        if (t.posteriors[0] < 0.1) {
          await this.clear(t);
          this.models.set(t.id, runState(t));
        } else {
          m.trueS = t.s;
          m.lastFix = t.s;
        }
        this.line(t, "Alternative route selected · trace updated");
      }
      if (was !== t.degraded) {
        this.line(
          t,
          t.degraded
            ? "Fix unreliable · A2 and A3 suspended"
            : "Location restored",
        );
        await audit("sim", t.degraded ? "DEGRADED" : "RECOVERED", t.id);
      }
      if (step.sendSms && !t.faults.delay) await this.sms(t, m);
      for (const ev of step.events) {
        rows.push([t.elapsed, ev.id, ev.alert]);
        if (ev.id === 0) {
          this.line(t, "Demo driver · " + ev.alert.stage);
          await this.emit(t, ev.alert);
        }
      }
      if (step.arrived) await this.arrive(t, "sim");
    }
    if (rows.length) {
      await db.query(
        "INSERT INTO alert_events(leg_id,stage,recipient_tag,ttr_at_send_s,corridor_len_m,amb_speed_kmh,channel,degraded,decided_at,config_version,provenance) SELECT (x->2->>'leg')::uuid,(x->2->>'stage')::alert_stage_t,decode(x->>3,'hex'),(x->2->>'ttr')::int,(x->2->>'L')::int,$2,'WS',(x->2->>'degraded')::bool,now(),$3,'SIMULATED' FROM jsonb_array_elements($1) x",
        [
          JSON.stringify(
            rows.map((row) => [...row, mac(row[2].leg + ":" + row[1])]),
          ),
          t.v * 3.6,
          this.config.version,
        ],
      );
    }
    if (t.leg && running(t.phase)) {
      const p = position(t.route, t.s);
      await db.query(
        "INSERT INTO ambulance_positions(ambulance_id,leg_id,ts,geom,speed_mps,source,provenance) VALUES($1,$2,clock_timestamp(),ST_MakePoint($3,$4)::geography,$5,$6,'SIMULATED')",
        [t.ambulance, t.leg, ...p, t.v, t.fixAge ? "DEAD_RECKONED" : "GPS"],
      );
    }
    if (t.runId)
      await db.query(
        "INSERT INTO sim_events(run_id,seq,t_ms,type,payload) VALUES($1,$2,$3,'tick',$4) ON CONFLICT DO NOTHING",
        [
          t.runId,
          t.elapsed,
          t.elapsed * 1000,
          {
            phase: t.phase,
            s: t.s,
            counts: t.counts,
            events: rows,
            faults: t.faults,
            provenance: "SIMULATED",
          },
        ],
      );
    await save(t);
  }
  view(me: Viewer) {
    const role = me.role,
      ops =
        simRoles.includes(role) ||
        role === "DISPATCHER" ||
        role === "AUTHORITY_SUPERVISOR";
    const trips = this.trips
      .filter(
        (t) =>
          ops ||
          role === "CIVILIAN_DEVICE" ||
          (role === "HOSPITAL_STAFF" && t.destination === me.hospital) ||
          (role === "AMBULANCE_CREW" && (!me.sub || t.ambulance === me.sub)),
      )
      .slice(0, 30)
      .map((t) => {
        const obj = {
          ...t,
          options: [],
          signature: undefined,
          activationDevice: undefined,
          nonce: undefined,
          request: t.request ? "pending" : null,
          lastAlert: undefined,
        };
        if (role === "CIVILIAN_DEVICE")
          return {
            id: t.id,
            auto: t.auto,
            phase: t.phase,
            leg: t.leg,
            noise: t.noise,
            fixAge: t.fixAge,
            degraded: t.degraded,
            paused: t.paused,
            provenance: t.provenance,
          };
        if (role === "HOSPITAL_STAFF")
          return {
            id: t.id,
            ref: t.ref,
            ambulance: t.ambulance,
            triage: t.triage,
            eta: t.eta,
            ack: t.ack,
            phase: t.phase,
            auto: t.auto,
            provenance: t.provenance,
          };
        if (
          role === "AUTHORITY_SUPERVISOR" ||
          role === "SIM_OPERATOR" ||
          (role === "AMBULANCE_CREW" && !me.device)
        ) {
          obj.triage = undefined;
          obj.rank = [];
        }
        return obj;
      });
    return {
      me,
      trips,
      fleet: role === "CIVILIAN_DEVICE" ? [] : fleet,
      hospitals:
        role === "CIVILIAN_DEVICE"
          ? []
          : role === "HOSPITAL_STAFF"
            ? hospitals.filter((h) => h.id === me.hospital)
            : hospitals,
      config: this.config,
      halted: this.halted,
      serverTime: Date.now(),
      active: this.trips.filter((t) => !ended(t.phase)).length,
      source: "OSRM",
      infrastructure: redis.isReady,
      provenance: "SIMULATED",
    };
  }
}
