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

## Verification & Testing

```bash
pnpm typecheck          # TypeScript strict check
pnpm lint               # ESLint across apps, packages, tests
pnpm test               # Vitest unit, property, crypto & SMS vector tests
pnpm build              # Production Vite frontend build
pnpm sim                # Deterministic simulation benchmark & parameter sweep
```

Live-stack verification (requires running Compose stack + `TEST_EMAIL_DOMAIN`, `TEST_STAFF_PASSWORD`, `TEST_STAFF_TOTP_SECRET`):
```bash
pnpm integration        # RBAC, refresh reuse, HMAC webhook, origin check, HCPP TTL, consent WS persistence, SMS, erasure
pnpm journey            # Full end-to-end incident lifecycle + audit verification
pnpm load               # Concurrent WS + HTTP latency probe
pnpm e2e                # Playwright E2E + visual + WCAG 2.2 AA accessibility checks
```

---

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
