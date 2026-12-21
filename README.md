# AmbuPath

AmbuPath is a software-only, privacy-first emergency-response coordination platform. It connects dispatchers, ambulance crews, civilian drivers, hospitals, supervisors, and auditors using real OpenStreetMap routing (self-hosted OSRM), ES256 cryptographic signing, the Hot-Cell Presence Protocol (HCPP), authenticated SMS fallback (`AP1`), and a tamper-evident hash-chained audit log.

> **Important:** AmbuPath is an **advisory coordination layer**. It never controls traffic signals or replaces sirens or official emergency dispatch (112/CAD). See [LIMITATIONS.md](LIMITATIONS.md) before any field use.

---

## Architecture Overview

| Workspace | Purpose |
|---|---|
| `packages/protocol` | Shared Zod schemas, enums, alert message keys, SMS & WS payload contracts |
| `packages/core` | Pure adaptive corridor engine (`A1/A2/A3/CLEAR`), geohash/HCPP index helpers, Hospital Matcher |
| `apps/server` | Fastify + WebSocket modular monolith, Auth/MFA/RBAC, device-bound JWTs (`cnf.jkt`), rotating refresh tokens, HMAC SMS webhooks, Prometheus `/metrics`, PostgreSQL/PostGIS + Redis |
| `apps/web` | Authority/Dispatch console, MapLibre 3D map, Data Sources provenance inspector, Service Worker (with `push` & `notificationclick` handlers) |
| `apps/pwa` | Ambulance Crew terminal (device key enrollment, hold-to-activate, live GPS telemetry, triage, hospital selection), Hospital Portal (per-complaint diversion, decline reasons, capacity freshness), Civilian Driver Mode (consent, HCPP, Web Speech EN/HI, JWS verifier) |
| `apps/sim` | Seeded deterministic simulator & parameter-sweep CLI (`AMBUPATH` vs `BASELINE`, labelled model-conditional) |
| `infra/` | PostGIS migrations (`0001_init.sql`, `0002_demo.sql`, `0003_production.sql`), OSRM prep script, staff provisioning CLI, real hospital & traffic dataset importers |

---

## Quick Start

