import { lab, deviate } from "./scenarios.ts";
import { createPublicKey, randomInt, randomUUID } from "node:crypto";
import { uuid } from "../../../infra/seeds/delhi.ts";
import {
  type Config,
  type Trip,
  type Hospital,
  type Vehicle,
  type Fix,
  scenes,
  ended,
  running,
  legType,
  type Alert,
  type Triage,
  type Role,
  type Viewer,
  simRoles,
  signText,
} from "../../../packages/protocol/src/index.ts";
import {
  position,
  bearing,
  length,
  posterior,
  project,
} from "../../../packages/core/src/geo.ts";
import { corridor } from "../../../packages/core/src/engine.ts";
import { rank } from "../../../packages/core/src/hospital.ts";
import {
  runState,
  startLeg,
  tick,
  prediction,
  assumptions,
  type RunState,
} from "../../sim/src/model.ts";
import { db, redis, save, audit } from "./storage.ts";
import { routes, travelTimes } from "./routing.ts";
import { simulatorKey, sha, sig, valid, mac, nonce, encrypt } from "./trust.ts";
import {
  encode,
  verifyFrame,
  parseFrameHeader,
  formatHospitalPreAlertSms,
  createSmsGateway,
  type SmsGateway,
} from "./sms.ts";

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
  hospitals: Hospital[];
  fleet: Vehicle[];
  halted: boolean;
  smsGateway: SmsGateway;
  emit: (t: Trip, a: Alert, recipient?: string) => Promise<void> =
    async () => {};
  clearPresence: (t: Trip) => Promise<void> = async () => {};

  constructor(d: {
    config: Config;
    trips: Trip[];
    halted: boolean;
    hospitals: Hospital[];
    fleet: Vehicle[];
  }) {
    this.config = d.config;
    this.trips = d.trips;
    this.halted = d.halted;
    this.hospitals = d.hospitals;
    this.fleet = d.fleet;
    this.smsGateway = createSmsGateway();
    for (const t of this.trips) {
      if (running(t.phase)) {
        this.models.set(t.id, runState(t));
        t.paused = true;
        t.degraded = true;
        t.lastAlert = undefined;
      }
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
    target: { scene?: number; location?: [number, number]; address?: string },
    ambulance: string,
    auto = false,
    scenario = 1,
    seed = 42,
    mode: Trip["mode"] = "AMBUPATH",
  ) {
    const v = this.fleet.find((v) => v.id === ambulance);
    check(v, "Unknown unit", 400);
    const preset =
      target.scene !== undefined ? scenes[target.scene] : undefined;
    const location = target.location ?? preset?.point;
    const sceneName =
      target.address ??
      preset?.name ??
      (location
        ? `${location[1].toFixed(4)}, ${location[0].toFixed(4)}`
        : "");
    check(location && sceneName, "Unknown location", 400);
    check(
      !this.trips.some((t) => t.ambulance === ambulance && !ended(t.phase)),
      "Unit already assigned",
    );
    const options = await routes(v.point, location);
    const id = randomUUID();
    const seq = (await db.query("SELECT nextval('incident_ref_seq') n")).rows[0]
      .n;
    const ref = "DEL-" + String(seq).padStart(4, "0");
    const prov: Trip["provenance"] = auto ? "SIMULATED" : "LIVE";
    const t: Trip = {
      id,
      ref,
      ambulance,
      scene: sceneName,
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
      provenance: prov,
      version: this.config.version,
    };
    await db.query(
      "INSERT INTO incidents(id,ref,short_ref,status,scene_location,scene_address,created_by,ambulance_id,provenance) VALUES($1,$2,$3,'ASSIGNED',ST_MakePoint($4,$5)::geography,$6,$7,$8,$9)",
      [id, ref, seq, ...location, t.scene, actor, ambulance, prov],
    );
    if (auto) {
      t.runId = randomUUID();
      await db.query(
        "INSERT INTO sim_runs(id,scenario_id,seed,config_version,mode,assumptions,status,started_at) VALUES($1,$2,$3,$4,$5,$6,'RUNNING',now())",
        [t.runId, uuid(399 + scenario), seed, t.version, mode, assumptions],
      );
      await lab(t);
    }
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
            "SELECT d.id FROM devices d JOIN crew_sessions s ON s.device_id=d.id WHERE d.id=$1 AND d.status='ACTIVE' AND s.ended_at IS NULL AND s.user_id=$2",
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
      const target = this.hospitals.find((h) => h.id === t.destination)!;
      t.options = await routes(t.location, target.point);
      t.route = t.options[0];
      t.posteriors = posterior(t.options, []);
    }
    if (t.convoy) t.convoy = { s: 0, v: 0 };
    t.leg = randomUUID();
    const line =
      "LINESTRING(" + t.route.points.map((p) => p.join(" ")).join(",") + ")";
    await db.query(
      "INSERT INTO incident_legs(id,incident_id,leg_type,origin,destination,planned_route,emergency_mode_at,activation_device_id,activation_signature,activation_nonce,config_version,provenance) VALUES($1,$2,$3,ST_StartPoint($4::geometry)::geography,ST_EndPoint($4::geometry)::geography,$4::geography,now(),$5,$6,$7,$8,$9)",
      [
        t.leg,
        t.id,
        leg,
        "SRID=4326;" + line,
        t.activationDevice || null,
        Buffer.from(t.signature, "base64url"),
        t.nonce,
        this.config.version,
        t.provenance,
      ],
    );
    t.paused = false;
    t.request = null;
    t.signature = undefined;
    t.nonce = undefined;
    t.lastFixTs = Date.now();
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
    const times = await travelTimes(t.location, this.hospitals);
    if (t.faults.congestion) for (const id in times) times[id] *= 1.7;
    t.rank = rank(t.triage, this.hospitals, times, t.declined, Date.now());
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
    const { notes, ...safeFields } = data;
    const notesEnc = notes ? encrypt(notes) : null;
    await db.query(
      "INSERT INTO triage_records(incident_id,triage_category,complaint,age_band,sex,flags,vitals,notes_enc,recorded_by,provenance) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(incident_id) DO UPDATE SET triage_category=$2,complaint=$3,age_band=$4,sex=$5,flags=$6,vitals=$7,notes_enc=$8,recorded_at=now()",
      [
        t.id,
        safeFields.category,
        safeFields.complaint,
        safeFields.age,
        safeFields.sex,
        safeFields.flags,
        safeFields.vitals ?? null,
        notesEnc,
        actor === "sim" ? null : actor,
        t.provenance,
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
    const ackCode = String(randomInt(1000, 9999));
    const channel =
      this.smsGateway.provenance === "LIVE" ? "WS" : "WS";
    const { notes: _notes, ...minimalTriage } = t.triage;
    const inserted = (
      await db.query(
        "INSERT INTO hospital_notifications(incident_id,hospital_id,payload,eta_seconds,channel,ack_code,provenance) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [t.id, id, minimalTriage, Math.round(r.eta), channel, ackCode, t.provenance],
      )
    ).rows[0];
    const hospital = this.hospitals.find((h) => h.id === id)!;
    // Also dispatch SMS fallback pre-alert when hospital phone is available.
    if (hospital.phone || t.auto) {
      const text = formatHospitalPreAlertSms(
        t.ref,
        t.triage,
        r.eta,
        ackCode,
      );
      const sent = await this.smsGateway
        .send(hospital.phone || "simulated-duty-line", text)
        .catch(() => null);
      if (sent) {
        await db.query(
          "INSERT INTO sms_messages(direction,hospital_id,frame_type,raw_hash,gateway,gateway_msg_id,delivery_status,provenance) VALUES('OUTBOUND',$1,'STATUS',$2,$3,$4,'QUEUED',$5)",
          [
            id,
            Buffer.from(sha(text), "hex"),
            this.smsGateway.provenance === "LIVE" ? "AGGREGATOR" : "SIMULATED",
            sent.id,
            this.smsGateway.provenance,
          ],
        );
      }
    }
    t.destination = id;
    t.notificationId = inserted.id;
    t.ack = "PENDING";
    t.ackMethod = undefined;
    t.stamp = t.elapsed;
    t.eta = Math.round(r.eta);
    await this.record(
      t,
      "HOSPITAL_SELECTED",
      actor,
      "Pre-alert sent · " + hospital.name,
    );
  }

  async ack(
    t: Trip,
    status: "ACCEPTED" | "DECLINED",
    actor: string,
    reason = "",
    method: "APP" | "SMS" = "APP",
  ) {
    check(t.phase === "ON_SCENE" && t.destination && t.ack === "PENDING");
    await db.query(
      "UPDATE hospital_notifications SET ack_status=$1,ack_at=now(),ack_by=$2,decline_reason=$3 WHERE incident_id=$4 AND hospital_id=$5 AND ack_status='PENDING'",
      [status, actor === "sim" || actor === "sms" ? null : actor, reason, t.id, t.destination],
    );
    t.ack = status;
    t.ackMethod = method;
    t.stamp = t.elapsed;
    if (status === "DECLINED") {
      t.declined.push(t.destination);
      t.destination = undefined;
      t.notificationId = undefined;
      await this.score(t);
    }
    await this.record(
      t,
      "HOSPITAL_" + status,
      actor,
      status === "ACCEPTED"
        ? `Hospital accepted (${method}) · ready for transport`
        : `Hospital declined (${method}) · recommendations updated`,
    );
  }

  async ackByCode(
    code: string,
    status: "ACCEPTED" | "DECLINED",
    reason: string,
  ) {
    const row = (
      await db.query(
        "SELECT id, incident_id, hospital_id FROM hospital_notifications WHERE ack_code=$1 AND ack_status='PENDING' ORDER BY sent_at DESC LIMIT 1",
        [code],
      )
    ).rows[0];
    check(row, "NOT_FOUND", 404);
    const t = this.find(row.incident_id);
    await this.ack(t, status, "sms", reason, "SMS");
    return { incident_id: t.id, status };
  }

  async ingestAmbulanceFix(t: Trip, data: Fix, actor: string) {
    check(running(t.phase));
    const q = project(t.route, data.point);
    const now = Date.now();
    t.lastFixTs = now;
    t.fixAge = Math.max(0, Math.round((now - data.ts) / 1000));
    t.noise = Math.round(data.accuracy);
    t.s = q.at;
    t.v = t.v ? 0.7 * t.v + 0.3 * data.speed : data.speed;
    t.degraded = t.fixAge >= 10 || data.accuracy > 50;
    t.L = corridor(t.v, 30, data.accuracy, false, this.config);
    prediction(t, this.config);
    if (t.leg) {
      await db.query(
        "INSERT INTO ambulance_positions(ambulance_id,leg_id,ts,geom,speed_mps,heading_deg,accuracy_m,source,provenance) VALUES($1,$2,clock_timestamp(),ST_MakePoint($3,$4)::geography,$5,$6,$7,'GPS',$8)",
        [
          t.ambulance,
          t.leg,
          data.point[0],
          data.point[1],
          data.speed,
          data.heading,
          data.accuracy,
          t.provenance,
        ],
      );
    }
    if (t.options.length > 1 && q.lateral > 40) {
      const p = posterior(t.options, [data.point]);
      t.posteriors = p;
      const best = p.indexOf(Math.max(...p));
      if (best > 0 && p[0] < 0.1) {
        await this.clear(t);
        t.route = t.options[best];
        t.s = project(t.route, data.point).at;
        this.line(t, "Route updated from live ambulance trace");
      }
    }
    await save(t);
    await audit(actor, "AMBULANCE_FIX", t.id, { degraded: t.degraded });
  }

  async processInboundSmsFrame(
    text: string,
    gateway: "SIMULATED" | "ANDROID_BRIDGE" | "AGGREGATOR",
    gatewayMsgId?: string,
  ) {
    const hdr = parseFrameHeader(text);
    const device = (
      await db.query(
        "SELECT id, ambulance_id, public_key_jwk, status, sms_counter_high, sms_counter_window FROM devices WHERE short_id=$1",
        [hdr.device],
      )
    ).rows[0];
    if (!device || device.status !== "ACTIVE") {
      await db.query(
        "INSERT INTO sms_messages(direction,frame_type,counter,frame_ts,signature_valid,raw_hash,gateway,gateway_msg_id,provenance) VALUES('INBOUND',$1,$2,to_timestamp($3),false,$4,$5,$6,$7)",
        [
          ["", "POSITION", "STATUS", "ACTIVATION", "TRIAGE_CODE"][hdr.type],
          hdr.counter,
          hdr.ts,
          Buffer.from(sha(text), "hex"),
          gateway,
          gatewayMsgId ?? null,
          gateway === "SIMULATED" ? "SIMULATED" : "LIVE",
        ],
      );
      throw new ApiError(401, "SIGNATURE_INVALID");
    }

    const trip = this.trips.find(
      (x) =>
        Number(x.ref.split("-")[1]) === hdr.incident &&
        x.ambulance === device.ambulance_id &&
        !ended(x.phase),
    );
    check(trip, "NOT_FOUND", 404);

    const seen = {
      high: Number(device.sms_counter_high || 0),
      bits: Number(device.sms_counter_window || 0),
    };
    const nowSec = Math.floor(Date.now() / 1000);
    let parsed;
    try {
      parsed = verifyFrame(
        text,
        createPublicKey({ format: "jwk", key: device.public_key_jwk }),
        hdr.device,
        hdr.incident,
        seen,
        nowSec,
      );
    } catch (e) {
      const msg = (e as Error).message;
      await db.query(
        "INSERT INTO sms_messages(direction,device_id,frame_type,counter,frame_ts,signature_valid,replay_rejected,raw_hash,gateway,gateway_msg_id,provenance) VALUES('INBOUND',$1,$2,$3,to_timestamp($4),$5,$6,$7,$8,$9,$10)",
        [
          device.id,
          ["", "POSITION", "STATUS", "ACTIVATION", "TRIAGE_CODE"][hdr.type],
          hdr.counter,
          hdr.ts,
          msg !== "SIGNATURE_INVALID",
          msg === "REPLAY_DETECTED",
          Buffer.from(sha(text), "hex"),
          gateway,
          gatewayMsgId ?? null,
          gateway === "SIMULATED" ? "SIMULATED" : "LIVE",
        ],
      );
      throw new ApiError(msg === "REPLAY_DETECTED" ? 409 : 401, msg);
    }

    await db.query(
      "UPDATE devices SET sms_counter_high=$2, sms_counter_window=$3, last_seen_at=now() WHERE id=$1",
      [device.id, seen.high, seen.bits],
    );
    await db.query(
      "INSERT INTO sms_messages(direction,device_id,frame_type,counter,frame_ts,signature_valid,stale,parsed,raw_hash,gateway,gateway_msg_id,provenance) VALUES('INBOUND',$1,$2,$3,to_timestamp($4),true,$5,$6,$7,$8,$9,$10)",
      [
        device.id,
        ["", "POSITION", "STATUS", "ACTIVATION", "TRIAGE_CODE"][parsed.type],
        parsed.count,
        parsed.ts,
        parsed.stale,
        parsed,
        Buffer.from(sha(text), "hex"),
        gateway,
        gatewayMsgId ?? null,
        gateway === "SIMULATED" ? "SIMULATED" : "LIVE",
      ],
    );

    trip.sms++;
    if (parsed.point && running(trip.phase)) {
      const q = project(trip.route, parsed.point);
      trip.s = q.at;
      trip.v = parsed.speed;
      trip.lastFixTs = parsed.ts * 1000;
      trip.fixAge = Math.max(0, nowSec - parsed.ts);
      trip.degraded = true; // SMS mode keeps A2 suspended until WS recovers.
      if (trip.leg) {
        await db.query(
          "INSERT INTO ambulance_positions(ambulance_id,leg_id,ts,geom,speed_mps,heading_deg,source,provenance) VALUES($1,$2,to_timestamp($3),ST_MakePoint($4,$5)::geography,$6,$7,'SMS',$8) ON CONFLICT DO NOTHING",
          [
            trip.ambulance,
            trip.leg,
            parsed.ts,
            parsed.point[0],
            parsed.point[1],
            parsed.speed,
            parsed.heading,
            gateway === "SIMULATED" ? "SIMULATED" : "LIVE",
          ],
        );
      }
      this.line(trip, "Verified SMS position frame received");
      await save(trip);
    }
    return {
      incident_id: trip.id,
      type: parsed.type,
      counter: parsed.count,
      stale: parsed.stale,
    };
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
    const incident = Number(t.ref.split("-")[1]);
    const pt = position(t.route, m.trueS);
    const ts = Math.floor(Date.now() / 1000);
    const device = 1;
    const frame = encode(
      {
        type: 1,
        device,
        ts,
        counter: ++m.counter,
        incident,
        point: pt,
        speed: t.v,
        heading: bearing(pt, position(t.route, m.trueS + 10)),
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
      "INSERT INTO sms_messages(direction,frame_type,counter,frame_ts,signature_valid,parsed,raw_hash,gateway,delivery_status,provenance) VALUES('INBOUND','POSITION',$1,to_timestamp($2),true,$3,$4,'SIMULATED','DELIVERED','SIMULATED')",
      [verified.count, verified.ts, verified, Buffer.from(sha(frame), "hex")],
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
    // Live manual ambulance trips are driven by WS `amb.position` or SMS frames, not synthetic tick movement.
    if (!t.auto) {
      if (
        running(t.phase) &&
        t.lastFixTs &&
        Date.now() - t.lastFixTs > 15_000 &&
        !t.degraded
      ) {
        t.degraded = true;
        t.fixAge = Math.round((Date.now() - t.lastFixTs) / 1000);
        this.line(t, "Telemetry stale (>15 s) · A2 and A3 suspended");
        await save(t);
        await audit("system", "DEGRADED", t.id);
      }
      return;
    }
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
        const enriched =
          t.convoy && ev.alert.stage !== "CLEAR"
            ? { ...ev.alert, convoyCount: 2 }
            : ev.alert;
        rows.push([t.elapsed, ev.id, enriched]);
        if (ev.id === 0) {
          this.line(
            t,
            (enriched.convoyCount ?? 1) > 1
              ? `Probe driver · ${enriched.stage} (convoy ×${enriched.convoyCount})`
              : "Probe driver · " + enriched.stage,
          );
          await this.emit(t, enriched);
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
    const role = me.role;
    const ops =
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
            notificationId: t.notificationId,
            ref: t.ref,
            ambulance: t.ambulance,
            triage: t.triage,
            eta: t.eta,
            ack: t.ack,
            ackMethod: t.ackMethod,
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
    const anySim = trips.some((t) => t.provenance === "SIMULATED");
    return {
      me,
      trips,
      fleet: role === "CIVILIAN_DEVICE" ? [] : this.fleet,
      hospitals:
        role === "CIVILIAN_DEVICE"
          ? []
          : role === "HOSPITAL_STAFF"
            ? this.hospitals.filter((h) => h.id === me.hospital)
            : this.hospitals,
      config: this.config,
      halted: this.halted,
      serverTime: Date.now(),
      active: this.trips.filter((t) => !ended(t.phase)).length,
      source: "OSRM",
      infrastructure: redis.isReady,
      provenance: anySim && trips.length ? "SIMULATED" : "LIVE",
    };
  }
}
