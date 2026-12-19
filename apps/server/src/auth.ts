import {
  type Viewer,
  type Role,
  type Vehicle,
  credentials,
  activation,
  signText,
  consent,
  pushSubscriptionSchema,
  refreshSchema,
} from "../../../packages/protocol/src/index.ts";
import { db, redis, audit } from "./storage.ts";
import {
  totp,
  passwordOK,
  decrypt,
  encrypt,
  issue,
  readSession,
  nonce,
  mac,
  valid,
  generateRefreshToken,
  hashToken,
} from "./trust.ts";
import { check, roles } from "./journeys.ts";
import { createPublicKey, randomBytes } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { z } from "zod";
import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    me: Viewer;
  }
}

const REFRESH_TTL_S = 604800; // 7 days
export const sessionKey = (sid: string) => "session:" + sid;

export async function authenticate(token: string) {
  let me: Viewer;
  try {
    me = await readSession(token);
  } catch {
    throw Object.assign(Error("AUTH_REQUIRED"), { statusCode: 401 });
  }
  const stored = await redis.get(sessionKey(me.session));
  check(stored, "SESSION_INVALID", 401);
  const session: Viewer = JSON.parse(stored);
  check(
    session.id === me.id && session.device === me.device,
    "SESSION_INVALID",
    401,
  );
  if (me.device) {
    const row = (
      await db.query(
        "SELECT d.key_thumbprint FROM devices d JOIN crew_sessions s ON s.device_id=d.id WHERE d.id=$1 AND s.user_id=$2 AND d.status='ACTIVE' AND s.ended_at IS NULL",
        [me.device, me.id],
      )
    ).rows[0];
    check(row, "DEVICE_REVOKED", 401);
    check(me.jkt && row.key_thumbprint === me.jkt, "DEVICE_BINDING_MISMATCH", 401);
  }
  return session;
}

async function login(me: Viewer, family = nonce()) {
  await redis.set(sessionKey(me.session), JSON.stringify(me), { EX: 900 });
  const refresh = generateRefreshToken();
  const rHash = hashToken(refresh);
  await redis
    .multi()
    .set(
      "refresh:" + rHash,
      JSON.stringify({ me, family, used: false }),
      { EX: REFRESH_TTL_S },
    )
    .set("refresh_fam:" + family, rHash, { EX: REFRESH_TTL_S })
    .exec();
  return {
    token: await issue(me),
    refresh_token: refresh,
    me,
    expires: Date.now() + 900000,
    provenance: "LIVE" as const,
  };
}

export async function destroyPresence(id: string) {
  const pid = await redis.get("pid:" + id);
  if (pid) {
    const old = await redis.get("presence:" + pid);
    if (old) await redis.zRem("cell7:" + JSON.parse(old).cell, pid);
    await redis.del(["presence:" + pid, "pid:" + id]);
  }
}

