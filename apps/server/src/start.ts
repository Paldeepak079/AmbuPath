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
} from "./storage.ts";
import { Journeys, check, roles, ApiError } from "./journeys.ts";
import { realtime } from "./realtime.ts";
import { keySet, rootInfo, rotate, mac } from "./trust.ts";
import { routes, ready } from "./routing.ts";
import { fleet, hospitals } from "../../../infra/seeds/delhi.ts";
import {
  scenes,
  ended,
  running,
  activation,
  create,
  control,
  demo,
  resource,
  triage,
  scenarioNames,
  simRoles,
  configSchema,
  type Trip,
} from "../../../packages/protocol/src/index.ts";
import { assumptions } from "../../sim/src/model.ts";
const api = "/api/v1";
const app = Fastify({ bodyLimit: 32768, logger: { level: "warn" } });
await app.register(websocket, { options: { maxPayload: 8192 } });
await app.register(rate, { max: 300, timeWindow: "1 minute" });
const j = new Journeys(await init());
const rt = realtime(app, j);
const open = new Set([
  "/health",
  "/ready",
  "/auth/staff/login",
  "/civilians/register",
  "/alert-keys",
  "/root-key",
  "/provenance",
  "/preview",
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
  if (origin && new URL(origin).host !== req.headers.host)
    throw new ApiError(403, "Origin not allowed");
  reply
    .header("X-Content-Type-Options", "nosniff")
    .header("Referrer-Policy", "no-referrer")
    .header("X-Frame-Options", "DENY");
  if (!req.url.startsWith(api)) return;
  reply.header("Cache-Control", "no-store");
  if (!open.has(req.url.split("?")[0].slice(api.length)))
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
  return res
    .code(status)
    .send({
      status,
      code: msg,
      title: msg,
      traceId: req.id,
      provenance: "SIMULATED",
    });
});
app.addHook("onSend", async (req, res, payload) => {
  if (req.url.startsWith(api) && req.method !== "GET" && res.statusCode < 300) {
    if (req.url.endsWith("/revoke") || req.url.endsWith("/suspend")) {
      const id = req.url.split("/").at(-2)!;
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
    if (req.url.includes("/civilians/me")) rt.revoke(req.me.id);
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
identity(app, api);
app.get("/map.geojson", async (_req, res) =>
  res
    .type("application/geo+json")
    .header("Cache-Control", "public,max-age=86400")
    .header("Content-Encoding", "gzip")
    .send(createReadStream("infra/osrm/map.json.gz")),
);
app.get(api + "/preview", async () => ({
  route: (await routes(fleet[0].point, scenes[0].point))[0],
  hospitals,
  provenance: "SIMULATED",
}));
app.get(api + "/health", async () => ({ status: "ok", provenance: "LIVE" }));
app.get(api + "/ready", async (_req, res) => {
  try {
    await Promise.all([ready(), db.query("SELECT 1"), redis.ping()]);
    return { ready: true, provenance: "LIVE" };
  } catch {
    return res.code(503).send({ ready: false, provenance: "LIVE" });
  }
});
app.get(api + "/provenance", async () => ({
  provenance: "SIMULATED",
  LIVE: [
    "OpenStreetMap geometry",
    "OSRM routing",
    "ES256 verification",
    "Browser speech",
  ],
  SIMULATED: [
    "Incidents",
    "Ambulance GPS",
    "Traffic",
    "Hospital resources",
    "SMS gateway",
    "Driver agents",
  ],
  STUBBED: [
    "Public dispatch",
    "Carrier delivery",
    "Government identity",
    "Hospital systems",
  ],
}));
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
  return fleet.map((v) => ({
    ...v,
    provenance: "SIMULATED",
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
      const t = await j.create(req.me.id, data.scene, data.ambulance);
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
app.get(api + "/incidents/:id/corridor", async (req) => {
  roles(req.me, "DISPATCHER", "ADMIN", "AUTHORITY_SUPERVISOR", "SIM_OPERATOR");
  const { s, L, gate, route, degraded, provenance } = j.find(id(req));
  return { s, L, gate, route, degraded, provenance };
});
async function change(req: FastifyRequest, action: string) {
  const t = j.find(id(req)),
    actor = req.me.id;
  check(!t.auto, "Automatic demonstration · use the simulation controls");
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
app.post(api + "/hospital-notifications/:id/ack", (req) =>
  locked(() => change(req, "ack")),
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
    const h = hospitals.find((h) => h.id === req.me.hospital)!;
    const next = { ...h, ...resource.parse(req.body), updated: Date.now() };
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
app.get(api + "/sim/scenarios", async (req) => {
  roles(req.me, ...simRoles, "AUTHORITY_SUPERVISOR");
  return { scenarios: scenarioNames, assumptions, provenance: "SIMULATED" };
});
async function startRun(
  actor: string,
  data: z.output<typeof demo>,
  unit?: string,
) {
  const v = fleet.find(
    (v) =>
      (!unit || unit === v.id) &&
      !j.trips.some((t) => !ended(t.phase) && t.ambulance === v.id),
  );
  check(v, "All units are busy");
  const t = await j.create(
    actor,
    0,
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
    roles(req.me, ...simRoles);
    check(!j.halted, "Emergency alerts disabled by supervisor");
    return once(req, () => startRun(req.me.id, demo.parse(req.body ?? {})));
  }),
);
app.post(api + "/sim/runs/:id/control", (req) =>
  locked(async () => {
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
      "INSERT INTO demo_settings(name,value) VALUES('halted',$1) ON CONFLICT(name) DO UPDATE SET value=$1",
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
    redis: redis.isReady,
    provenance: "LIVE",
  };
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
          j.line(t, "Simulation paused · service error");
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
console.log("AmbuPath local simulation · " + url);
