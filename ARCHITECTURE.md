# AmbuPath — System Architecture

> **Status:** Draft v1.0 · **Related:** [PRD](PRD.md) · [TRD](TRD.md) · [DATABASE](DATABASE.md) · [API](API.md) · [SECURITY](SECURITY.md) · [DESIGN](DESIGN.md)

Diagrams use [Mermaid](https://mermaid.js.org/) (renders on GitHub and most Markdown viewers). Algorithms and numeric parameters are defined in [TRD](TRD.md) and only referenced here.

---

## 1. Architectural Principles

| # | Principle | Consequence |
|---|---|---|
| 1 | **Fail-safe, advisory only** | No AmbuPath failure may impair an ambulance. Absence of an alert = today's status quo. |
| 2 | **Modular monolith first** | One server process with enforced module boundaries; infra and simulator in separate containers. Split only on measured need. |
| 3 | **Privacy by architecture** | Hot-Cell Presence Protocol (HCPP); presence in Redis only with TTL; no civilian coordinates in durable storage. |
| 4 | **Trust nothing implicitly** | Signed alerts, authenticated devices, replay protection, hash-chained audit. |
| 5 | **Provenance everywhere** | `LIVE` / `SIMULATED` / `STUBBED` flows through every payload and UI. |
| 6 | **Deterministic core** | The Corridor Engine is a pure function of (state, config, time) → decisions, enabling replay and property tests. |
| 7 | **One shared algorithm library** | `packages/core` is used by server, simulator, and clients (identical geometry/crypto helpers). |
| 8 | **Graceful degradation ladder** | Defined levels from normal to siren-only ([§9](#9-degradation-ladder)). |

---

## 2. System Context

```mermaid
flowchart LR
    subgraph Users
      AMB[Ambulance crew<br/>Terminal PWA]
      CIV[Civilian drivers<br/>Civilian PWA]
      HOS[Hospital staff<br/>Hospital portal]
      DSP[Dispatcher / Authority<br/>Dashboard]
    end
    AP((AmbuPath Platform))
    subgraph External["External systems (prototype status)"]
      OSM[(OSM data + OSRM<br/>LIVE)]
      TILES[Map tiles<br/>LIVE]
      WPUSH[Web Push services<br/>LIVE]
      FCM[FCM / APNs<br/>STUBBED]
      SMSG[SMS gateway<br/>SIMULATED / STUBBED]
      TRAF[Traffic provider<br/>STUBBED]
      CAD[CAD / 112 dispatch<br/>STUBBED]
      HIS[Hospital information systems<br/>STUBBED]
      IDP[Government IdP / vehicle registry<br/>STUBBED]
    end
    AMB <--> AP
    CIV <--> AP
    HOS <--> AP
    DSP <--> AP
    AP <--> OSM
    AP --> TILES
    AP --> WPUSH
    AP -.-> FCM
    AP <-.-> SMSG
    AP -.-> TRAF
    AP -.-> CAD
    AP -.-> HIS
    AP -.-> IDP
```

---

## 3. Container / Module View

```mermaid
flowchart TB
  subgraph Clients
    A1[Ambulance Terminal PWA]
    C1[Civilian PWA]
    H1[Hospital Portal]
    D1[Authority Dashboard + Sim Control]
  end

  subgraph Server["apps/server — modular monolith (Fastify)"]
    GW[HTTP + WS Gateway<br/>TLS, auth, rate limit, validation]
    AUTH[Auth & Identity<br/>crew login, MFA, device challenge, tokens]
    INC[Incident Service<br/>state machine, legs]
    RTE[Route Service<br/>OSRM adapter + Route Predictor]
    ENG[Corridor Engine<br/>per-incident actors, 1 Hz tick]
    ORCH[Alert Orchestrator<br/>dedupe, cooldown, signing]
    NOTI[Notification Service<br/>WS, Web Push, FCM/APNs stub]
    HOSP[Hospital Service<br/>Matcher + pre-alerts]
    SMS[SMS Adapter<br/>frame codec + verify]
    AUD[Audit Service<br/>hash chain]
    CFG[Config Service<br/>versioned parameters]
    PRES[Presence Service<br/>HCPP + spatial index]
    PROV[Provenance Tagger]
  end

  subgraph Data
    PG[(PostgreSQL + PostGIS)]
    RD[(Redis)]
  end
  OSRM[OSRM container]
  SIM[apps/sim — Simulation Engine]
  KEYS[(Key store<br/>prototype: file/env · prod: KMS/HSM)]

  A1 & C1 & H1 & D1 <--> GW
  GW --> AUTH
  GW --> INC & HOSP & PRES & CFG
  INC --> RTE
  RTE <--> OSRM
  INC --> ENG
  ENG --> PRES
  ENG --> RTE
  ENG --> ORCH
  ORCH --> NOTI
  ORCH --> AUD
  HOSP --> NOTI
  SMS --> INC
  AUTH --> KEYS
  ORCH --> KEYS
  PRES <--> RD
  ENG <--> RD
  AUTH & INC & HOSP & AUD & CFG --> PG
  SIM <--> GW
  SIM <--> OSRM
  PROV -.tags.-> GW
```

### 3.1 Module responsibilities

| Module | Responsibility | Owns data | Key interfaces |
|---|---|---|---|
| **Gateway** | TLS termination (prod), request validation (Zod), authN/Z, rate limiting, WS multiplexing | — | REST `/api/v1`, WS `/ws/v1` |
| **Auth & Identity** | Crew login (Argon2id + TOTP), device challenge–response, short-lived tokens, revocation | users, devices, sessions | `issueToken`, `verifyDeviceSignature` |
| **Incident Service** | Incident lifecycle & legs, assignment, activation verification | incidents, legs | state machine ([§6](#6-incident-state-machine)) |
| **Route Service** | OSRM adapter, candidate routes, Route Predictor, ETA integration `τ(s)` | route cache | `planRoutes`, `matchTrace`, `etaProfile` |
| **Corridor Engine** | Per-incident actor: ambulance state → A1/A2/A3/CLEAR decisions; hot-cell directives | engine state (Redis) | `onAmbulanceFix`, `tick` |
| **Presence Service** | HCPP, presence ingestion, geohash-7 index | presence (Redis only) | `ingest`, `queryCells` |
| **Alert Orchestrator** | Idempotency, cooldown, rate limits, builds & **signs** alert tokens, records de-identified alert event | alert_events | `dispatchAlert` |
| **Notification Service** | Delivery: WS (primary for A2), Web Push (A1), FCM/APNs stub | push subscriptions (encrypted) | channel adapters |
| **Hospital Service** | Profiles, resources, Matcher, pre-alerts, accept/divert | hospitals, resources, notifications | `recommend`, `preAlert` |
| **SMS Adapter** | Encode/decode signed frames, anti-replay, gateway adapters | sms_messages | `ingestInbound`, `sendOutbound` |
| **Audit Service** | Append-only, hash-chained log | audit_log | `append`, `verifyChain` |
| **Config Service** | Versioned corridor/matcher parameters | system_config | `get`, `set` (ADMIN) |
| **Provenance Tagger** | Ensures every outbound payload has a `provenance` | — | middleware |
| **Simulation Engine** | Scenario runner, virtual civilians/ambulances, fault injection, metrics | sim_* tables | REST + WS (acts as a *client*) |

Module boundary rule: modules interact through typed interfaces in `packages/protocol`; direct cross-module DB access is prohibited (enforced by lint rules).

---

## 4. Communication Patterns

| Path | Protocol | Cadence | Notes |
|---|---|---|---|
| Ambulance → server position | WebSocket `amb.position` | 1 Hz | Authenticated, device-bound token |
| Ambulance → server (degraded) | **SMS frame** (ES256-signed) | 30 s (15–60) | Via SMS gateway webhook |
| Civilian → server presence | WebSocket `presence.update` | 5 / 2 / 1 s by tier | **Only inside hot cells** |
| Server → civilian hot-cell directive | WS / topic `hot/{gh5}` | on change | Signed |
| Server → civilian **A1** | Web Push (+ WS if connected) | once | Signed token, 60 s validity |
| Server → civilian **A2 / A3 / CLEAR** | **WS** (primary), push as fallback | event | Latency-sensitive |
| Server → dashboards | WS fan-out | 1 Hz, diffs | Aggregate only for civilians |
| Server → hospital | WS portal; SMS fallback to duty phone | event | Ack required |
| Simulator ↔ server | REST + WS | per scenario | Simulated devices use the **same** protocol as real ones |

**Why WebSocket + Redis pub/sub:** low-latency bidirectional messaging, simple fan-out, horizontal scaling by sharding; MQTT remains an option for production mobile fleets.

---

## 5. Data Flows

### 5.1 End-to-end incident (happy path)

```mermaid
sequenceDiagram
  autonumber
  participant D as Dispatcher
  participant S as Server (Incident/Auth)
  participant A as Ambulance Terminal
  participant E as Corridor Engine
  participant P as Presence (Redis)
  participant C as Civilian PWA
  participant H as Hospital Portal

  D->>S: POST /incidents (location, category)
  D->>S: assign ambulance
  S-->>A: incident.update (ASSIGNED)
  A->>S: signed activation (ES256 over nonce+incident+ts)
  S->>S: verify device key, session, incident, replay
  S->>E: start actor (leg TO_SCENE)
  loop every 1 s
    A->>S: amb.position
    S->>E: onAmbulanceFix
    E->>E: route slice, v_a, L, s*, hot cells
    E-->>C: hotcells.update (signed, tiered)
    C->>P: presence.update (only inside hot cells)
    E->>P: query corridor / A1 window cells
    E->>S: decisions (A1/A2/A3/CLEAR)
    S-->>C: alert (signed token) via Push / WS
  end
  A->>S: PUT triage
  S->>S: Hospital Matcher (hard filters + score)
  S-->>A: ranked recommendations (+reasons)
  A->>S: confirm destination
  S-->>H: pre-alert (triage, ETA)
  H->>S: ack (ACCEPT / DECLINE)
  S-->>A: acceptance / re-recommend
  Note over E: New leg TO_HOSPITAL → same corridor cycle
  A->>S: arrived → close incident
  S->>S: audit chain append, purge ephemeral state
```

### 5.2 Presence & alert decision loop (HCPP)

```mermaid
flowchart LR
  F[Ambulance fix] --> V[Smooth v_a, map-match]
  V --> R[Route slice ahead<br/>τ(s) integration]
  R --> L[Compute L, s*, W_A1]
  L --> HC[Hot cells gh6 + tiers]
  HC -->|signed directive| CL[Civilians subscribed to gh5 topic]
  CL -->|inside hot cell only| PU[presence.update]
  PU --> IDX[(Redis presence + cell7 index)]
  L --> Q[Query cells covering W_A1 and L<br/>+ 8 neighbours]
  IDX --> Q
  Q --> PRJ[Project on route:<br/>gap g, direction, TTR]
  PRJ --> DEC{Stage?}
  DEC -->|A1| A1
  DEC -->|A2| A2
  DEC -->|A3| A3
  DEC -->|passed/diverged| CLR[CLEAR]
  A1 & A2 & A3 & CLR --> ORCH[Orchestrator:<br/>idempotency, cooldown,<br/>sign, audit event]
  ORCH --> NOTI[WS / Web Push]
```

### 5.3 Hospital recommendation & pre-alert

```mermaid
sequenceDiagram
  participant A as Ambulance
  participant HM as Hospital Matcher
  participant RT as Route Service
  participant HS as Hospital Service
  participant H as Hospital Portal
  A->>HM: triage (category, complaint, flags)
  HM->>HS: candidates + capabilities + resources (with ages)
  HM->>RT: ETA from ambulance position (per candidate)
  HM->>HM: hard filters → weighted score → reasons
  HM-->>A: ranked list + excluded + warnings
  A->>HS: confirm destination
  HS->>H: pre-alert (minimal payload + live ETA)
  H-->>HS: ACCEPT / DECLINE(reason)
  alt declined
    HS->>HM: re-rank without hospital
    HM-->>A: updated recommendation
  end
```

### 5.4 Authenticated SMS fallback

```mermaid
sequenceDiagram
  participant A as Ambulance Terminal (managed Android)
  participant N as Mobile network
  participant G as SMS Gateway (SIMULATED in prototype)
  participant S as SMS Adapter
  participant E as Corridor Engine
  A->>A: WS heartbeat lost > 10 s → DEGRADED
  loop every 30 s (+ on status change)
    A->>A: build 32-byte body, ES256 sign (device key)
    A->>N: SMS "AP1.<base64url(96 bytes)>"
    N->>G: deliver (latency/loss not guaranteed)
    G->>S: webhook (HMAC-authenticated)
    S->>S: parse → lookup device → verify sig → anti-replay → skew check
    S->>E: position (source=SMS, age tracked)
  end
  E->>E: dead reckoning, A2 suspended, A1 window widened
  E-->>Dashboard: state = DEGRADED (SMS)
```

---

## 6. Incident State Machine

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> ASSIGNED: dispatcher assigns ambulance
  ASSIGNED --> EN_ROUTE_SCENE: crew accepts + signed activation
  EN_ROUTE_SCENE --> ON_SCENE: arrive
  ON_SCENE --> TRANSPORTING: patient loaded + destination confirmed + signed activation (leg 2)
  TRANSPORTING --> AT_HOSPITAL: arrive
  AT_HOSPITAL --> CLOSED: handover complete
  CREATED --> CANCELLED
  ASSIGNED --> CANCELLED
  EN_ROUTE_SCENE --> CANCELLED
  note right of EN_ROUTE_SCENE: Corridor alerts active (leg TO_SCENE)
  note right of TRANSPORTING: Corridor alerts active (leg TO_HOSPITAL)
```

Corridor alerts run **only** in `EN_ROUTE_SCENE` and `TRANSPORTING` with `emergency_mode = true` established by a verified signed activation. Leaving those states stops the actor and emits CLEAR to all alerted users.

---

## 7. Corridor Engine Concurrency Model

- **One actor per active incident leg**, owned by a single worker (prototype: in-process; scale-out: consistent hashing by `incident_leg_id`).
- Actor loop (1 Hz): `ingest fix → update state → compute (v_a, L, s*) → generate hot-cell directive diff → query spatial index → decide → emit`.
- Engine is **pure** given `(state, config, now, presence snapshot)`; side effects (publish, persist) happen in the Orchestrator. This allows deterministic replay from a recorded event log.
- **Backpressure:** if a tick overruns, the actor skips to the latest state (never queues stale fixes); overruns are metered.
- **Presence sharding:** Redis keys prefixed by geohash-4 region for future cluster sharding.

---

## 8. Deployment Views

### 8.1 Prototype (single host)

```mermaid
flowchart LR
  subgraph Host["docker compose"]
    WEB[web (static: dashboard, portals, PWAs)]
    SRV[server]
    SIMC[sim]
    PGC[(postgres+postgis)]
    RDC[(redis)]
    OSRMC[osrm]
    TILEC[tiles (pmtiles)]
  end
  Browser --> WEB
  Browser <--> SRV
  SRV --> PGC & RDC & OSRMC
  SIMC <--> SRV
  SIMC --> OSRMC
```

### 8.2 Production-oriented (future, not built in prototype)

```mermaid
flowchart TB
  CDN[CDN + WAF] --> LB[Load balancer]
  LB --> API[API/WS pods (stateless)]
  API --> ENGW[Engine workers (actor ownership by hash)]
  API --> RDS[(Redis cluster, geohash-prefix sharding)]
  ENGW --> RDS
  API --> PGP[(Managed PostgreSQL+PostGIS, regional)]
  ENGW --> OSRMP[OSRM/Valhalla pool]
  API --> KMS[KMS / HSM]
  API --> OBS[Logs · Metrics · Traces · SIEM]
  API --> EXT[FCM/APNs · SMS aggregator · CAD · HIS · IdP]
```
Production notes: regional data residency, multi-AZ, WAF/DDoS protection, secrets in KMS, signing keys in HSM, SIEM integration. These are **design intentions**, not prototype deliverables.

---

## 9. Degradation Ladder

| Level | Condition | Behaviour | UI indicator |
|---|---|---|---|
| **L0 Normal** | All links up | Full A1/A2/A3/CLEAR | Green |
| **L1 Civilian-side degraded** | Some civilians offline | A1 via push; A2 only for connected devices; cached approach hint (FR-C7, *Could*) | Amber (aggregate delivery rate) |
| **L2 Ambulance data link lost** | WS heartbeat lost > 10 s | SMS frames every 30 s; dead reckoning; **A2 suspended**, A1 window widened | **DEGRADED (SMS)** |
| **L3 Server partial outage** | Engine/Redis unavailable | Clients keep last signed directive until `exp`; no new alerts; hospitals fall back to SMS | Red |
| **L4 Total outage** | Platform unreachable | **Siren-only — status quo.** Ambulance operations unaffected. | Offline banner |

Every level transition is audit-logged and visible on the dashboard.

---

## 10. Cross-Cutting Concerns

| Concern | Approach |
|---|---|
| **Time** | Server-authoritative UTC; device clock skew measured; signed messages carry `ts`; skew limits in [SECURITY](SECURITY.md) |
| **Idempotency** | Message `id` (UUID), alert idempotency key `(pseudonym_hash, leg, stage)` |
| **Observability** | Per-stage timers (ingest, tick, decision, deliver), alert-pipeline trace ids, Prometheus metrics, `pino` logs without coordinates |
| **Config** | Versioned parameters; `config_version` stamped on alerts and sim runs |
| **Provenance** | Middleware guarantees field presence; dashboards split stats by provenance |
| **Error handling** | Typed errors, no silent failure; every dropped alert reason recorded (e.g., `SUPPRESSED_COOLDOWN`) |
| **Internationalisation** | Message templates keyed by `(stage, direction, locale)`; voice via locale TTS |
| **Accessibility** | See [DESIGN §8](DESIGN.md) |

---

## 11. Repository Layout (planned)

```
ambupath/
├─ docs/                    # this documentation set
├─ apps/
│  ├─ server/               # Fastify modular monolith
│  ├─ web/                  # Authority dashboard, hospital portal, sim control (React)
│  ├─ pwa/                  # Ambulance terminal + civilian app (React PWA)
│  └─ sim/                  # Simulation engine
├─ packages/
│  ├─ core/                 # geohash, geometry, corridor logic, crypto helpers
│  └─ protocol/             # Zod schemas for REST/WS/SMS frames, shared types
├─ infra/                   # docker-compose, OSRM prep scripts, seeds
└─ tests/                   # e2e, load, security, scenario packs
```

---

## 12. Architecture Decision Records (summary)

| ADR | Decision | Alternatives | Reason |
|---|---|---|---|
| 1 | Modular monolith | Microservices | Prototype speed, easier determinism/replay |
| 2 | Server-side matching with **HCPP** | Pure client-side matching; always-on presence | Balances privacy, control, observability; edge matching kept as a production hardening option |
| 3 | ES256 everywhere | Ed25519 | Hardware-backed key stores (Secure Enclave, Android Keystore/StrongBox) support P-256; WebCrypto universal |
| 4 | Geohash (7 index / 6 hot) | H3, S2 | Matches original concept; prefix topics; abstracted behind `SpatialIndex` |
| 5 | OSRM | Valhalla, GraphHopper | Simple, fast, `match` service, per-edge annotations |
| 6 | PWA clients for prototype | Native apps | Speed of delivery; **known limitation**: background constraints |
| 7 | Redis for presence | Postgres | TTL semantics, speed, guarantees nothing durable |
| 8 | Layered alerts (A1/A2/A3) | Single corridor alert | Reconciles 5-minute lead with 200–300 m corridor ([TRD §4](TRD.md)) |