export function identity(
  app: FastifyInstance,
  prefix: string,
  getFleet: () => Vehicle[],
) {
  app.post(
    prefix + "/auth/staff/login",
    { config: { rateLimit: { max: 15, timeWindow: "1 minute" } } },
    async (req) => {
      const input = credentials.parse(req.body);
      const name = input.email.toLowerCase();
      const key = "failed:" + mac(name);
      check(
        Number(await redis.get(key)) < 8,
        "Too many attempts · wait 60 seconds",
        429,
      );
      const user = (
        await db.query(
          "SELECT u.*,h.id hospital FROM users u LEFT JOIN hospitals h ON u.org_id=h.org_id WHERE u.email=$1 AND u.status='ACTIVE'",
          [name],
        )
      ).rows[0];
      if (
        !user ||
        !passwordOK(user.password_hash, input.password) ||
        !user.mfa_secret_enc ||
        totp(decrypt(user.mfa_secret_enc)).validate({
          token: input.otp,
          window: 1,
        }) === null
      ) {
        await redis.multi().incr(key).expire(key, 60).exec();
        await audit(user?.id || "unknown", "LOGIN_DENIED");
        check(false, "Invalid credentials or authenticator code", 401);
      }
      await redis.del(key);
      await db.query("UPDATE users SET last_login_at=now(), failed_logins=0 WHERE id=$1", [
        user.id,
      ]);
      await audit(user.id, "LOGIN_MFA");
      return login({
        role: user.role as Role,
        id: user.id,
        hospital: user.hospital ?? undefined,
        name: user.display_name,
        session: nonce(),
      });
    },
  );

  app.post(prefix + "/auth/logout", async (req) => {
    await redis.del(sessionKey(req.me.session));
    if (req.me.device)
      await db.query(
        "UPDATE crew_sessions SET ended_at=now(),end_reason='logout' WHERE device_id=$1 AND ended_at IS NULL",
        [req.me.device],
      );
    if (req.me.role === "CIVILIAN_DEVICE") await destroyPresence(req.me.id);
    else await audit(req.me.id, "LOGOUT");
    return { ok: true };
  });

  app.post(
    prefix + "/auth/refresh",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req) => {
      const parsed = refreshSchema.parse(req.body ?? {});
      if (parsed.refresh_token) {
        const rHash = hashToken(parsed.refresh_token);
        const recRaw = await redis.get("refresh:" + rHash);
        check(recRaw, "SESSION_INVALID", 401);
        const rec = JSON.parse(recRaw) as {
          me: Viewer;
          family: string;
          used: boolean;
        };
        if (rec.used) {
          // Reuse detected: invalidate entire refresh family and session.
          await redis.del(["refresh_fam:" + rec.family, sessionKey(rec.me.session)]);
          await audit(rec.me.id, "REFRESH_REUSE_DETECTED");
          check(false, "SESSION_INVALID", 401);
        }
        const current = await redis.get("refresh_fam:" + rec.family);
        if (current !== rHash) {
          await redis.del(["refresh_fam:" + rec.family, sessionKey(rec.me.session)]);
          check(false, "SESSION_INVALID", 401);
        }
        await redis.set(
          "refresh:" + rHash,
          JSON.stringify({ ...rec, used: true }),
          { EX: REFRESH_TTL_S },
        );
        await redis.del(sessionKey(rec.me.session));
        return login({ ...rec.me, session: nonce() }, rec.family);
      }
      const s = await redis.getDel(sessionKey(req.me.session));
      check(s, "SESSION_INVALID", 401);
      return login({ ...req.me, session: nonce() });
    },
  );

  app.post(prefix + "/devices/enroll", async (req) => {
    roles(req.me, "AMBULANCE_CREW", "ADMIN", "AUTHORITY_SUPERVISOR");
    const d = z
      .strictObject({
        ambulance: z.uuid(),
        key: z.object({
          kty: z.literal("EC"),
          crv: z.literal("P-256"),
          x: z.string().length(43),
          y: z.string().length(43),
        }),
      })
      .parse(req.body);
    check(
      getFleet().some((v) => v.id === d.ambulance),
      "Unknown vehicle",
      400,
    );
    try {
      createPublicKey({ key: d.key, format: "jwk" });
    } catch {
      check(false, "Invalid public key", 400);
    }
    const thumb = await calculateJwkThumbprint(d.key);
    const device = (
      await db.query(
        "INSERT INTO devices(ambulance_id,public_key_jwk,key_thumbprint,enrolled_by,provenance) VALUES($1,$2,$3,$4,'LIVE') ON CONFLICT(key_thumbprint) DO UPDATE SET last_seen_at=now() RETURNING id,status,ambulance_id",
        [d.ambulance, d.key, thumb, req.me.id],
      )
    ).rows[0];
    await audit(req.me.id, "DEVICE_REQUEST", device.id);
    return device;
  });

  app.get(prefix + "/devices", async (req) => {
    roles(req.me, "ADMIN", "AMBULANCE_CREW", "AUTHORITY_SUPERVISOR");
    return (
      await db.query(
        "SELECT id,ambulance_id,status,short_id,key_thumbprint,enrolled_at,attestation_state,provenance FROM devices WHERE ($1::uuid IS NULL OR enrolled_by=$1) ORDER BY enrolled_at DESC",
        [req.me.role === "AMBULANCE_CREW" ? req.me.id : null],
      )
    ).rows;
  });

  app.post<{ Params: { id: string } }>(
    prefix + "/devices/:id/rotate-key",
    async (req) => {
      roles(req.me, "ADMIN");
      const id = z.uuid().parse(req.params.id);
      const body = z
        .strictObject({
          key: z.object({
            kty: z.literal("EC"),
            crv: z.literal("P-256"),
            x: z.string().length(43),
            y: z.string().length(43),
          }),
        })
        .parse(req.body);
      try {
        createPublicKey({ key: body.key, format: "jwk" });
      } catch {
        check(false, "Invalid public key", 400);
      }
      const thumb = await calculateJwkThumbprint(body.key);
      const updated = await db.query(
        "UPDATE devices SET public_key_jwk=$2, key_thumbprint=$3, last_seen_at=now() WHERE id=$1 AND status<>'REVOKED' RETURNING id",
        [id, body.key, thumb],
      );
      check(updated.rowCount, "Device unavailable", 404);
      await db.query(
        "UPDATE crew_sessions SET ended_at=now(), end_reason='key_rotated' WHERE device_id=$1 AND ended_at IS NULL",
        [id],
      );
      await audit(req.me.id, "DEVICE_KEY_ROTATED", id);
      return { id, key_thumbprint: thumb };
    },
  );

  app.post<{ Params: { id: string; action: string } }>(
    prefix + "/devices/:id/:action",
    async (req) => {
      roles(req.me, "ADMIN");
      const { id, action } = req.params;
      const next = {
        approve: "ACTIVE",
        revoke: "REVOKED",
        suspend: "SUSPENDED",
      }[action];
      check(next, "Unsupported status", 400);
      const result = await db.query(
        "UPDATE devices SET status=$2::device_status_t,short_id=coalesce(short_id,nextval('device_ref_seq')),approved_by=$3,revoked_at=CASE WHEN $2::device_status_t='REVOKED' THEN now() END WHERE id=$1 AND status<>'REVOKED' RETURNING id",
        [z.uuid().parse(id), next, req.me.id],
      );
      check(result.rowCount, "Device unavailable");
      if (next !== "ACTIVE")
        await db.query(
          "UPDATE crew_sessions SET ended_at=now(),end_reason=$2 WHERE device_id=$1 AND ended_at IS NULL",
          [id, next],
        );
      await audit(req.me.id, "DEVICE_" + next, id);
      return { status: next };
    },
  );

  app.post(prefix + "/auth/device/challenge", async (req) => {
    roles(req.me, "AMBULANCE_CREW");
    const { device_id } = z
      .strictObject({ device_id: z.uuid() })
      .parse(req.body);
    const owned = (
      await db.query(
        "SELECT id FROM devices WHERE id=$1 AND (enrolled_by=$2 OR ambulance_id=$3::uuid) AND status<>'REVOKED'",
        [device_id, req.me.id, req.me.sub ?? null],
      )
    ).rowCount;
    check(owned, "Device not assigned to this crew account", 403);
    const n = nonce();
    await redis.set("nonce:" + device_id + ":" + n, req.me.id, {
      EX: 60,
      NX: true,
    });
    return { nonce: n, ts: Date.now(), exp: Date.now() + 60000 };
  });

  app.post(prefix + "/auth/device/token", async (req) => {
    roles(req.me, "AMBULANCE_CREW");
    const { device_id, ts, signature, nonce: n } = activation.parse(req.body);
    const d = (
      await db.query("SELECT * FROM devices WHERE id=$1 AND status='ACTIVE'", [
        device_id,
      ])
    ).rows[0];
    check(d, "Device awaiting admin approval or revoked", 403);
    check(
      Math.abs(Date.now() - ts) < 60000 &&
        valid(
          signText("duty", d.ambulance_id, n, ts, device_id),
          signature,
          createPublicKey({ key: d.public_key_jwk, format: "jwk" }),
        ),
      "SIGNATURE_INVALID",
      401,
    );
    check(
      (await redis.getDel("nonce:" + device_id + ":" + n)) === req.me.id,
      "REPLAY_DETECTED",
    );
    await db.query(
      "INSERT INTO crew_sessions(user_id,device_id,ambulance_id) VALUES($1,$2,$3) ON CONFLICT(device_id) WHERE ended_at IS NULL DO NOTHING",
      [req.me.id, device_id, d.ambulance_id],
    );
    check(
      (
        await db.query(
          "SELECT 1 FROM crew_sessions WHERE device_id=$1 AND user_id=$2 AND ended_at IS NULL",
          [device_id, req.me.id],
        )
      ).rowCount,
      "Unit already on duty",
    );
    await redis.del(sessionKey(req.me.session));
    await audit(req.me.id, "DUTY_STARTED", d.id);
    return login({
      ...req.me,
      device: d.id,
      jkt: d.key_thumbprint,
      sub: d.ambulance_id,
      session: nonce(),
    });
  });

  app.post(
    prefix + "/civilians/register",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req) => {
      const scopes = consent.parse(req.body);
      const id = (
        await db.query(
          "INSERT INTO civilian_devices(pseudonym_seed,platform,locale,provenance) VALUES($1,'PWA',$2,'LIVE') RETURNING id",
          [randomBytes(32), scopes.language],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO consents(civilian_device_id,policy_version,scopes,granted_at) VALUES($1,'1',$2,now())",
        [
          id,
          Object.keys(scopes).filter(
            (x) => scopes[x as keyof typeof scopes] === true,
          ),
        ],
      );
      return login({
        role: "CIVILIAN_DEVICE",
        name: "Anonymous driver",
        id,
        session: nonce(),
      });
    },
  );

  app.post(prefix + "/civilians/me/push-subscription", async (req) => {
    roles(req.me, "CIVILIAN_DEVICE");
    const sub = pushSubscriptionSchema.parse(req.body);
    await db.query(
      "UPDATE civilian_devices SET push_endpoint_enc=$2, last_active_day=current_date WHERE id=$1",
      [req.me.id, encrypt(JSON.stringify(sub))],
    );
    return { ok: true };
  });

  app.get(prefix + "/civilians/me/data", async (req) => {
    roles(req.me, "CIVILIAN_DEVICE");
    return (
      await db.query(
        "SELECT platform,locale,created_at,policy_version,scopes,(push_endpoint_enc IS NOT NULL) AS push_enabled FROM civilian_devices id_device JOIN consents ON civilian_device_id=id_device.id WHERE id_device.id=$1 AND withdrawn_at IS NULL",
        [req.me.id],
      )
    ).rows[0];
  });

  app.put(prefix + "/civilians/me/consent", async (req) => {
    roles(req.me, "CIVILIAN_DEVICE");
    const s = consent.parse(req.body);
    await destroyPresence(req.me.id);
    await db.query(
      "UPDATE consents SET scopes=$2 WHERE civilian_device_id=$1",
      [
        req.me.id,
        Object.keys(s).filter((k) => s[k as keyof typeof s] === true),
      ],
    );
    await db.query("UPDATE civilian_devices SET locale=$2 WHERE id=$1", [
      req.me.id,
      s.language,
    ]);
    return { ok: true };
  });

  app.delete(prefix + "/civilians/me", async (req, res) => {
    roles(req.me, "CIVILIAN_DEVICE");
    await redis.del(sessionKey(req.me.session));
    await destroyPresence(req.me.id);
    await db.query("DELETE FROM civilian_devices WHERE id=$1", [req.me.id]);
    return res.code(204).send();
  });
}
