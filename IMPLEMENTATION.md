# AmbuPath — Implementation Roadmap

> **Status:** Draft v1.0 · **Related:** [PRD](PRD.md) · [TRD](TRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [TESTING](TESTING.md) · [SECURITY](SECURITY.md) · [LIMITATIONS](LIMITATIONS.md)

> **Gate:** software development **does not start until this documentation set is reviewed and accepted.** Effort is expressed as relative sizes (S/M/L/XL), not calendar estimates — calendar time depends on team size and is deliberately not guessed here.

---

## 1. Delivery Strategy

| Principle | Practice |
|---|---|
| **Walking skeleton first** | A thin end-to-end slice (sim ambulance → engine → simulated civilian → alert on dashboard) before depth. |
| **Simulator-first** | The simulator is built *before* real clients so every feature is testable and demonstrable from day one. |
| **Core library shared** | `packages/core` (geometry, geohash, corridor logic, crypto helpers) is unit/property-tested before anything depends on it. |
| **Security from the start** | Auth/signing design is implemented in Phase 3 but interfaces exist from Phase 1 (no retrofitting). |
| **Provenance from the start** | The `provenance` field exists in every schema from Phase 0. |
| **Definition of Done** | Code + tests + docs updated + provenance + security checklist + demo script updated. |

---

## 2. Phase Overview

| Phase | Name | Size | Depends on | Outcome |
|---|---|---|---|---|
| **0** | Foundations | M | — | Repo, CI, compose stack, schemas, protocol package |
| **1** | Geo core & Simulator MVP | XL | 0 | Headless corridor engine on real road geometry, with deterministic simulator |
| **2** | Real-time & Dashboard | L | 1 | Live WS, 3D map, corridor/A1 visualisation, provenance badges |
| **3** | Security & Trust | L | 1, 2 | Device auth, MFA, signed activation, signed alerts, audit chain |
| **4** | Clients (PWA) | XL | 2, 3 | Ambulance terminal + civilian app (HCPP, push, voice) |
| **5** | Hospital subsystem | L | 3, 4 | Matcher, hospital portal, pre-alerts, accept/divert |
| **6** | Degraded connectivity | M | 3, 4 | SMS frame codec + simulated gateway, dead reckoning, degraded UI |
| **7** | Route prediction & adaptive tuning | M | 1, 2 | Candidate-route posterior, ETA integration, optional ML (gated), parameter sweeps |
| **8** | Hardening & demo readiness | L | 1–7 | Load, security, accessibility, performance, scenario packs, demo scripts |
| **9** | Pilot readiness *(post-prototype)* | XL | 8 | Native apps, real integrations, compliance — **out of prototype scope** |

```mermaid
gantt
  title Relative sequencing (not calendar dates)
  dateFormat  X
  axisFormat  %s
  section Foundation
  P0 Foundations         :p0, 0, 2
  section Core
  P1 Geo core + Sim      :p1, after p0, 5
  P7 Route prediction    :p7, after p1, 3
  section Platform
  P2 Realtime+Dashboard  :p2, after p1, 3
  P3 Security            :p3, after p2, 3
  section Clients
  P4 PWAs                :p4, after p3, 5
  P5 Hospital            :p5, after p4, 3
  P6 Degraded mode       :p6, after p4, 2
  section Close
  P8 Hardening           :p8, after p5, 3
```

---

## 3. Phase Details

### Phase 0 — Foundations (M)
**Deliver**
- pnpm monorepo (`apps/*`, `packages/*`, `infra/`), TypeScript strict, ESLint/Prettier, commit hooks.
- CI: lint, typecheck, unit tests, dependency audit, secret scan.
- `docker compose`: Postgres+PostGIS, Redis, OSRM (with scripted OSM extract prep for a **configurable demo region**), static web.
- `packages/protocol`: Zod schemas for REST/WS envelopes, provenance enum, enums from [DATABASE](DATABASE.md).
- Migrations + seeds (`SIMULATED`), `system_config` v1 with [TRD §4.2](TRD.md) defaults.
- Logging, config loader, health endpoints, `/provenance`.

**Exit criteria:** `docker compose up` yields healthy stack; CI green; schema migrations apply cleanly; OSRM answers a route query for the demo region.

### Phase 1 — Geo Core & Simulator MVP (XL)
**Deliver**
- `packages/core`: geohash (encode/decode/neighbours/cover), projection & point-to-segment, bearing/direction classification, EMA speed, **corridor parameter functions** (`L`, `s*`, regimes), TTR (relative-speed-aware), unit + property tests.
- Route Service: OSRM adapter (`route`, `match`, annotations), per-edge ETA integration `τ(s)`.
- Corridor Engine v1 (pure function): A1 window, A2 corridor, A3, CLEAR, catch-up, idempotency, hysteresis; hot-cell generation with tiers.
- Presence index (Redis) with TTL and geohash-7 cells.
- **Simulation Engine v1:** scenario schema, seeded PRNG, ambulance agent, civilian agents (route following), traffic regimes, GPS noise, yield-behaviour model (**assumptions explicit**), event log + replay.
- Headless CLI runner producing metrics (precision/recall vs ground truth; A1 lead error; A2 warning-time distribution).

**Exit criteria**
- TRD §4.3 table reproduced by unit tests (every row).
- Scenarios S01–S04 ([TESTING §4](TESTING.md)) run deterministically; same seed ⇒ identical event log.
- Property tests pass for geohash round-trip, neighbour consistency, projection monotonicity.

### Phase 2 — Real-time & Dashboard (L)
**Deliver**
- Fastify gateway, WS hub (`ws/v1`), Redis pub/sub fan-out, envelope validation.
- Authority dashboard: 3D map, ambulance tracks, **corridor ribbon + A1 gate + hot cells**, inspector, aggregate stats (`stats.tick`), timeline/replay, provenance badges + Data Sources chip.
- Sim Control UI (run/pause/speed, scenario picker).
- Design system v1 ([DESIGN](DESIGN.md)): glass components, tokens, quality tiers, reduced-motion/transparency variants.

**Exit criteria:** a live simulated run displays moving ambulance, sliding A1 gate, adaptive corridor length changing with speed, alert counters, and correct provenance split; no individual civilian is rendered for real devices.

### Phase 3 — Security & Trust (L)
**Deliver**
- Staff auth (Argon2id, TOTP), RBAC middleware, session handling.
- Device enrolment/approval/revocation; challenge–response; device-bound tokens; refresh rotation.
- **Signed activation** flow and incident state machine enforcement.
- Alert/hot-cell **signing** (ES256, `kid`, JWKS `/alert-keys`), client verification library in `packages/core`.
- Hash-chained audit log + verifier; config versioning.
- Replay caches (nonce, `jti`), rate limiting, anomaly flags v1.

**Exit criteria:** security test pack ([TESTING §7](TESTING.md)) passes: forged/tampered/replayed/unsigned/revoked cases rejected; audit chain verifies and detects tampering.

### Phase 4 — Clients / PWA (XL)
**Deliver**
- **Ambulance Terminal PWA:** login+MFA, device key generation (non-extractable), duty session, incident accept, hold-to-activate, map + corridor, triage UI (hospital part in Phase 5), connectivity indicator.
- **Civilian PWA:** anonymous registration, consent, Drive Mode, **HCPP** (gh5 subscription, hot-cell gating, tiered cadence), Web Push (A1), WS (A2/A3/CLEAR), **voice** via Web Speech, alert verification, privacy centre (view/pause/erase).
- Simulated devices use the **same protocol** as real ones (shared client library).

**Exit criteria:** with two real browsers/phones + simulated fleet, A1→A2→A3→CLEAR plays end-to-end with correct voice and verification; location is sent only inside hot cells (network inspection test); erase removes all data.
**Known limits to demonstrate honestly:** foreground-only voice, background geolocation constraints ([LIMITATIONS](LIMITATIONS.md)).

### Phase 5 — Hospital Subsystem (L)
**Deliver**
- Hospital profiles/capabilities/resources (portal edit + simulated random-walk), data-freshness indicators.
- Hospital Matcher ([TRD §7](TRD.md)): hard filters, weighted scoring, reasons/warnings/exclusions, config-versioned.
- Triage entry on terminal; recommendations sheet; destination confirm; **pre-alert** with live ETA; hospital accept/decline/divert → re-rank loop.

**Exit criteria:** rule-oracle tests pass (every complaint category); decline triggers re-recommendation; pre-alert contains only minimal fields; staleness warning displayed.

### Phase 6 — Degraded Connectivity (M)
**Deliver**
- SMS frame codec (`AP1`), signature verify, anti-replay window, skew handling; **test vectors** published.
- `SimulatedSmsGateway` (latency/loss/reorder), webhook path, optional Android-bridge gateway for real-device tests (**LIVE** only when used).
- Engine dead reckoning; A2 suspension; A1 widening; degraded UI on terminal and dashboard; hospital SMS pre-alert + ACK code.

**Exit criteria:** injected link-down switches to SMS within the 10 s detection window; frames verified; replayed/forged frames rejected; dashboard shows DEGRADED and widened A1 gate; recovery returns to L0.

### Phase 7 — Route Prediction & Adaptive Tuning (M)
**Deliver**
- Candidate routes + posterior weighting + withdraw logic; fork scenarios.
- Traffic-ratio model v1 (rule-based); ETA error reporting vs simulator truth.
- **Optional** ML ETA corrector trained on simulated data, ONNX inference, behind a feature flag; A/B vs v1 in simulator with pre-registered acceptance margin.
- Parameter sweeps for `T_base`, `m_c`, `L_max_ext` (results recorded with assumptions).

**Exit criteria:** fork scenarios (S05) meet precision/recall targets set in TESTING; ML stays **disabled** unless it beats baseline under the pre-registered rule; sweep report committed.

### Phase 8 — Hardening & Demo Readiness (L)
**Deliver**
- Load tests (target in [TRD §10](TRD.md)), soak, chaos (Redis restart, OSRM down, WS storms).
- Security review, dependency/SBOM, secrets audit, privacy audit (no civilian coordinates durable), threat-model update.
- Accessibility audit (WCAG 2.2 AA for non-driving UIs; driver overlay checks), reduced-motion/transparency verification, cross-browser glass fallbacks.
- Scenario pack S01–S15, demo scripts, seed data, operator runbook, backup/restore drill.
- Documentation refresh; known-limitations page in-app.

**Exit criteria:** all prototype acceptance criteria in [PRD §10.1](PRD.md) pass; TESTING exit gates green; demo runs from a clean machine via documented steps.

### Phase 9 — Pilot Readiness *(post-prototype; not committed)*
Native iOS/Android apps (background location, native TTS/audio focus, Time-Sensitive/Critical Alerts entitlements), managed ambulance terminal build with programmatic SMS, real SMS aggregator (DLT), FCM/APNs, HSM/KMS, government IdP/SSO, CAD & HIS integrations, DPDP/medical-device regulatory review, pen test, clinical governance for triage/hospital rules, pilot protocol with measurable KPIs ([PRD §10.2](PRD.md)).

---

## 4. Milestones

| ID | Milestone | Phase | Demonstrates |
|---|---|---|---|
| M0 | Stack boots, schemas migrate | 0 | Foundation |
| M1 | **Headless corridor run** — deterministic, metrics printed | 1 | Core algorithm correctness |
| M2 | **Live 3D dashboard** of simulated run | 2 | Real-time pipeline + visual language |
| M3 | **Authenticated activation + signed alerts** | 3 | Fake-alert prevention |
| M4 | **End-to-end real-device alert** (voice + push) | 4 | Civilian experience; HCPP |
| M5 | **Hospital loop** (recommend → pre-alert → ack) | 5 | Coordination |
| M6 | **Degraded mode demo** (SMS fallback) | 6 | Resilience |
| M7 | **Adaptive logic validated** across speed regimes | 7 | TRD §4 compatibility analysis |
| M8 | **Demo-ready release candidate** | 8 | Complete prototype |

---

## 5. Team Roles (suggested)

| Role | Focus |
|---|---|
| Tech lead / architect | Architecture integrity, ADRs, reviews |
| Backend engineer(s) | Gateway, engine, Redis/PG, auth |
| Geo/algorithms engineer | Corridor logic, routing, simulator |
| Frontend/3D engineer | Dashboard, design system, map/3D |
| Mobile/PWA engineer | Clients, push, voice, HCPP |
| Security engineer | Crypto, threat model, tests |
| QA / SDET | Scenario packs, automation, load |
| Domain advisors | EMS operations, emergency medicine (clinical rules), legal/privacy |

---

## 6. Quality Gates per Phase

| Gate | Check |
|---|---|
| G1 Code | Lint, typecheck, unit tests, coverage on `packages/core` |
| G2 Determinism | Seeded sim reproduces identical logs |
| G3 Security | Security checklist for touched modules; no secrets; dependency audit |
| G4 Privacy | Privacy test suite (no durable civilian coordinates) |
| G5 Provenance | New data/UI carries provenance; mixed views split |
| G6 Docs | This doc set updated if behaviour/params changed |
| G7 Demo | Scenario demo script still passes |

---

## 7. Risks to Delivery (see [LIMITATIONS](LIMITATIONS.md) for product/real-world risks)

| Risk | Mitigation |
|---|---|
| OSM extract/OSRM build time and size | Small demo region; prebuilt data volume; scripted prep |
| Scope creep (3D polish vs core) | Quality tiers; core-first; design polish after M3 |
| PWA limitations mislead stakeholders | In-app limitation notice; demo script highlights foreground constraints |
| Simulator results over-interpreted | "Model-conditional" watermark; assumptions always shown |
| Crypto/privacy mistakes | No custom primitives; reviews; test vectors; privacy suite |
| Dependency on external tile/provider terms | Self-hosted tiles; adapters isolate providers |

---

## 8. Repository Bootstrapping Checklist (Phase 0 day-one)

- [x] `pnpm-workspace.yaml`, `tsconfig.json`, shared ESLint config
- [x] `compose.yaml` (+ `infra/osrm/prepare.py`)
- [x] `packages/protocol` schemas + enums from DATABASE.md
- [x] `infra/migrations/0001_init.sql`, `0002_demo.sql`, `0003_production.sql`
- [x] `infra/seeds/create-staff.ts` + `infra/data/import-hospitals.ts` (real dataset importers)
- [x] CI workflow (lint · typecheck · test · build · audit · integration · e2e)
- [x] `/health`, `/ready`, `/provenance`, `/metrics`, `/anomalies` endpoints
- [x] Docs linked from root [README.md](README.md) & [DATA_SOURCES.md](DATA_SOURCES.md)
