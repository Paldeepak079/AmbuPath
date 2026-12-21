// Local Android notification check. No test-send route is exposed by the app.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv } from "node:util";
import pg from "pg";
import { pushSubscriptionSchema } from "../packages/protocol/src/index.ts";

const port = 43173;
const base = `http://127.0.0.1:${port}`;
const local = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const vapid = {
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || local.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || local.VAPID_PRIVATE_KEY,
  VAPID_SUBJECT:
    process.env.VAPID_SUBJECT ||
    local.VAPID_SUBJECT ||
    "mailto:ops@ambupath.local",
};
if (!vapid.VAPID_PUBLIC_KEY || !vapid.VAPID_PRIVATE_KEY)
  throw Error("Set the two VAPID keys in .env or the shell before testing.");
if (!existsSync("apps/web/dist/sw.js")) throw Error("Run pnpm build first.");

const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const containers: string[] = [];
function service(image: string, port: number, args: string[]) {
  const id = docker(
    "run",
    "--rm",
    "-d",
    "-p",
    `127.0.0.1::${port}`,
    ...args,
    image,
  );
  if (!/^[0-9a-f]{64}$/.test(id))
    throw Error("Failed to identify test container.");
  containers.push(id);
  const binding = docker("port", id, `${port}/tcp`);
  if (!/^127\.0\.0\.1:\d+$/.test(binding))
    throw Error("Expected loopback binding.");
  return binding.split(":")[1];
}

mkdirSync(".artifacts", { recursive: true });
const artifacts = realpathSync(".artifacts");
if (dirname(artifacts) !== realpathSync("."))
  throw Error("The test key directory must stay inside this checkout.");
const keyDir = mkdtempSync(join(artifacts, "phone-check-"));
let app: ChildProcess | undefined;
let db: pg.Client | undefined;
const terminal = createInterface({
  input: process.stdin,
  output: process.stdout,
});
const expire = setTimeout(() => terminal.close(), 30 * 60_000);
terminal.on("SIGINT", () => terminal.close());
process.once("SIGTERM", () => terminal.close());

try {
  const password = randomBytes(24).toString("hex");
  const pgPort = service("postgis/postgis:16-3.5", 5432, [
    "--tmpfs",
    "/var/lib/postgresql/data",
    "-e",
    "POSTGRES_USER=ambupath",
    "-e",
    "POSTGRES_DB=ambupath",
    "-e",
    `POSTGRES_PASSWORD=${password}`,
  ]);
  const redisPort = service("redis:7-alpine", 6379, ["--tmpfs", "/data"]);
  Object.assign(process.env, vapid, {
    KEY_DIR: keyDir,
    MASTER_KEY_HEX: randomBytes(32).toString("hex"),
    SMS_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
    SMS_GATEWAY_URL: "",
    SMS_GATEWAY_API_KEY: "",
    BOOTSTRAP_ADMIN_EMAIL: "",
    APP_ENV: "development",
    NODE_ENV: "development",
    SEED_SIMULATION: "false",
    ALLOW_SIMULATION: "true",
    REDIS_PUBSUB: "false",
    DRIVER_WEB_PUSH_ENABLED: "true",
    HOST: "127.0.0.1",
    PORT: String(port),
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "ambupath",
    PGPASSWORD: password,
    PGDATABASE: "ambupath",
    REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    OSRM_URL: "http://127.0.0.1:55000",
  });
  const { decrypt } = await import("../apps/server/src/trust.ts");
  const { sendWebPush } = await import("../apps/server/src/push.ts");
  for (let attempt = 0; ; attempt++) {
    try {
      docker(
        "exec",
        containers[0],
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "ambupath",
      );
      break;
    } catch {
      if (attempt >= 60) throw Error("Temporary database did not start.");
      await sleep(500);
    }
  }
  app = spawn(
    process.execPath,
    ["--import", "tsx", "apps/server/src/start.ts"],
    {
      stdio: ["ignore", "inherit", "inherit"],
      windowsHide: true,
    },
  );
  for (let attempt = 0; ; attempt++) {
    if (app.exitCode !== null || attempt >= 60)
      throw Error(
        "Check port 43173 and start OSRM with docker compose up -d osrm.",
      );
    const ready = await fetch(base + "/api/v1/ready", {
      signal: AbortSignal.timeout(1500),
    }).catch(() => null);
    if (ready?.ok) break;
    await sleep(500);
  }
  db = new pg.Client();
  await db.connect();
  const active = await (await fetch(base + "/api/v1/config/public")).json();
  if (active.vapidPublicKey !== vapid.VAPID_PUBLIC_KEY)
    throw Error("The test server did not advertise the expected VAPID key.");
  console.log(
    "Open http://localhost:43173/?view=driver over USB. Uncheck Use device GPS before registering.",
  );
  console.log(
    "Commands: status, foreground, background, closed, quit. Sessions expire after 30 minutes.",
  );
  let lastSent = 0;
  for await (const line of terminal) {
    const action = line.trim().toLowerCase();
    if (action === "quit") break;
    const { rows } = await db.query(
      `SELECT push_endpoint_enc FROM civilian_devices d
       WHERE push_endpoint_enc IS NOT NULL AND EXISTS (
         SELECT 1 FROM consents WHERE civilian_device_id = d.id
         AND withdrawn_at IS NULL AND 'alerts' = ANY(scopes)
       ) LIMIT 2`,
    );
    if (action === "status" || rows.length !== 1) {
      console.log(
        rows.length === 1
          ? "One opted-in subscription is ready."
          : rows.length
            ? "Multiple subscriptions. Restart with one test phone."
            : "No opted-in subscription yet.",
      );
      continue;
    }
    if (!["foreground", "background", "closed"].includes(action)) continue;
    if (Date.now() - lastSent < 5000) {
      console.log("Wait five seconds between checks.");
      continue;
    }
    const sub = pushSubscriptionSchema.parse(
      JSON.parse(decrypt(rows[0].push_endpoint_enc)),
    );
    const endpoint = new URL(sub.endpoint);
    if (
      endpoint.origin !== "https://fcm.googleapis.com" ||
      endpoint.username ||
      endpoint.password
    ) {
      console.log("Only Android Chrome FCM subscriptions are supported.");
      continue;
    }
    lastSent = Date.now();
    try {
      const result = await sendWebPush(
        sub,
        {
          title: "AmbuPath notification test",
          body: `Test only · ${action} · No action needed.`,
          tag: `ambupath-test-${action}`,
          stage: "A1",
        },
        { ttl: 30, urgency: "normal" },
      );
      console.log(
        action,
        result.sent
          ? "Accepted by provider. Confirm display on the phone."
          : `Provider rejected request (${result.status ?? result.reason}).`,
      );
    } catch {
      console.log("Test could not reach the provider or use the subscription.");
    }
  }
} finally {
  clearTimeout(expire);
  terminal.close();
  if (app && app.exitCode === null) app.kill();
  await db?.end().catch(() => {});
  for (const id of containers) {
    try {
      docker("stop", "-t", "2", id);
    } catch {
      console.warn("Check for a remaining test container", id.slice(0, 12));
    }
  }
  if (realpathSync(keyDir) === keyDir && dirname(keyDir) === artifacts)
    rmSync(keyDir, { recursive: true, force: true });
}
