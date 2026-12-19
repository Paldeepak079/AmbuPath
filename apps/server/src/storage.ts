import pg from "pg";
import { createClient } from "redis";
import { readFileSync, readdirSync } from "node:fs";
import {
  fleet as seedFleet,
  hospitals as seedHospitals,
  staff as seedStaff,
  uuid,
} from "../../../infra/seeds/delhi.ts";
import {
  defaults,
  ended,
  scenarioNames,
  type Hospital,
  type Provenance,
  type Trip,
  type Vehicle,
} from "../../../packages/protocol/src/index.ts";
import { activeKey, encrypt, hashPassword, sha } from "./trust.ts";

export const isProd = () =>
  process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

export const allowSimulation = () =>
  !isProd() && process.env.ALLOW_SIMULATION !== "false";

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
  const entries: [string, number, number][] = [
    ["ED_BAYS", h.available, h.total],
    ["ICU_BEDS", h.icu, Math.max(h.icu, 200)],
    ["VENTILATORS", h.vents, Math.max(h.vents, 200)],
    ["NICU_BEDS", h.nicu ?? 0, Math.max(h.nicu ?? 0, 200)],
    ["OT_AVAILABLE", h.ot ?? 0, Math.max(h.ot ?? 0, 50)],
  ];
  for (const [code, count, total] of entries) {
    const args = [h.id, code, count, total, new Date(h.updated), h.provenance];
    await c.query(
      "INSERT INTO hospital_resources(hospital_id,resource_code,available,total,updated_at,provenance) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (hospital_id,resource_code) DO UPDATE SET available=$3,total=$4,updated_at=$5,provenance=$6",
      args,
    );
    if (!initial)
      await c.query(
        "INSERT INTO hospital_resource_history(hospital_id,resource_code,available,total,changed_at,provenance) VALUES($1,$2,$3,$4,$5,$6)",
        args,
      );
  }
  const diversion = {
    ...(h.diversionByComplaint ?? {}),
    all: h.divert,
  };
  await c.query("UPDATE hospitals SET diversion=$1 WHERE id=$2", [
    diversion,
    h.id,
  ]);
}

async function seedBootstrap(c: pg.PoolClient) {
  await c.query(
    "INSERT INTO system_config(key,version,value) VALUES('corridor',1,$1) ON CONFLICT DO NOTHING",
    [defaults],
  );
  for (const [i, name] of scenarioNames.entries()) {
    await c.query(
      "INSERT INTO sim_scenarios(id,name,definition) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [
        uuid(400 + i),
        name,
        { scenario: i + 1, region: process.env.REGION_NAME || "New Delhi", provenance: "SIMULATED" },
      ],
    );
  }

  // Provision real bootstrap admin account strictly from environment variables.
  const adminEmail = process.env.BOOTSTRAP_ADMIN_EMAIL?.toLowerCase();
  const adminPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const adminTotp = process.env.BOOTSTRAP_ADMIN_TOTP_SECRET;
  if (adminEmail && adminPassword && adminTotp) {
    await c.query(
      "INSERT INTO organizations(id,name,type,provenance) VALUES($1,$2,'AUTHORITY','LIVE') ON CONFLICT(id) DO NOTHING",
      [uuid(1), process.env.ORG_NAME || "AmbuPath Authority"],
    );
    await c.query(
      `INSERT INTO users(org_id,email,role,display_name,password_hash,mfa_enabled,mfa_secret_enc,status,provenance)
       VALUES($1,$2,'ADMIN',$3,$4,true,$5,'ACTIVE','LIVE')
       ON CONFLICT(email) DO NOTHING`,
      [
        uuid(1),
        adminEmail,
        process.env.BOOTSTRAP_ADMIN_NAME || "Platform Admin",
        hashPassword(adminPassword),
        encrypt(adminTotp),
      ],
    );
  }

  // Optional non-production simulation dataset seed (explicitly blocked in production).
  const seedSim = !isProd() && process.env.SEED_SIMULATION === "true";
  const hasOrgs = (await c.query("SELECT 1 FROM organizations LIMIT 1")).rowCount;
  if (!seedSim || hasOrgs) return;

  const domain = process.env.SEED_EMAIL_DOMAIN || "ambupath.local";
  const pw = process.env.SEED_STAFF_PASSWORD;
  const totp = process.env.SEED_STAFF_TOTP_SECRET;
  if (!pw || !totp) {
    console.warn(
      "SEED_SIMULATION=true requested but SEED_STAFF_PASSWORD / SEED_STAFF_TOTP_SECRET not set; skipping staff seed.",
    );
    return;
  }

  const addOrg = async (id: string, name: string, type: string) =>
    c.query(
      "INSERT INTO organizations(id,name,type,provenance) VALUES($1,$2,$3,'SIMULATED') ON CONFLICT(id) DO NOTHING",
      [id, name, type],
    );
  await addOrg(uuid(1), "Delhi Response Authority", "AUTHORITY");
  for (const [alias, role, name] of seedStaff) {
    await c.query(
      "INSERT INTO users(org_id,email,role,display_name,password_hash,mfa_enabled,mfa_secret_enc,provenance) VALUES($1,$2,$3,$4,$5,true,$6,'SIMULATED') ON CONFLICT(email) DO NOTHING",
      [
        uuid(1),
        `${alias}@${domain}`,
        role,
        name,
        hashPassword(pw),
        encrypt(totp),
      ],
    );
  }
  for (const v of seedFleet) {
    await c.query(
      "INSERT INTO ambulances(id,org_id,registration_no,callsign,level,status,provenance) VALUES($1,$2,$3,$4,'ALS','AVAILABLE','SIMULATED') ON CONFLICT(id) DO NOTHING",
      [v.id, uuid(1), "UNIT-" + v.call, v.call],
    );
  }
  for (const [i, h] of seedHospitals.entries()) {
    const org = uuid(300 + i);
    await addOrg(org, h.name, "HOSPITAL");
    await c.query(
      "INSERT INTO users(org_id,email,role,display_name,password_hash,mfa_enabled,mfa_secret_enc,provenance) VALUES($1,$2,'HOSPITAL_STAFF',$3,$4,true,$5,'SIMULATED') ON CONFLICT(email) DO NOTHING",
      [org, `hospital${i + 1}@${domain}`, h.name, hashPassword(pw), encrypt(totp)],
    );
    await c.query(
      "INSERT INTO hospitals(id,org_id,name,location,provenance) VALUES($1,$2,$3,ST_MakePoint($4,$5)::geography,'SIMULATED') ON CONFLICT(id) DO NOTHING",
      [h.id, org, h.name, ...h.point],
    );
    for (const code of h.caps) {
      await c.query(
        "INSERT INTO capability_catalog VALUES ($1,$1) ON CONFLICT DO NOTHING",
        [code],
      );
      await c.query(
        "INSERT INTO hospital_capabilities(hospital_id,capability_code) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [h.id, code],
      );
    }
    await capacity(h, c, true);
  }
}

