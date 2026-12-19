/**
 * Provision or rotate a staff account with Argon2id password hashing and a unique TOTP secret.
 *
 * Usage:
 *   pnpm exec tsx infra/seeds/create-staff.ts \
 *     --email ops@example.org --role ADMIN --name "Operations Admin" \
 *     --password "<strong-password>" [--org-id <uuid>] [--hospital-id <uuid>] [--totp-secret <base32>]
 */
import { randomBytes } from "node:crypto";
import * as OTPAuth from "otpauth";
import { db } from "../../apps/server/src/storage.ts";
import { encrypt, hashPassword } from "../../apps/server/src/trust.ts";
import { roles, type Role } from "../../packages/protocol/src/index.ts";
import { uuid } from "./delhi.ts";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const email = arg("email")?.toLowerCase();
const role = arg("role") as Role | undefined;
const name = arg("name") || email;
const password = arg("password") || process.env.STAFF_PASSWORD;
const hospitalId = arg("hospital-id");
let orgId = arg("org-id");

if (!email || !role || !roles.includes(role) || role === "CIVILIAN_DEVICE") {
  console.error(
    "Required: --email <email> --role <ADMIN|DISPATCHER|AMBULANCE_CREW|HOSPITAL_STAFF|AUTHORITY_SUPERVISOR|AUDITOR|SIM_OPERATOR>",
  );
  process.exit(1);
}
if (!password || password.length < 10) {
  console.error("Provide --password (min 10 chars) or STAFF_PASSWORD env var.");
  process.exit(1);
}

const secretBase32 =
  arg("totp-secret") ||
  new OTPAuth.Secret({ size: 20 }).base32;

const totp = new OTPAuth.TOTP({
  issuer: "AmbuPath",
  label: email,
  secret: secretBase32,
});

try {
  if (hospitalId) {
    const h = await db.query("SELECT org_id FROM hospitals WHERE id=$1", [
      hospitalId,
    ]);
    if (!h.rowCount) throw new Error(`Hospital not found: ${hospitalId}`);
    orgId = h.rows[0].org_id;
  }
  if (!orgId) {
    orgId = uuid(1);
    await db.query(
      "INSERT INTO organizations(id,name,type,provenance) VALUES($1,$2,'AUTHORITY','LIVE') ON CONFLICT(id) DO NOTHING",
      [orgId, process.env.ORG_NAME || "AmbuPath Authority"],
    );
  }
  const res = await db.query(
    `INSERT INTO users(org_id,email,role,display_name,password_hash,mfa_enabled,mfa_secret_enc,status,provenance)
     VALUES($1,$2,$3,$4,$5,true,$6,'ACTIVE','LIVE')
     ON CONFLICT(email) DO UPDATE
       SET role=$3, display_name=$4, password_hash=$5, mfa_secret_enc=$6, mfa_enabled=true, status='ACTIVE', failed_logins=0
     RETURNING id, email, role`,
    [
      orgId,
      email,
      role,
      name,
      hashPassword(password),
      encrypt(secretBase32),
    ],
  );
  console.log("Provisioned user:", res.rows[0]);
  console.log("TOTP secret (store in authenticator app):", secretBase32);
  console.log("otpauth URI:", totp.toString());
  console.log("ID token salt hint:", randomBytes(4).toString("hex"));
} finally {
  await db.end();
}
