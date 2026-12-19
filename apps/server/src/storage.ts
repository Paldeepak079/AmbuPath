import pg from "pg";
import { createClient } from "redis";
import { readFileSync, readdirSync } from "node:fs";
import {
  demoPassword,
  demoSecret,
  fleet,
  hospitals,
  staff,
  uuid,
} from "../../../infra/seeds/delhi.ts";
import {
  defaults,
  ended,
  scenarioNames,
  type Hospital,
  type Trip,
} from "../../../packages/protocol/src/index.ts";
import { activeKey, encrypt, hashPassword, sha } from "./trust.ts";
export const db = new pg.Pool({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 55432),
  database: process.env.PGDATABASE || "ambupath",
  user: process.env.PGUSER || "ambupath",
  password: process.env.PGPASSWORD || "ambupath_local",
  connectionTimeoutMillis: 3500,
});
export const redis = createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:56379",
  disableOfflineQueue: true,
});
redis.on("error", () => console.warn("Ephemeral store unavailable"));
db.on("error", () => console.warn("Database connection lost"));
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const val = await fn(c);
    await c.query("COMMIT");
    return val;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function keyRecord() {
  const jwk = await activeKey();
  await db.query(
    "INSERT INTO signing_keys(kid,public_jwk,status,not_before,not_after) VALUES($1,$2,'ACTIVE',now(),now()+interval '1 year') ON CONFLICT DO NOTHING",
    [jwk.kid, jwk],
  );
  await db.query("UPDATE signing_keys SET status='RETIRED' WHERE kid<>$1", [
    jwk.kid,
  ]);
}
export async function capacity(h: Hospital, c: pg.PoolClient, initial = false) {
  for (const [code, count, total] of [
    ["ED_BAYS", h.available, h.total],
    ["ICU_BEDS", h.icu, 200],
    ["VENTILATORS", h.vents, 200],
  ]) {
    const args = [h.id, code, count, total, new Date(h.updated)];
    await c.query(
      "INSERT INTO hospital_resources(hospital_id,resource_code,available,total,updated_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT (hospital_id,resource_code) DO UPDATE SET available=$3,total=$4,updated_at=$5",
      args,
    );
    if (!initial)
      await c.query(
        "INSERT INTO hospital_resource_history(hospital_id,resource_code,available,total,changed_at,provenance) VALUES($1,$2,$3,$4,$5,'SIMULATED')",
        args,
      );
  }
  await c.query("UPDATE hospitals SET diversion=$1 WHERE id=$2", [
    { all: h.divert },
    h.id,
  ]);
}
async function seed(c: pg.PoolClient) {
  if ((await c.query("SELECT 1 FROM organizations LIMIT 1")).rowCount) return;
  const addOrg = async (id: string, name: string, type: string) =>
    c.query(
      "INSERT INTO organizations(id,name,type,provenance) VALUES($1,$2,$3,'SIMULATED')",
      [id, name, type],
    );
  await addOrg(uuid(1), "Delhi Response Lab", "AUTHORITY");
  const addUser = async (
    alias: string,
    role: string,
    name: string,
    org: string,
  ) =>
    c.query(
      "INSERT INTO users(org_id,email,role,display_name,password_hash,mfa_enabled,mfa_secret_enc,provenance) VALUES($1,$2,$3,$4,$5,true,$6,'SIMULATED')",
      [
        org,
        alias + "@demo.local",
        role,
        name,
        hashPassword(demoPassword),
        encrypt(demoSecret),
      ],
    );
  for (const [alias, role, name] of staff)
    await addUser(alias, role, name, uuid(1));
  for (const v of fleet)
    await c.query(
      "INSERT INTO ambulances(id,org_id,registration_no,callsign,level,status,provenance) VALUES($1,$2,$3,$4,'ALS','AVAILABLE','SIMULATED')",
      [v.id, uuid(1), "TEST-" + v.call, v.call],
    );
  for (const [i, h] of hospitals.entries()) {
    const org = uuid(300 + i);
    await addOrg(org, h.name, "HOSPITAL");
    await addUser("hospital" + (i + 1), "HOSPITAL_STAFF", h.name, org);
    await c.query(
      "INSERT INTO hospitals(id,org_id,name,location) VALUES($1,$2,$3,ST_MakePoint($4,$5)::geography)",
      [h.id, org, h.name, ...h.point],
    );
    for (const code of h.caps) {
      await c.query(
        "INSERT INTO capability_catalog VALUES ($1,$1) ON CONFLICT DO NOTHING",
        [code],
      );
      await c.query(
        "INSERT INTO hospital_capabilities(hospital_id,capability_code) VALUES($1,$2)",
        [h.id, code],
      );
    }
    await capacity(h, c, true);
  }
  await c.query(
    "INSERT INTO system_config(key,version,value) VALUES('corridor',1,$1)",
    [defaults],
  );
  for (const [i, name] of scenarioNames.entries())
    await c.query(
      "INSERT INTO sim_scenarios(id,name,definition) VALUES($1,$2,$3)",
      [
        uuid(400 + i),
        name,
        { scenario: i + 1, region: "New Delhi", provenance: "SIMULATED" },
      ],
    );
}
export async function init() {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.DEMO_MODE === "false"
  )
    throw Error("AmbuPath is restricted to a local simulation environment");
  await db.query(
    "CREATE TABLE IF NOT EXISTS migrations(name text PRIMARY KEY, applied timestamptz DEFAULT now())",
  );
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(4117)");
    for (const file of readdirSync("infra/migrations")
      .filter((n) => n.endsWith(".sql"))
      .sort()) {
      if (
        (await c.query("SELECT 1 FROM migrations WHERE name=$1", [file]))
          .rowCount
      )
        continue;
      await c.query(readFileSync("infra/migrations/" + file, "utf8"));
      await c.query("INSERT INTO migrations(name) VALUES($1)", [file]);
    }
    await seed(c);
  });
  await keyRecord();
  await redis.connect();
  const rows = (
    await db.query(
      "SELECT h.id,h.diversion,r.* FROM hospitals h JOIN hospital_resources r ON h.id=r.hospital_id",
    )
  ).rows;
  for (const row of rows) {
    const h = hospitals.find((h) => h.id === row.id)!;
    h.divert = !!row.diversion.all;
    h.updated = +row.updated_at;
    if (row.resource_code === "ED_BAYS") {
      h.available = row.available;
      h.total = row.total;
    }
    if (row.resource_code === "ICU_BEDS") h.icu = row.available;
    if (row.resource_code === "VENTILATORS") h.vents = row.available;
  }
  const config = (
    await db.query(
      "SELECT value FROM system_config WHERE key='corridor' ORDER BY version DESC LIMIT 1",
    )
  ).rows[0].value;
  const trips: Trip[] = (
    await db.query(
      "SELECT state FROM journeys JOIN incidents USING(id) WHERE status NOT IN ('CLOSED','CANCELLED') OR updated_at>now()-interval '1 day' ORDER BY created_at DESC",
    )
  ).rows.map((r) => r.state);
  const halted =
    (await db.query("SELECT value FROM demo_settings WHERE name='halted'"))
      .rows[0]?.value ?? false;
  return { config, trips, halted };
}
export async function save(t: Trip) {
  await tx(async (c) => {
    await c.query(
      "UPDATE incidents SET status=$1,destination_hospital_id=$2,closed_at=CASE WHEN $3 THEN coalesce(closed_at,now()) ELSE NULL END WHERE id=$4",
      [t.phase, t.destination || null, ended(t.phase), t.id],
    );
    await c.query(
      "INSERT INTO journeys(id,state) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET state=$2,updated_at=now()",
      [t.id, t],
    );
    if (!t.leg || !["EN_ROUTE_SCENE", "TRANSPORTING"].includes(t.phase))
      await c.query(
        "UPDATE incident_legs SET ended_at=now() WHERE incident_id=$1 AND ended_at IS NULL",
        [t.id],
      );
  });
}
function chain(prev: string, row: any) {
  return sha(
    JSON.stringify([
      prev,
      row.ts,
      row.actor_id,
      row.action,
      row.entity_id,
      row.details,
    ]),
  );
}
export async function audit(
  actor: string,
  action: string,
  entity: string | null = null,
  details: object = {},
) {
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(4417)");
    const prev =
      (
        await c.query(
          "SELECT encode(hash,'hex') AS hash FROM audit_log ORDER BY id DESC LIMIT 1",
        )
      ).rows[0]?.hash || "0".repeat(64);
    const ts = new Date().toISOString();
    const value = (await c.query("SELECT $1::jsonb AS v", [details])).rows[0].v;
    const hash = chain(prev, {
      ts,
      actor_id: actor,
      action,
      entity_id: entity,
      details: value,
    });
    await c.query(
      "INSERT INTO audit_log(ts,actor_type,actor_id,action,entity_id,details,prev_hash,hash) VALUES($1,$2,$3,$4,$5,$6,decode($7,'hex'),decode($8,'hex'))",
      [
        ts,
        actor === "sim" ? "SIM" : "USER",
        actor,
        action,
        entity,
        value,
        prev,
        hash,
      ],
    );
  });
}
export async function verifyAudit() {
  const rows = (await db.query("SELECT * FROM audit_log ORDER BY id")).rows;
  let prev = "0".repeat(64);
  for (const r of rows) {
    if (
      prev !== r.prev_hash.toString("hex") ||
      chain(prev, r) !== r.hash.toString("hex")
    )
      return { valid: false, at: r.id };
    prev = r.hash.toString("hex");
  }
  return { valid: true, count: rows.length, head: prev };
}
