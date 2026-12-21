import Fastify, { type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import rate from "@fastify/rate-limit";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  createReadStream,
} from "node:fs";
import { extname } from "node:path";
import { z } from "zod";
import { performance } from "node:perf_hooks";
import { identity, authenticate } from "./auth.ts";
import {
  init,
  db,
  redis,
  capacity,
  tx,
  audit,
  verifyAudit,
  keyRecord,
  save,
  isProd,
  allowSimulation,
} from "./storage.ts";
import { Journeys, check, roles, ApiError } from "./journeys.ts";
import { realtime } from "./realtime.ts";
import {
  keySet,
  rootInfo,
  rotate,
  mac,
  hmacVerify,
  smsWebhookSecret,
  vapidConfig,
} from "./trust.ts";
import { parseHospitalAckSms } from "./sms.ts";
import { openApiSpec } from "./openapi.ts";
import { routes, ready } from "./routing.ts";
import {
  scenes,
  ended,
  running,
  activation,
  create,
  control,
  simulationRunSchema,
  resource,
  diversionSchema,
  triage,
  scenarioNames,
  simRoles,
  configSchema,
  smsInboundSchema,
  smsStatusSchema,
  type Trip,
} from "../../../packages/protocol/src/index.ts";
import { assumptions } from "../../sim/src/model.ts";
import { alertTrial, paths, trialRequest } from "../../sim/src/alert-ahead.ts";
import { nearerStreet } from "./road-index.ts";

const api = "/api/v1";
const app = Fastify({
  bodyLimit: 32768,
  logger: {
    level: process.env.LOG_LEVEL || "warn",
    redact: ["req.headers.authorization", "req.headers.cookie"],
  },
});
await app.register(websocket, { options: { maxPayload: 8192 } });
await app.register(rate, { max: 300, timeWindow: "1 minute" });

const initial = await init();
const j = new Journeys(initial);
const rt = realtime(app, j);

const open = new Set([
  "/health",
  "/ready",
  "/auth/staff/login",
  "/auth/refresh",
  "/civilians/register",
  "/alert-keys",
  "/root-key",
  "/provenance",
  "/preview",
  "/config/public",
  "/openapi.json",
]);

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

const dist = "apps/web/dist/";
const files = new Set(
  existsSync(dist)
    ? readdirSync(dist, { recursive: true, encoding: "utf8" })
        .filter((n) => statSync(dist + n).isFile())
        .map((n) => n.replaceAll("\\", "/"))
    : [],
);

let queue = Promise.resolve();
function locked<T>(fn: () => Promise<T>) {
  const result = queue.then(fn);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

const times: number[] = [];

app.addHook("onRequest", async (req, reply) => {
  const origin = req.headers.origin;
  if (origin) {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      throw new ApiError(403, "Origin not allowed");
    }
    if (originHost !== req.headers.host)
      throw new ApiError(403, "Origin not allowed");
  }
  reply
    .header("X-Content-Type-Options", "nosniff")
    .header("Referrer-Policy", "no-referrer")
    .header("X-Frame-Options", "DENY")
    .header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' ws: wss:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );

  const path = req.url.split("?")[0];
  if (path.startsWith("/webhooks/")) return;
  if (!path.startsWith(api)) return;
  reply.header("Cache-Control", "no-store");
  const sub = path.slice(api.length);
  if (sub === "/metrics") {
    const isLoopback =
      req.ip === "127.0.0.1" || req.ip === "::1" || req.ip === "::ffff:127.0.0.1";
    if (!isLoopback || req.headers.authorization)
      req.me = await authenticate(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
      );
    return;
  }
  if (!open.has(sub))
    req.me = await authenticate(
      (req.headers.authorization || "").replace(/^Bearer /, ""),
    );
});