### 1. Configure Environment
```bash
cp .env.example .env
```
Set strong values for `DB_PASSWORD`, `MASTER_KEY_HEX` (64 hex chars), `SMS_WEBHOOK_SECRET`, and your bootstrap admin account (`BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `BOOTSTRAP_ADMIN_TOTP_SECRET`).

For local development/testing only, you can also set `APP_ENV=development`, `ALLOW_SIMULATION=true`, and `SEED_SIMULATION=true` (ignored automatically when `APP_ENV=production`).

### 2. Start Services
```bash
docker compose up -d --build
node tests/ready.mjs
```
Services bind to loopback by default:
- Web & API: `http://127.0.0.1:4173`
- PostgreSQL + PostGIS: `127.0.0.1:55432`
- Redis: `127.0.0.1:56379`
- OSRM: `127.0.0.1:55000`

### 3. Provision Real Staff Accounts
Generate unique Argon2id password hashes and per-user TOTP MFA secrets:
```bash
pnpm create-staff --email dispatch@your-org.org --role DISPATCHER --name "Control Room" --password "<strong-password>"
```
Add the printed `otpauth://` URI to an authenticator app.

### 4. Import Real Hospital & Traffic Data
See [DATA_SOURCES.md](DATA_SOURCES.md) for verified open datasets (`data.gov.in`, ABDM HFR, OpenStreetMap Overpass, Kaggle CC BY 4.0 traffic probes, TomTom/HERE APIs).
```bash
pnpm import-hospitals --format overpass --file delhi-hospitals.json --dry-run
pnpm import-hospitals --format overpass --file delhi-hospitals.json
pnpm convert-traffic --in raw-speeds.csv --out infra/osrm/speeds.csv
```

---

## Alert Vehicles Ahead

On an approved leg, use the crew terminal that requested activation. Select **Stream device GPS**, then **Alert Vehicles Ahead** when the button becomes available. Each connected driver who has enabled GPS Driver Mode and consented to location and alerts can receive one signed urgent message per encounter. The dashboard shows the number of distinct devices that confirmed display within two seconds. Unconfirmed sends appear separately. A confirmation says nothing about whether the driver read the message or moved.

The server compares both headings with the local bearings of the active route. It requires a positive along-route gap greater than the combined reported GPS uncertainties and within the adaptive corridor length. Both fixes must be less than eight seconds old, accurate to 10 m or better, moving at least 1.39 m/s, within 7 m of the route and within 30° of its direction. A closer mapped street can disqualify a fix. Stopped vehicles and uncertain headings can be missed. GPS and map geometry cannot prove physical lane occupancy.

Delivery uses the active authenticated WebSocket. The driver sees the urgent message in English or Hindi, with optional foreground speech and a local device notification if permission is granted. This action has no SMS, queued Web Push or simulation broadcast fallback. It works on the single application instance hosting the crew and driver connections. Repeat taps are suppressed until reliable samples show an exit for at least three seconds followed by re-entry. Encounter state is held in server memory.

### Driver notifications

Signed alerts use WebSocket. For an optional A1 fallback, set `DRIVER_WEB_PUSH_ENABLED=true` and configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in the server environment. Docker Compose passes these through from `.env`. Restart the server after changing them. The flag defaults to `false`.

On HTTPS or localhost, register in Driver mode with alerts and location enabled. Select **Enable driver notifications** and grant permission. If permission is already granted, use **Enable or refresh A1 Web Push**. **View stored data** shows whether the server has saved the subscription.

The fallback applies to an already targeted driver when the WebSocket cannot queue an A1 alert. A disconnected driver who is no longer in the live recipient set will not receive new alerts. A2, A3, CLEAR, and crew-triggered alerts stay on WebSocket. A local notification from an open page can still appear when server push is disabled.

### Test Web Push on an Android phone

`pnpm phone:check` starts a separate development server on loopback with temporary PostgreSQL and Redis containers. It uses the VAPID keys from the shell or `.env` and enables push only for this run. The command sends clearly labelled test notifications to one opted-in Chrome subscription. It requires no incident, location or staff account.

1. With Docker running, run `docker compose up -d osrm`, `pnpm build` and then `pnpm phone:check`. Keep that terminal open. The check expires after 30 minutes.
2. Connect the test phone to this computer by USB and authorize debugging. In another terminal run `adb -d reverse --no-rebind tcp:43173 tcp:43173`. Open [Driver mode on the phone](http://localhost:43173/?view=driver) in Chrome. The phone needs internet access for Web Push.
3. Uncheck **Use device GPS**, leave alerts enabled and select **Agree & enable Drive Mode**. Select **Enable driver notifications** or **Enable or refresh A1 Web Push**, then grant notification permission. Type `status` in the first terminal to confirm registration.
4. Type `foreground` with the tab visible. Press Home on the phone and type `background`. Close the test tab without force-stopping Chrome and type `closed`. Wait for each notification before the next check. Record provider acceptance and visible notifications separately.
5. Type `quit` to dispose of the test services. Run `adb -d reverse --remove tcp:43173` and disable USB debugging if it was enabled just for this check. Clear the test origin’s site data in Chrome to remove the browser subscription.

If Chrome accepts the subscription but the banner is missing, check the notification shade and the site’s notification settings under **Android Settings → Apps → Chrome → Notifications**. On the test phone, enabling **Pop on screen** for `localhost:43173` raised its channel to High importance. Menu names vary by device. Change only the test site’s settings if needed.

This checks the push provider and service worker directly. It does not test whether a disconnected driver qualifies for a new live alert. See the [90-second demo and phone results](reports/phase-3-phone-demo.md).

### Test vehicle alerts on the map

Sign in as an administrator or designated simulation operator in a nonproduction environment with `ALLOW_SIMULATION=true`. Open **Operations & sim → Test vehicle alerts** or [open the simulation directly](http://localhost:4173/?view=alert-simulation). No duty assignment, real incident, GPS permission or push subscription is needed.

1. Press **Reset** to pause at 00:00, then press **Alert Vehicles Ahead**. Seven virtual drivers are placed on and near Sansad Marg in New Delhi. The amber line marks the forward corridor.
2. A and B receive the alert. C is behind, D is oncoming, E and F are on side streets, and G is beyond the corridor. Green checks mark recipients. Select any marker or row to see the alert in English or Hindi or the exclusion reason.
3. Turn off **Driver Mode** for B and press **Alert Vehicles Ahead** again. A has already received the alert, so there are no new recipients. Select **Replay traffic**, pause near the start, and send again. Only A should receive it.
4. Drag **Simulation time** to 00:40 and send again. The ambulance has passed A and B, and G is now in range. **Reset** restores the initial positions and enables all seven drivers. **Operations** returns to your workspace.

The simulation evaluates the same heading, primary route, mapped street and adaptive distance rules as the crew action. Results are modeled eligibility for virtual vehicles. No real devices receive messages and no delivery receipts, fleet assignments or incidents are created. Running a test writes an aggregate simulation audit event.

## Verification & Testing

```bash
pnpm typecheck          # TypeScript strict check
pnpm lint               # ESLint across apps, packages, tests
pnpm test               # Vitest unit, property, crypto & SMS vector tests
pnpm build              # Production Vite frontend build
pnpm sim                # S-1 through S-4, deterministic benchmark and parameter sweep
```

Live-stack verification (requires running Compose stack + `TEST_EMAIL_DOMAIN`, `TEST_STAFF_PASSWORD`, `TEST_STAFF_TOTP_SECRET`):
```bash
pnpm integration        # RBAC, refresh reuse, HMAC webhook, origin check, HCPP TTL, consent WS persistence, SMS, erasure
pnpm journey            # Full end-to-end incident lifecycle + audit verification
pnpm load               # Concurrent WS + HTTP latency probe
pnpm e2e                # Playwright E2E + visual + WCAG 2.2 AA accessibility checks
```

---

`pnpm sim` requires local OSRM. Start it with `docker compose up -d osrm` and wait for port 55000 to respond, or set `OSRM_URL` to your own instance. The CLI asserts the four targeting results and writes them to `.artifacts/scenarios.json` under `deliveryCases`.

For the isolated crew-alert browser test, point `BASE_URL` at a disposable loopback stack with simulation fixtures enabled and outbound integrations disabled. Set the three test credential variables above and `TEST_AHEAD_ISOLATED=1`, then run `pnpm exec playwright test tests/ahead.e2e.ts`. It creates an approved test incident, supplies synthetic GPS and stubs the notification surface.

## Documentation Map

- [DATA_SOURCES.md](DATA_SOURCES.md) — Verified real datasets & import scripts
- [PRD.md](PRD.md) — Product requirements & objectives
- [TRD.md](TRD.md) — Adaptive corridor math, parameters & algorithms
- [ARCHITECTURE.md](ARCHITECTURE.md) — System boundaries & degradation ladder
- [DATABASE.md](DATABASE.md) — PostGIS schema & privacy guarantees
- [API.md](API.md) — REST, WebSocket, `AP1` SMS frame & webhook specifications
- [SECURITY.md](SECURITY.md) — Threat model, crypto design, RBAC & DPDP notes
- [DESIGN.md](DESIGN.md) — Visual tokens, safety-first driver overlay & accessibility
- [IMPLEMENTATION.md](IMPLEMENTATION.md) — Phased delivery roadmap
- [TESTING.md](TESTING.md) — Test matrix, scenarios S01–S15 & exit gates
- [LIMITATIONS.md](LIMITATIONS.md) — Honest prototype vs. production boundaries
- [NOTICE.md](NOTICE.md) — OpenStreetMap (ODbL 1.0) & Lucide attributions
- [reports/simulation-sweep.md](reports/simulation-sweep.md) — Latest recorded model-conditional parameter sweep
- [reports/phase-3-phone-demo.md](reports/phase-3-phone-demo.md) — Android notification results and hackathon walkthrough