export async function loadCatalog(): Promise<{
  hospitals: Hospital[];
  fleet: Vehicle[];
}> {
  const hRows = (
    await db.query(`
      SELECT h.id, h.name, h.address, h.emergency_phone, h.external_id, h.source_license,
             h.diversion, h.provenance,
             ST_X(h.location::geometry) AS lon, ST_Y(h.location::geometry) AS lat,
             COALESCE(array_agg(DISTINCT hc.capability_code) FILTER (WHERE hc.capability_code IS NOT NULL), '{}') AS caps
      FROM hospitals h
      LEFT JOIN hospital_capabilities hc ON hc.hospital_id = h.id
      WHERE h.active = true
      GROUP BY h.id
      ORDER BY h.name
    `)
  ).rows;

  const rRows = (
    await db.query(
      "SELECT hospital_id, resource_code, available, total, updated_at FROM hospital_resources",
    )
  ).rows;
  const byHospital = new Map<string, typeof rRows>();
  for (const r of rRows) {
    const arr = byHospital.get(r.hospital_id) ?? [];
    arr.push(r);
    byHospital.set(r.hospital_id, arr);
  }

  const hospitals: Hospital[] = hRows.map((row) => {
    const div = (row.diversion || {}) as Record<string, boolean>;
    const { all, ...byComplaint } = div;
    const h: Hospital = {
      id: row.id,
      name: row.name,
      point: [Number(row.lon), Number(row.lat)],
      address: row.address || undefined,
      phone: row.emergency_phone || undefined,
      externalId: row.external_id || undefined,
      sourceLicense: row.source_license || undefined,
      caps: row.caps.length ? row.caps : ["ED"],
      available: 0,
      total: 0,
      icu: 0,
      vents: 0,
      nicu: 0,
      ot: 0,
      divert: !!all,
      diversionByComplaint: byComplaint,
      updated: 0,
      provenance: row.provenance as Provenance,
    };
    for (const r of byHospital.get(row.id) ?? []) {
      if (r.resource_code === "ED_BAYS") {
        h.available = r.available;
        h.total = r.total;
        h.updated = +new Date(r.updated_at);
      } else if (r.resource_code === "ICU_BEDS") h.icu = r.available;
      else if (r.resource_code === "VENTILATORS") h.vents = r.available;
      else if (r.resource_code === "NICU_BEDS") h.nicu = r.available;
      else if (r.resource_code === "OT_AVAILABLE") h.ot = r.available;
    }
    return h;
  });

  const aRows = (
    await db.query(
      "SELECT id, callsign, provenance FROM ambulances ORDER BY callsign",
    )
  ).rows;
  const fleet: Vehicle[] = aRows.map((row) => {
    const depot = seedFleet.find((v) => v.id === row.id || v.call === row.callsign);
    return {
      id: row.id,
      call: row.callsign,
      point: depot?.point ?? [77.2074, 28.5684],
      provenance: row.provenance as Provenance,
    };
  });

  return {
    hospitals: hospitals.length || isProd() ? hospitals : seedHospitals,
    fleet: fleet.length || isProd() ? fleet : seedFleet,
  };
}

export async function init() {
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
    await seedBootstrap(c);
  });
  await keyRecord();
  await redis.connect();

  const { hospitals, fleet } = await loadCatalog();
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
    (await db.query("SELECT value FROM app_settings WHERE name='halted'"))
      .rows[0]?.value ?? false;
  return { config, trips, halted, hospitals, fleet };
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
        actor === "sim" ? "SIM" : actor === "system" ? "SYSTEM" : "USER",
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