app.setErrorHandler(async (error: any, req, res) => {
  const status =
    error instanceof z.ZodError
      ? 400
      : error.statusCode || (error.code === "23505" ? 409 : 500);
  if (status >= 500)
    app.log.error(
      {
        code: error.code || error.name,
        route: req.routeOptions.url,
        trace: req.id,
      },
      process.env.DEBUG_LOCAL ? error.message : "Request failed",
    );
  if (req.url.endsWith("/activate") && req.me)
    await audit(req.me.id, "ACTIVATION_REJECTED").catch(() => {});
  const msg =
    error instanceof z.ZodError
      ? "Check your input · " + error.issues[0].path.join(".")
      : status === 500
        ? "Service unavailable · check database and routing"
        : error.message;
  return res.code(status).send({
    status,
    code: msg,
    title: msg,
    traceId: req.id,
    provenance: "LIVE",
  });
});

app.addHook("onSend", async (req, res, payload) => {
  const path = req.url.split("?")[0];
  if (path.startsWith(api) && req.method !== "GET" && res.statusCode < 300) {
    if (path.endsWith("/revoke") || path.endsWith("/suspend")) {
      const id = path.split("/").at(-2)!;
      rt.revoke(id);
      await locked(async () => {
        for (const t of j.trips.filter(
          (t) => t.activationDevice === id && !ended(t.phase),
        )) {
          if (running(t.phase)) await j.finish(t, req.me.id, true);
          else {
            t.request = null;
            t.signature = undefined;
            t.activationDevice = undefined;
            await j.record(
              t,
              "APPROVAL_WITHDRAWN",
              req.me.id,
              "Device disabled · awaiting new crew",
            );
          }
        }
      });
    }
    // Only close the civilian socket on full account erasure, not preference updates.
    if (req.method === "DELETE" && path === api + "/civilians/me")
      rt.revoke(req.me.id);
    await rt.push().catch(() => {});
  }
  return payload;
});

async function once<T>(req: FastifyRequest, fn: () => Promise<T>) {
  const supplied = req.headers["idempotency-key"];
  if (!supplied) return fn();
  const key =
    "idempotency:" +
    mac(req.me.id + "|" + req.url + "|" + z.string().max(100).parse(supplied));
  const digest = mac(JSON.stringify(req.body ?? {}));
  const cached = await redis.get(key);
  if (cached) {
    const data = JSON.parse(cached);
    check(digest === data.digest, "Key reused for a different operation");
    return data.result as T;
  }
  const result = await fn();
  await redis.set(key, JSON.stringify({ digest, result }), { EX: 600 });
  return result;
}

identity(app, api, () => j.fleet);

function verifyWebhook(req: FastifyRequest) {
  const ts = String(req.headers["x-ambupath-timestamp"] || "");
  const sigHex = String(req.headers["x-ambupath-signature"] || "");
  const rawBody = JSON.stringify(req.body ?? {});
  check(
    ts && sigHex && hmacVerify(smsWebhookSecret, ts, rawBody, sigHex),
    "SIGNATURE_INVALID",
    401,
  );
}

app.post(
  "/webhooks/sms/inbound",
  { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
  (req) =>
    locked(async () => {
      verifyWebhook(req);
      const data = smsInboundSchema.parse(req.body);
      const ack = parseHospitalAckSms(data.message);
      if (ack) return j.ackByCode(ack.code, ack.status, ack.reason);
      return j.processInboundSmsFrame(
        data.message,
        data.gateway,
        data.gateway_msg_id,
      );
    }),
);

app.post(
  "/webhooks/sms/status",
  { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
  async (req) => {
    verifyWebhook(req);
    const data = smsStatusSchema.parse(req.body);
    await db.query(
      "UPDATE sms_messages SET delivery_status=$2 WHERE gateway_msg_id=$1",
      [data.gateway_msg_id, data.status],
    );
    return { ok: true };
  },
);

app.get("/map.geojson", async (_req, res) =>
  res
    .type("application/geo+json")
    .header("Cache-Control", "public,max-age=86400")
    .header("Content-Encoding", "gzip")
    .send(createReadStream("infra/osrm/map.json.gz")),
);

const driverVapid = process.env.DRIVER_WEB_PUSH_ENABLED === "true" ? vapidConfig() : null;

app.get(api + "/config/public", async () => ({
  appEnv: isProd() ? "production" : "development",
  allowSimulation: allowSimulation(),
  regionName: process.env.REGION_NAME || "New Delhi",
  vapidPublicKey: driverVapid?.publicKey ?? null,
}));

app.get(api + "/openapi.json", async () => openApiSpec);

app.get(api + "/preview", async () => {
  const from = j.fleet[0]?.point ?? [77.2074, 28.5684];
  const to = scenes[0].point;
  return {
    route: (await routes(from, to))[0],
    hospitals: j.hospitals,
    provenance: j.hospitals.some((h) => h.provenance === "LIVE")
      ? "LIVE"
      : "SIMULATED",
  };
});

app.get(api + "/health", async () => ({ status: "ok", provenance: "LIVE" }));

app.get(api + "/ready", async (_req, res) => {
  try {
    await Promise.all([ready(), db.query("SELECT 1"), redis.ping()]);
    return { ready: true, provenance: "LIVE" };
  } catch {
    return res.code(503).send({ ready: false, provenance: "LIVE" });
  }
});

app.get(api + "/provenance", async () => {
  const hasLiveHospitals = j.hospitals.some((h) => h.provenance === "LIVE");
  const hasSimHospitals = j.hospitals.some((h) => h.provenance === "SIMULATED");
  const liveSms = j.smsGateway.provenance === "LIVE";
  const hasVapid = !!driverVapid;
  const hasTraffic = !!process.env.TRAFFIC_FEED_URL;
  const hasCad = !!process.env.CAD_WEBHOOK_URL;
  const hasHis = !!process.env.HIS_WEBHOOK_URL;
  const hasIdp = !!process.env.OIDC_ISSUER_URL;

  const LIVE = [
    "OpenStreetMap geometry",
    "OSRM routing",
    "ES256 verification",
    "PostgreSQL/PostGIS & Redis",
    "HMAC SMS webhook",
    ...(hasLiveHospitals ? ["Hospital directory (imported)"] : []),
    ...(liveSms ? ["SMS gateway (configured)"] : []),
    ...(hasVapid ? ["Web Push (VAPID)"] : []),
    ...(hasTraffic ? ["Traffic feed"] : []),
    ...(hasCad ? ["CAD dispatch"] : []),
    ...(hasHis ? ["Hospital HIS feed"] : []),
    ...(hasIdp ? ["Identity provider (OIDC)"] : []),
    "Browser speech (foreground)",
  ];
  const SIMULATED = [
    ...(allowSimulation() ? ["Simulation engine runs", "Synthetic driver agents"] : []),
    ...(hasSimHospitals ? ["Seeded hospital capacity"] : []),
    ...(!hasTraffic ? ["Traffic speed model"] : []),
    ...(!liveSms ? ["SMS gateway fallback"] : []),
  ];
  const STUBBED = [
    ...(!hasVapid ? ["Web Push server dispatch (disabled or VAPID keys unset)"] : []),
    ...(!hasCad ? ["External CAD / 112 dispatch"] : []),
    ...(!hasHis ? ["External HIS hospital feed"] : []),
    ...(!hasIdp ? ["Government SSO / OIDC & attestation"] : []),
  ];
  return {
    provenance: hasLiveHospitals ? "LIVE" : "SIMULATED",
    LIVE,
    SIMULATED,
    STUBBED,
  };
});

app.get(api + "/alert-keys", async () => ({ jws: await keySet() }));
app.get(api + "/root-key", async () => rootInfo());
app.get(api + "/dashboard/overview", async (req) => j.view(req.me));

app.get(api + "/ambulances", async (req) => {
  roles(
    req.me,
    "ADMIN",
    "AMBULANCE_CREW",
    "AUTHORITY_SUPERVISOR",
    "DISPATCHER",
    ...simRoles,
  );
  return j.fleet.map((v) => ({
    ...v,
    provenance: v.provenance ?? "SIMULATED",
    status: j.trips.some((t) => t.ambulance === v.id && !ended(t.phase))
      ? "BUSY"
      : "AVAILABLE",
  }));
});

app.get(api + "/incidents", async (req) => j.view(req.me).trips);

app.post(api + "/incidents", async (req) => {
  roles(req.me, "DISPATCHER");
  const data = create.parse(req.body);
  return locked(() =>
    once(req, async () => {
      const t = await j.create(
        req.me.id,
        { scene: data.scene, location: data.location, address: data.address },
        data.ambulance,
      );
      return { id: t.id, ref: t.ref, provenance: t.provenance };
    }),
  );
});

function id(req: FastifyRequest) {
  return z.uuid().parse((req.params as any).id);
}

const mine = (req: FastifyRequest, t: Trip) => {
  roles(req.me, "AMBULANCE_CREW");
  check(
    req.me.device && req.me.sub === t.ambulance,
    "Start duty on the assigned unit first",
    403,
  );
};

app.get(api + "/incidents/:id", async (req) => {
  const t = j.view(req.me).trips.find((t) => t.id === id(req));
  check(t, "NOT_FOUND", 404);
  return t;
});

app.post(api + "/incidents/:id/alert-ahead", async (req) => {
  const t = j.find(id(req));
  mine(req, t);
  check(
    req.me.device === t.activationDevice,
    "Use the terminal that activated this leg",
    403,
  );
  const { leg } = z.strictObject({ leg: z.uuid() }).parse(req.body);
  return once(req, async () => {
    const result = await rt.alertAhead(t, leg, req.me);
    await audit(req.me.id, "CREW_ALERT_AHEAD", t.id, { leg, ...result });
    return result;
  });
});

app.get(api + "/incidents/:id/corridor", async (req) => {
  roles(req.me, "DISPATCHER", "ADMIN", "AUTHORITY_SUPERVISOR", "SIM_OPERATOR");
  const { s, L, gate, route, degraded, provenance } = j.find(id(req));
  return { s, L, gate, route, degraded, provenance };
});

async function change(req: FastifyRequest, action: string, target?: Trip) {
  const t = target ?? j.find(id(req));
  const actor = req.me.id;
  check(!t.auto, "Automated simulation run · use simulation controls");
  if (action === "activate") {
    mine(req, t);
    const a = activation.parse(req.body);
    check(a.device_id === req.me.device, "Device mismatch", 403);
    await j.request(t, actor, a.device_id, a.signature, a.nonce, a.ts);
  } else if (action === "approve") {
    roles(req.me, "DISPATCHER");
    await j.approve(t, actor);
  } else if (action === "deny") {
    roles(req.me, "DISPATCHER");
    check(t.request);
    t.request = null;
    t.nonce = undefined;
    t.signature = undefined;
    await j.record(t, "REQUEST_DENIED", actor, "Dispatcher denied activation");
  } else if (action === "triage") {
    if (req.me.role !== "DISPATCHER") mine(req, t);
    await j.triage(t, triage.parse(req.body), actor);
  } else if (action === "destination") {
    mine(req, t);
    await j.select(
      t,
      z.strictObject({ hospital_id: z.uuid() }).parse(req.body).hospital_id,
      actor,
    );
  } else if (action === "ack") {
    roles(req.me, "HOSPITAL_STAFF");
    check(t.destination === req.me.hospital, "FORBIDDEN", 403);
    const data = z
      .strictObject({
        status: z.enum(["ACCEPTED", "DECLINED"]),
        reason: z.string().max(100).optional(),
      })
      .parse(req.body);
    await j.ack(t, data.status, actor, data.reason);
  } else if (action === "resume") {
    roles(req.me, "DISPATCHER");
    check(t.paused && running(t.phase) && !j.halted);
    check(
      (
        await db.query(
          "SELECT id FROM devices WHERE id=$1 AND status='ACTIVE'",
          [t.activationDevice],
        )
      ).rowCount,
      "Device unavailable",
    );
    t.paused = false;
    await j.record(t, "RESUMED", actor, "Tracking resumed");
  } else if (action === "arrive") {
    mine(req, t);
    await j.arrive(t, actor);
  } else if (action === "close") {
    mine(req, t);
    await j.finish(t, actor);
  } else if (action === "cancel") {
    roles(req.me, "DISPATCHER");
    await j.finish(t, actor, true);
  } else check(false, "NOT_FOUND", 404);
  return { id: t.id, phase: t.phase, provenance: t.provenance };
}

for (const action of [
  "activate",
  "approve",
  "deny",
  "destination",
  "arrive",
  "close",
  "cancel",
  "resume",
]) {
  app.post(api + "/incidents/:id/" + action, (req) =>
    locked(() => change(req, action)),
  );
}

app.put(api + "/incidents/:id/triage", (req) =>
  locked(() => change(req, "triage")),
);

// Accepts canonical hospital_notifications.id (per API spec) or incident id for compatibility.
app.post(api + "/hospital-notifications/:id/ack", (req) =>
  locked(async () => {
    const paramId = id(req);
    const notif = (
      await db.query(
        "SELECT incident_id FROM hospital_notifications WHERE id=$1",
        [paramId],
      )
    ).rows[0];
    const target = notif ? j.find(notif.incident_id) : j.find(paramId);
    return change(req, "ack", target);
  }),
);

app.get(api + "/incidents/:id/hospital-recommendations", async (req) => {
  const t = j.find(id(req));
  if (req.me.role !== "DISPATCHER") mine(req, t);
  return { ranked: t.rank, provenance: t.provenance };
});

app.get(api + "/hospitals", async (req) => j.view(req.me).hospitals);

app.get(api + "/hospitals/:id/incoming", async (req) => {
  roles(req.me, "HOSPITAL_STAFF");
  check(id(req) === req.me.hospital, "FORBIDDEN", 403);
  return j.view(req.me).trips;
});

app.put(api + "/hospitals/:id/resources", (req) =>
  locked(async () => {
    roles(req.me, "HOSPITAL_STAFF");
    check(id(req) === req.me.hospital, "FORBIDDEN", 403);
    const h = j.hospitals.find((h) => h.id === req.me.hospital)!;
    check(h, "NOT_FOUND", 404);
    const parsed = resource.parse(req.body);
    const next = {
      ...h,
      ...parsed,
      diversionByComplaint:
        parsed.diversionByComplaint ?? h.diversionByComplaint ?? {},
      updated: Date.now(),
    };
    await tx((c) => capacity(next, c));
    Object.assign(h, next);
    await audit(req.me.id, "CAPACITY_UPDATED", h.id);
    for (const t of j.trips.filter(
      (t) => t.phase === "ON_SCENE" && t.triage && !t.destination,
    )) {
      await j.score(t);
      await save(t);
    }
    return next;
  }),
);

app.put(api + "/hospitals/:id/diversion", (req) =>
  locked(async () => {
    roles(req.me, "HOSPITAL_STAFF");
    check(id(req) === req.me.hospital, "FORBIDDEN", 403);
    const h = j.hospitals.find((h) => h.id === req.me.hospital)!;
    check(h, "NOT_FOUND", 404);
    const body = diversionSchema.parse(req.body);
    const next = {
      ...h,
      divert: body.divert ?? h.divert,
      diversionByComplaint: {
        ...(h.diversionByComplaint ?? {}),
        ...(body.by_complaint ?? {}),
      },
      updated: Date.now(),
    };
    await tx((c) => capacity(next, c));
    Object.assign(h, next);
    await audit(req.me.id, "DIVERSION_UPDATED", h.id, body);
    return next;
  }),
);

app.post(api + "/sim/alert-ahead", async (req) => {
  check(allowSimulation(), "Simulation disabled in production", 403);
  roles(req.me, ...simRoles);
  const input = trialRequest.parse(req.body);
  const [[route], [opposite], [jaiSingh], [tolstoy]] = await Promise.all([
    routes(...paths.route), routes(...paths.opposite),
    routes(...paths.jaiSingh), routes(...paths.tolstoy),
  ]);
  check(!j.halted, "Emergency alerts disabled by supervisor");
  const frame = alertTrial({ route, opposite, jaiSingh, tolstoy }, j.config, input, nearerStreet, Date.now());
  if (frame.tested) {
    await audit(req.me.id, "SIM_ALERT_AHEAD", null, {
      provenance: frame.provenance, elapsedMs: frame.elapsedMs,
      received: frame.received, inactive: input.inactive.length,
    });
  }
  return frame;
});

app.get(api + "/sim/scenarios", async (req) => {
  check(allowSimulation(), "Simulation disabled in production", 403);
  roles(req.me, ...simRoles, "AUTHORITY_SUPERVISOR");
  return { scenarios: scenarioNames, assumptions, provenance: "SIMULATED" };
});

async function startRun(
  actor: string,
  data: z.output<typeof simulationRunSchema>,
  unit?: string,
) {
  const v = j.fleet.find(
    (v) =>
      (!unit || unit === v.id) &&
      !j.trips.some((t) => !ended(t.phase) && t.ambulance === v.id),
  );
  check(v, "All units are busy");
  const t = await j.create(
    actor,
    { scene: 0 },
    v.id,
    true,
    data.scenario,
    data.seed,
    data.mode,
  );
  return { id: t.id, run_id: t.runId, provenance: "SIMULATED" };
}

app.post(api + "/sim/runs", (req) =>
  locked(async () => {
    check(allowSimulation(), "Simulation disabled in production", 403);
    roles(req.me, ...simRoles);
    check(!j.halted, "Emergency alerts disabled by supervisor");
    return once(req, () =>
      startRun(req.me.id, simulationRunSchema.parse(req.body ?? {})),
    );
  }),
);

app.post(api + "/sim/runs/:id/control", (req) =>
  locked(async () => {
    check(allowSimulation(), "Simulation disabled in production", 403);
    roles(req.me, ...simRoles);
    const t = j.find(id(req)),
      data = control.parse(req.body);
    check(t.auto, "Select a simulated run");
    if (["reset", "replay"].includes(data.action)) {
      if (!ended(t.phase)) await j.finish(t, req.me.id, true);
      if (data.action === "replay")
        return startRun(
          req.me.id,
          { scenario: t.scenario, seed: t.seed, mode: t.mode },
          t.ambulance,
        );
      j.trips = j.trips.filter((x) => x.id !== t.id);
      await db.query("DELETE FROM journeys WHERE id=$1", [t.id]);
    } else {
      check(!ended(t.phase));
      if (data.action === "speed") {
        check(data.speed, "Speed required", 400);
        t.speed = data.speed;
      } else {
        t.paused = data.action === "pause";
        if (!t.paused && !j.models.has(t.id) && running(t.phase))
          check(false, "Replay after emergency stop");
      }
      await save(t);
    }
    await audit(req.me.id, "SIM_" + data.action.toUpperCase(), t.id);
    return { ok: true };
  }),
);

app.post(api + "/sim/runs/:id/inject", (req) =>
  locked(async () => {
    check(allowSimulation(), "Simulation disabled in production", 403);
    roles(req.me, ...simRoles);
    const t = j.find(id(req));
    check(t.auto && !ended(t.phase));
    const { fault } = z
      .strictObject({
        fault: z.enum(["link", "noise", "congestion", "dropout", "delay"]),
      })
      .parse(req.body);
    t.faults[fault] = !t.faults[fault];
    await j.record(
      t,
      "FAULT_INJECTED",
      req.me.id,
      fault + " " + (t.faults[fault] ? "enabled" : "cleared"),
    );
    return t.faults;
  }),
);

app.get(api + "/sim/runs/:id/metrics", async (req) => {
  check(allowSimulation(), "Simulation disabled in production", 403);
  roles(req.me, ...simRoles, "AUTHORITY_SUPERVISOR");
  const t = j.find(id(req));
  check(t.auto);
  return {
    comparison: t.comparison,
    load: t.load,
    counts: t.counts,
    seconds: t.elapsed,
    assumptions,
    modelConditional: true,
    seed: t.seed,
    provenance: t.provenance,
  };
});

app.get(api + "/sim/runs/:id/replay", async (req) => {
  check(allowSimulation(), "Simulation disabled in production", 403);
  roles(req.me, ...simRoles);
  const t = j.find(id(req));
  check(t.auto);
  return (
    await db.query(
      "SELECT t_ms,payload FROM sim_events WHERE run_id=$1 ORDER BY seq",
      [t.runId],
    )
  ).rows;
});

app.get(api + "/audit", async (req) => {
  roles(req.me, "ADMIN", "AUDITOR");
  return (
    await db.query(
      "SELECT id,ts,action,actor_id,entity_id,encode(hash,'hex') digest FROM audit_log ORDER BY id DESC LIMIT 100",
    )
  ).rows;
});

app.get(api + "/audit/verify", async (req) => {
  roles(req.me, "ADMIN", "AUDITOR");
  return verifyAudit();
});

app.get(api + "/anomalies", async (req) => {
  roles(req.me, "ADMIN", "AUTHORITY_SUPERVISOR", "AUDITOR");
  return (
    await db.query(
      "SELECT id,ts,action,actor_id,entity_id,details FROM audit_log WHERE action IN ('ACTIVATION_REJECTED','REPLAY_DETECTED','SIGNATURE_INVALID','REFRESH_REUSE_DETECTED','LOGIN_DENIED','DEGRADED') ORDER BY id DESC LIMIT 100",
    )
  ).rows;
});

app.post(api + "/keys/rotate", (req) =>
  locked(async () => {
    roles(req.me, "ADMIN");
    rotate();
    await keyRecord();
    await audit(req.me.id, "KEY_ROTATED");
    return { ok: true };
  }),
);

app.get(api + "/config/corridor", async (req) => {
  roles(req.me, "ADMIN", "AUDITOR", "AUTHORITY_SUPERVISOR");
  return j.config;
});

app.put(api + "/config/corridor", (req) =>
  locked(async () => {
    roles(req.me, "ADMIN");
    const c = configSchema.parse(req.body);
    check(c.version === j.config.version, "Refresh config before editing");
    c.version++;
    await db.query(
      "INSERT INTO system_config(key,version,value,changed_by) VALUES('corridor',$1,$2,$3)",
      [c.version, c, req.me.id],
    );
    j.config = c;
    await audit(req.me.id, "CONFIG_UPDATED", null, c);
    return c;
  }),
);

app.post(api + "/alerts/stop", (req) =>
  locked(async () => {
    roles(req.me, "ADMIN", "AUTHORITY_SUPERVISOR");
    const { halted } = z.strictObject({ halted: z.boolean() }).parse(req.body);
    j.halted = halted;
    await db.query(
      "INSERT INTO app_settings(name,value) VALUES('halted',$1) ON CONFLICT(name) DO UPDATE SET value=$1",
      [JSON.stringify(halted)],
    );
    if (halted)
      for (const t of j.trips.filter((t) => !ended(t.phase)))
        await j.finish(t, req.me.id, true);
    await audit(req.me.id, halted ? "GLOBAL_STOP" : "ALERTS_ENABLED");
    return { halted };
  }),
);

app.get(api + "/dashboard/alert-stats", async (req) => {
  roles(req.me, "AUDITOR", "ADMIN", "AUTHORITY_SUPERVISOR", "SIM_OPERATOR");
  return (
    await db.query(
      "SELECT stage,channel,provenance,COUNT(*) FROM alert_events GROUP BY stage,channel,provenance",
    )
  ).rows;
});

app.get(api + "/dashboard/health", async (req) => {
  roles(req.me, "ADMIN", "AUTHORITY_SUPERVISOR", "SIM_OPERATOR");
  return {
    samples: times.length,
    tickP95ms: times.length
      ? [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]
      : null,
    connected: rt.peers.size,
    degradedIncidents: j.trips.filter((t) => running(t.phase) && t.degraded)
      .length,
    redis: redis.isReady,
    provenance: "LIVE",
  };
});

app.get(api + "/metrics", async (req, res) => {
  if (req.me) roles(req.me, "ADMIN", "AUDITOR", "AUTHORITY_SUPERVISOR");
  const activeCount = j.trips.filter((t) => !ended(t.phase)).length;
  const degradedCount = j.trips.filter(
    (t) => running(t.phase) && t.degraded,
  ).length;
  const p95 = times.length
    ? [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]
    : 0;
  const counts = (
    await db.query(
      "SELECT stage, provenance, COUNT(*)::int AS c FROM alert_events GROUP BY stage, provenance",
    )
  ).rows;
  const lines = [
    "# HELP ambupath_active_incidents Active non-closed incidents",
    "# TYPE ambupath_active_incidents gauge",
    `ambupath_active_incidents ${activeCount}`,
    "# HELP ambupath_degraded_incidents Active degraded incidents",
    "# TYPE ambupath_degraded_incidents gauge",
    `ambupath_degraded_incidents ${degradedCount}`,
    "# HELP ambupath_ws_peers Connected WebSocket clients",
    "# TYPE ambupath_ws_peers gauge",
    `ambupath_ws_peers ${rt.peers.size}`,
    "# HELP ambupath_tick_p95_ms Server tick duration p95 milliseconds",
    "# TYPE ambupath_tick_p95_ms gauge",
    `ambupath_tick_p95_ms ${p95.toFixed(2)}`,
    "# HELP ambupath_alerts_total Alerts emitted by stage and provenance",
    "# TYPE ambupath_alerts_total counter",
    ...counts.map(
      (r) =>
        `ambupath_alerts_total{stage="${r.stage}",provenance="${r.provenance}"} ${r.c}`,
    ),
  ];
  return res.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
});

app.get("/*", async (req, res) => {
  const url = req.url.split("?")[0],
    name = url === "/" ? "index.html" : url.slice(1);
  if (!files.has(name) || !types[extname(name)])
    return res.code(404).send({ title: "Not found" });
  return res
    .type(types[extname(name)])
    .header(
      "Cache-Control",
      name.startsWith("assets/")
        ? "public,max-age=31536000,immutable"
        : "no-cache",
    )
    .send(readFileSync(dist + name));
});

let busy = false;
const timer = setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await locked(async () => {
      if (!redis.isReady) {
        for (const t of j.trips.filter((t) => running(t.phase))) {
          t.degraded = true;
          t.paused = true;
          t.lastAlert = undefined;
        }
        for (const p of rt.peers) p.ws.close();
        return;
      }
      const start = performance.now();
      const active = j.trips.filter((t) => !ended(t.phase) && !t.paused);
      for (const t of active) {
        try {
          await j.advance(t);
        } catch (e) {
          t.paused = true;
          t.degraded = true;
          j.line(t, "Processing paused · service error");
          app.log.error(
            { type: (e as Error).message, ref: t.ref },
            "Tick failed",
          );
        }
      }
      if (active.length) {
        times.push(performance.now() - start);
        if (times.length > 600) times.shift();
      }
      await rt.push();
    });
  } catch {
    app.log.warn("Stream paused");
  } finally {
    busy = false;
  }
}, 1000);

app.addHook("onClose", async () => {
  clearInterval(timer);
  await redis.quit();
  await db.end();
});

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    for (const p of rt.peers) p.ws.close();
    void app.close();
  });

const url = await app.listen({
  port: Number(process.env.PORT || 4173),
  host: process.env.HOST || "127.0.0.1",
});
console.log(`AmbuPath server listening · ${url}`);
