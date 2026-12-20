# AmbuPath — Technical Requirements Document (TRD)

> **Status:** Draft v1.0 · **Audience:** engineers, architects, security reviewers
> **Related:** [PRD](PRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE](DATABASE.md) · [API](API.md) · [SECURITY](SECURITY.md) · [TESTING](TESTING.md) · [LIMITATIONS](LIMITATIONS.md)

This document is the **single source of truth for algorithms and numeric parameters**. Other documents reference it rather than restating values.

---

## 1. Feasibility Summary

| Area | Verdict | Key reasoning |
|---|---|---|
| Geospatial corridor computation | **Feasible** | Well-understood: map-matching, route geometry, geohash indexing. |
| Real-time processing (1 Hz) | **Feasible** | Per-incident work is bounded by the hot-cell footprint. |
| AI route prediction | **Feasible, with scoped claims** | Baseline (candidate routes + Bayesian weighting) is deterministic and testable; ML ETA correction is optional and only trained on simulated data in the prototype. |
| Cryptographic authentication | **Feasible** | ES256 is supported by WebCrypto, Android Keystore, iOS Secure Enclave. |
| SMS fallback | **Feasible with constraints** | 160-char single segment fits a 96-byte signed frame; background SMS sending is realistic on **managed Android** only. |
| Background alerts to civilians | **Constrained by OS** | iOS/Android restrict background location, audio and push priority. PWA prototype is foreground-oriented; production needs native apps. |
| Hospital recommendation | **Feasible as decision support** | Rules + scoring are simple; *data freshness* and *clinical validity* are the real risks. |
| Real-world benefit | **Unproven** | Requires adoption critical mass and a pilot; cannot be shown by simulation alone. |

Full risk analysis: [LIMITATIONS](LIMITATIONS.md).

---

## 2. Technology Stack

| Layer | Choice | Rationale / notes |
|---|---|---|
| Language | **TypeScript** everywhere | Shared types, shared algorithm library between server, simulator and clients |
| Monorepo | **pnpm workspaces** | `apps/server`, `apps/web`, `apps/pwa`, `apps/sim`, `packages/core`, `packages/protocol` |
| Runtime | Node.js (current LTS) | |
| HTTP/WS server | **Fastify** + `@fastify/websocket` | Fast, schema-first; Zod validation |
| Validation / schemas | **Zod** (single schema source for REST, WS, SMS-decoded frames) | |
| Durable DB | **PostgreSQL + PostGIS** | Geography types, spatial queries, relational integrity |
| ORM / migrations | **Drizzle ORM** + SQL migrations (raw SQL for PostGIS) | |
| Ephemeral store / bus | **Redis** (hashes, sorted sets, pub/sub, streams) | Presence (TTL), nonce cache, rate limits, fan-out |
| Routing | **OSRM** (self-hosted, Docker) with `route`, `match`, `nearest`, `annotations` | Per-edge duration/distance for ETA integration; no live traffic natively → traffic is applied by our ETA model |
| Map data | OpenStreetMap extract for a **configurable demo region** (`REGION_PBF`) | LIVE road geometry |
| Map tiles | MapLibre GL JS with self-hosted vector tiles (PMTiles) or a provider with suitable terms | OSM public tile servers must not be used for heavy load |
| Frontend | React + Vite + TypeScript | |
| Maps / 3D | **MapLibre GL JS**, `deck.gl` (corridor ribbons, 3D layers), **three.js / react-three-fiber** (hero 3D) | See [DESIGN](DESIGN.md) |
| Motion | Framer Motion (+ CSS/WAAPI) | |
| State | Zustand + TanStack Query | |
| Auth libs | `jose` (JWT/JWS), `argon2` (Argon2id), `otplib` (TOTP) | |
| Crypto | WebCrypto (browser), Node `crypto` (server) — **ECDSA P-256 / ES256** | |
| Push | **Web Push (VAPID)** — LIVE in PWA; FCM/APNs adapters — STUBBED | |
| Voice | Web Speech API `speechSynthesis` (prototype) | Native TTS in production |
| SMS | Adapter interface: `SimulatedSmsGateway` (default), optional `AndroidBridgeGateway`, production aggregator = STUBBED | |
| Simulation | Custom discrete-time agent simulator in TS (seeded PRNG) using OSRM routes + IDM-style car-following (simplified) | |
| ML (optional) | Gradient-boosted trees (e.g., LightGBM via Python offline training → exported to ONNX → `onnxruntime-node`) | Off by default; see §5.5 |
| Testing | Vitest, fast-check (property tests), Playwright (E2E), k6 (load) | |
| Observability | `pino` logs, Prometheus metrics endpoint, OpenTelemetry traces (optional) | |
| Packaging | Docker Compose (`server`, `web`, `postgres`, `redis`, `osrm`, `sim`) | |
| CI | GitHub Actions (lint, type-check, unit, integration, e2e smoke, dependency audit) | |

**Design rule:** *modular monolith for the prototype* (one server process with strict module boundaries) + separate containers only for infrastructure (Postgres, Redis, OSRM) and the simulator. No microservices until measured need.

---

## 3. Provenance Model (cross-cutting)

Every entity and message that crosses a module boundary carries:

```
provenance: "LIVE" | "SIMULATED" | "STUBBED"
```

- `LIVE` — real user device, real crypto, real OSM geometry, real logic.
- `SIMULATED` — generated by the Simulation Engine (traffic, virtual civilians, hospital seed data, SMS gateway in sim mode).
- `STUBBED` — an integration placeholder that implements an external interface with canned/synthetic behaviour (FCM/APNs, CAD, HIS, aggregator SMS).

Rules: provenance is **never inferred downstream**, only propagated; the UI renders it as a badge ([DESIGN §5.9](DESIGN.md)); aggregate statistics are **split by provenance**.

---

## 4. Adaptive Alert Logic (the core algorithm)

### 4.1 Compatibility analysis: 5-minute lead vs 200–300 m corridor

Let `v` be ambulance speed. Distance covered in the 5-minute lead is `D_lead = v × 300 s`; time to traverse a 300 m corridor is `300 / v`.

| Ambulance speed | m/s | Distance ahead at T−5 min (`D_lead`) | Time to cover 200 m | Time to cover 300 m |
|---:|---:|---:|---:|---:|
| 5 km/h | 1.39 | 417 m | 144 s | 216 s |
| 10 km/h | 2.78 | 833 m | 72 s | 108 s |
| 20 km/h | 5.56 | 1,667 m | 36 s | 54 s |
| 30 km/h | 8.33 | 2,500 m | 24 s | 36 s |
| 40 km/h | 11.11 | 3,333 m | 18 s | 27 s |
| 50 km/h | 13.89 | 4,167 m | 14.4 s | 21.6 s |
| 60 km/h | 16.67 | 5,000 m | 12 s | 18 s |
| 80 km/h | 22.22 | 6,667 m | 9 s | 13.5 s |

**Findings**

1. **The two numbers coincide only at ≈ 3.6 km/h** (300 m ÷ 300 s = 1 m/s; for 200 m, 2.4 km/h). In any normally moving traffic, a 5-minute warning means the ambulance is **kilometres** away, so a 200–300 m corridor cannot be the *distance* of the 5-minute alert.
2. A 200–300 m forward corridor gives **~18–36 s** of warning for ambulances at 20–60 km/h: too short to be the *only* alert, but ideal for a **precise voice "make way now"** alert.
3. At **≥ 60 km/h**, 300 m gives ≤ 18 s; at 80 km/h only 13.5 s → the urban band is inadequate; an **extended band (≤ 500 m)** is needed.
4. At **crawl speeds (< 10 km/h)**, the 5-minute horizon is ≤ 833 m, so A1 and A2 almost overlap.
5. **Latency sensitivity differs:** a 5-minute alert tolerates seconds of push latency; a 20-second alert does not. This is why A1 is push-based and A2 relies on a live connection.

**Resolution — Layered adaptive alerting (preserves both original requirements):**

- The **200–300 m figure is the length `L` of a dynamic corridor/window**, used in two places:
  1. **A2 — forward corridor** directly ahead of the ambulance (precise, voice-first).
  2. **A1 — advance window**, a window of the same length **centred at the route position `s*` where predicted time-to-reach ≈ 5 minutes**. It *slides* forward with the ambulance, notifying each user as they fall inside it.
- The **5-minute figure is the offset of the A1 window**, not its length.

Because the window half-length in time is `L / (2v)`, when `L = v × T_act` (unclamped) the A1 timing precision is **5 min ± T_act/2 = ± 12.5 s**. This is what "approximately 5 minutes" means operationally. At low speeds (clamped at `L_min`) the tolerance widens (e.g., ± 36 s at 10 km/h).

### 4.2 Parameters (defaults — *initial design values, tunable in simulation, not empirically validated*)

| Symbol | Name | Default | Range | Notes |
|---|---|---|---|---|
| `T_lead` | A1 lead time | **300 s** | 180–300 s | "Approximately 5 minutes" |
| `T_base` | Action time | **25 s** | 15–40 s | Design assumption for perceive + decide + manoeuvre; **to be tuned in pilot** |
| `L_min` | Min corridor length | **200 m** | — | Original requirement |
| `L_max` | Max corridor (urban band) | **300 m** | — | Original requirement |
| `L_max_ext` | Max corridor (extended band) | **500 m** | 300–600 m | Fast roads; see §4.3 |
| `v_ext` | Extended-band speed trigger | **43.2 km/h** (12 m/s) | — | Where `v × T_base` exceeds 300 m |
| `D_imm` / `T_imm` | A3 imminent thresholds | **100 m / 10 s** | | Whichever first |
| `m_c` | Congestion multiplier | **1.0 – 1.5** | | §4.4 |
| `a_pad` | Uncertainty padding | **≤ 50 m** | | §4.4 |
| `R_hot` | Hot-cell precision | **Geohash 6** | | ≈ 1.2 km × 0.6 km at equator |
| `R_idx` | Index precision | **Geohash 7** | | ≈ 153 m × 153 m at equator |
| `H_hot` | Hot-cell horizon | **`T_lead` + 120 s = 420 s** | | Cells covering predicted route up to this horizon, ± 150 m lateral buffer |
| Tick | Engine tick | **1 Hz** | 0.5–2 s | |
| `TTL_p` | Presence TTL | **20 s** | | Redis only |
| `A_cool` | Per-user cooldown between different incidents' A1 | **60 s** | | |
| Hot-cell cadence | `WATCH` / `NEAR` / `IMMINENT` presence interval | **5 s / 2 s / 1 s** | | §4.7 |
| `age_A2` | Max ambulance position age for A2 | **15 s** | | Else A2 suspended (degraded) |
| WS heartbeat | Interval / loss threshold | **5 s / 10 s** | | Triggers SMS fallback |
| SMS cadence | Frame interval in degraded mode | **30 s** (15–60 s) | | Plus on status events |

> Geohash cell sizes are approximate at the equator; widths shrink with latitude. Boundary effects are handled by neighbour expansion (§6.1).

### 4.3 Corridor length `L`

```
v_a   = EMA of ambulance GPS speed over ~5 s, floored at v_floor = 1 m/s
raw   = v_a × T_base × m_c + a_pad
L_max_eff = L_max_ext   if (v_a > v_ext) or road_class ∈ {motorway, trunk}
            L_max       otherwise
L     = clamp(raw, L_min, L_max_eff)
```

**Resulting values** (`m_c = 1`, `a_pad = 0`; *verified by computation*):

| Speed | Raw `v×25 s` | `L` (urban band) | Warning `L/v` | `L` (extended band) | Warning `L/v` | A1 window ± (urban) | A1 window ± (ext.) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 5 km/h | 35 m | 200 m | 144 s | 200 m | 144 s | ± 72 s | ± 72 s |
| 10 km/h | 69 m | 200 m | 72 s | 200 m | 72 s | ± 36 s | ± 36 s |
| 20 km/h | 139 m | 200 m | 36 s | 200 m | 36 s | ± 18 s | ± 18 s |
| 30 km/h | 208 m | 208 m | 25 s | 208 m | 25 s | ± 12.5 s | ± 12.5 s |
| 40 km/h | 278 m | 278 m | 25 s | 278 m | 25 s | ± 12.5 s | ± 12.5 s |
| 50 km/h | 347 m | **300 m** | 21.6 s | 347 m | 25 s | ± 10.8 s | ± 12.5 s |
| 60 km/h | 417 m | **300 m** | 18 s | 417 m | 25 s | ± 9 s | ± 12.5 s |
| 80 km/h | 556 m | **300 m** | 13.5 s | **500 m** | 22.5 s | ± 6.8 s | ± 11.3 s |

**Validity regimes**

| Regime | Ambulance speed | Behaviour |
|---|---|---|
| **Crawl** | < 10 km/h | `L = 200 m`; A2 warning ≥ 72 s. **Crawl rule:** A1 window expands to the *entire* route segment within `D_lead` (≤ 833 m) since A1 and A2 nearly coincide. |
| **Urban flow** | 10–43 km/h | Both stages as designed; `L` clamps at 200 m below ≈ 22 km/h, unclamped to 300 m above. |
| **Fast arterial** | 43–60 km/h | Urban band caps at 300 m (18–22 s warning); extended band recommended (restores ≈ 25 s). |
| **Expressway** | > 60 km/h | 200–300 m is **inadequate**; extended band (≤ 500 m) required; users alerted at 5 km+ → A1 is the main value; stricter rate limits (§4.8). |

### 4.4 Traffic and uncertainty adjustments

- **Congestion multiplier** `m_c ∈ [1.0, 1.5]`: drivers in dense, slow traffic need longer to clear a path.
  `m_c = 1 + 0.5 × clamp((v_ref − v_traffic) / v_ref, 0, 1)`, `v_ref = 30 km/h`, `v_traffic` = mean speed of participants in the corridor (falls back to simulated/estimated traffic if < 3 participants).
- **Uncertainty padding** `a_pad = min(2 × σ_pos, 50 m)` where `σ_pos` = reported horizontal accuracy of the ambulance fix (or dead-reckoning error in degraded mode, §6.4).
- **Predicted arrival time** enters through `s*` (§4.5) and the per-segment predicted speed.

### 4.5 A1 advance window

```
Given planned route R (polyline) from ambulance position, with per-edge predicted ambulance speed v̂_i:
  cumulative time  τ(s) = Σ_{edges up to arc-length s} len_i / v̂_i
  s*  = arg s such that τ(s) = T_lead         (if route shorter than D_lead: s* = route end → window not used)
  window W_A1 = [ s* − L/2 , s* + L/2 ]       (L from §4.3 evaluated with v̂ at s*)
```

- **Trigger:** a user whose route-projected position first falls inside `W_A1` receives **A1** (once per user per incident leg).
- **Catch-up rule:** any eligible user found with `τ(user) < T_lead − L/(2v)` and not yet notified (e.g., joined the route from a side road, app started late) receives A1 immediately with an **actual ETA bucket** ("less than 1 min", "1–2 min", "2–3 min", "3–4 min", "about 5 min").
- In steady state, window and catch-up yield the same set; the window **bounds per-tick work** to ~one corridor's worth of cells.
- **Relative-speed-aware TTR** for a user `u` with gap `g` (route distance from ambulance to user's projected point) and user speed along route `v_u` (signed: + same direction, − oncoming):
  `TTR = g / max(v_a − v_u, v_floor)` — if `v_u ≥ v_a` for a same-direction user the ambulance never closes → no alert unless `v_u` falls below `v_a` (re-evaluated every tick).
  For oncoming (`v_u < 0`): `TTR = g / (v_a + |v_u|)`.

### 4.6 A2 forward corridor, A3, CLEAR

- **A2:** user with route-projected gap `0 < g ≤ L` ahead of the ambulance, direction-compatible (§4.9), position-accuracy acceptable, `age_A2` satisfied → **voice + banner + haptic**. Hysteresis: leave only when `g > 1.2 L` or the ambulance passes.
- **A3:** `g ≤ D_imm (100 m)` or `TTR ≤ T_imm (10 s)`, whichever first → short voice + haptic; max once.
- **CLEAR:** ambulance passed (user is ≥ 50 m *behind* the ambulance along route), route diverged away (posterior < `θ_withdraw`), or incident leg ended → "Ambulance has passed / no longer on your route" banner.
- **Direction-aware messages** (left-hand traffic default; configurable):
  - Same direction → *"Ambulance approaching from behind. Keep left and slow down."*
  - Oncoming (undivided road) → *"Ambulance approaching ahead. Slow down and give way safely."*
  - Cross-traffic at a junction → *"Ambulance crossing ahead. Stop safely at the junction."*
  - All messages end with advisory framing in the notification body: *"Follow traffic rules. Do not run signals."*

### 4.7 Hot-Cell Presence Protocol (HCPP)

Goal: **no location upload unless an ambulance route is near.**

1. Civilian app (Drive Mode, consent given) subscribes to a coarse topic `hot/{geohash5}` for **its current geohash-5 cell** (≈ 4.9 km). The broker therefore learns only a ~5 km cell.
2. The Corridor Engine publishes **signed hot-cell directives**: a list of geohash-6 cells covering the predicted route up to `H_hot`, each with a **tier**:
   - `WATCH` (TTR > 180 s) → presence every **5 s**
   - `NEAR` (60–180 s) → every **2 s**
   - `IMMINENT` (< 60 s) → every **1 s**
3. A device inside a hot cell begins sending `presence.update` (pseudonymous ID, precise lat/lon, speed, heading, accuracy). Outside hot cells it sends **nothing**.
4. Presence is stored **only in Redis** with `TTL_p`; indexed by geohash-7 for corridor queries.
5. When the cell leaves the hot set (or consent withdrawn) the device stops reporting.

Privacy trade-off (documented, not hidden): the broker sees a 5 km cell; the server sees precise location for devices *only while inside hot cells*; nothing durable is kept ([SECURITY §7](SECURITY.md)).

### 4.8 De-duplication, fatigue control, multi-ambulance

| Control | Rule |
|---|---|
| Idempotency | Key `(pseudonym_hash, incident_leg, stage)`; A1 once, A3 once, A2 once per corridor entry (hysteresis) |
| Cooldown | A1 from a *different* incident suppressed for `A_cool` (60 s) unless higher priority |
| Overlap | Multiple ambulances: show nearest/highest-priority; collapse convoy into one message ("2 ambulances approaching") |
| Rate limit | Max alerts/user/hour configurable (default 6); expressway mode tightens A1 to route-carriageway users only |
| Withdraw | If posterior of user's route < `θ_withdraw (0.10)` → send CLEAR to avoid false alarms |
| Quiet exits | User not on any candidate route within `T_lead` window is never alerted |

### 4.9 Direction classification

For a user projected onto route edge `e` with bearing `β_e` and user heading `h`:
`Δ = |angle_diff(h, β_e)|` → `Δ ≤ 45°` same-direction · `Δ ≥ 135°` oncoming · otherwise cross/other. Users with speed below `v_min_heading` (≈ 5 km/h) use last reliable heading or are classified *ambiguous* → A1 only. Oncoming alerts on **divided carriageways** (OSM `dual_carriageway`/separate ways) are suppressed or downgraded to informational where data allows.

---

## 5. Route Prediction ("AI-based")

### 5.1 Scope statement
The prototype's "AI" is **(a) probabilistic route-candidate weighting** and **(b) an optional learned ETA correction**. It does **not** claim real-world accuracy; accuracy is measured only against the simulator's ground truth.

### 5.2 Candidate generation
1. Request primary route + up to 2 alternatives from OSRM (`alternatives=2`, `annotations=duration,distance,nodes,speed`).
2. Re-plan on deviation or new destination.

### 5.3 Probability weighting (v1 baseline)
- Prior at each fork: primary `0.8`, alternatives share `0.2` (configurable).
- With map-matched recent trace (OSRM `match`), for each candidate `k` after the last shared node:
  `P_k ∝ prior_k × exp(− d_k / λ)` where `d_k` = mean lateral deviation of the last *N* matched points from route `k`, `λ` configurable.
- Shared prefix has `P = 1`. After the fork is passed, posterior collapses.
- **Alert policy:** include users on branches with `P ≥ θ_alert (0.30)`; withdraw below `θ_withdraw (0.10)`.

### 5.4 ETA integration
`τ(s) = Σ len_i / v̂_i` where `v̂_i = v_free,i × ρ_i`:
- `v_free,i` = ambulance free-flow speed on edge `i` (OSRM duration-derived speed × ambulance factor, capped by road class).
- `ρ_i` = traffic/ambulance ratio ∈ (0, 1]: v1 rule-based (from live participant mean speeds and, in prototype, simulated traffic), v2 learned.
- Junction penalty `j_i` (seconds) added at nodes with signals/priority junctions (from OSM tags where available) — **no signal pre-emption assumed**.

### 5.5 Optional ML ETA correction (v2, off by default)
- Model: gradient-boosted regressor predicting `ρ_i` from `{road_class, hour_bucket, junction_flags, local_mean_speed, local_density, ambulance_speed, lane_count?}`.
- Training data in prototype: **SIMULATED** only. Export to ONNX; inference via `onnxruntime-node`.
- **Gate:** enabled only if it beats v1 baseline on held-out simulated scenarios by a pre-registered margin; reported as *simulation-only evidence*. Real-world training requires consented real traces (post-pilot).

---

## 6. Geospatial Components

### 6.1 Geohash
- Own small, property-tested implementation in `packages/core` (encode/decode, bounding box, 8-neighbour lookup, cover-polyline-with-buffer).
- **Boundary handling:** every query expands to the 8 neighbouring cells; cover generation samples the polyline at ≤ half the cell size and unions buffered cells.
- **Alternatives considered:** H3 (uniform hexagons, better distance behaviour) and S2. Geohash is retained per the original concept, string-prefix hierarchy suits Redis keys/topics; the spatial layer is abstracted behind `SpatialIndex` so H3 can be swapped in.

### 6.2 Spatial index (Redis)
```
presence:{pid}   HASH  {lat,lon,spd,hdg,acc,ts,prov}   TTL = TTL_p
cell7:{gh7}      ZSET  member=pid, score=ts            (stale members pruned on read)
```
Corridor query: cells covering `W_A1` / `L` corridor (+neighbours) → candidate pids → exact projection onto route polyline (point-to-segment, local equirectangular projection) → distance/direction/TTR filters.

### 6.3 Map-matching & projection
- Ambulance trace: OSRM `match` over a sliding window; fallback to nearest-edge snapping.
- Civilian: single-point snap to nearest route edge within tolerance `max(25 m, 2×accuracy)`; else not on route.
- GPS error handling: positions with accuracy > 50 m are down-weighted (A1 only, no A2).

### 6.4 Degraded mode: dead reckoning
When ambulance position age exceeds `age_A2` (15 s) (e.g., SMS-only):
- Extrapolate along the planned route using last smoothed speed, decaying toward predicted segment speed.
- **A2 is suspended** (positional uncertainty ≫ `L`).
- **A1 continues** with widened window: `L_deg = clamp(L + 2 × v_a × age, L, L_max_ext)`.
- Dashboard and ambulance terminal show **DEGRADED** state; alert tokens carry `degraded: true`.

---

## 7. Hospital Recommendation Engine (Hospital Matcher)

**Decision support only.** The crew confirms; rules are **illustrative** and require clinical authority approval before any real use.

### 7.1 Inputs
- Triage: `triage_category ∈ {IMMEDIATE, URGENT, DELAYED}`; `complaint ∈ {TRAUMA, CARDIAC, STROKE, OBSTETRIC, PEDIATRIC, BURNS, RESPIRATORY, POISONING, GENERAL_MEDICAL}`; `age_band ∈ {INFANT, CHILD, ADOLESCENT, ADULT, ELDERLY}`; optional vitals; resource flags (`NEEDS_BLOOD`, `TRAUMA_TEAM`, `CATH_LAB`, `STROKE_TEAM`, `VENTILATOR`, `ISOLATION`).
- Hospital: capabilities, resource counts with `updated_at`, diversion flags, location.
- ETA: routing from current ambulance position with simulated/real traffic.

### 7.2 Capability catalogue (codes)
`ED, ICU, VENTILATOR, CT, CATH_LAB, STROKE_UNIT, TRAUMA_CENTER, BLOOD_BANK, NICU, OBSTETRICS, PEDIATRIC_ER, BURN_UNIT`
Resource counters: `ED_BAYS, ICU_BEDS, VENTILATORS, NICU_BEDS, OT_AVAILABLE`.

### 7.3 Illustrative complaint → requirement mapping
| Complaint | Required (hard) | Preferred (soft) |
|---|---|---|
| TRAUMA | ED, TRAUMA_CENTER, BLOOD_BANK | CT, ICU |
| CARDIAC | ED, CATH_LAB | ICU |
| STROKE | ED, CT, STROKE_UNIT | ICU |
| OBSTETRIC | ED, OBSTETRICS | NICU, BLOOD_BANK |
| PEDIATRIC | ED, PEDIATRIC_ER | ICU |
| BURNS | ED, BURN_UNIT | ICU |
| RESPIRATORY | ED, VENTILATOR | ICU |
| POISONING | ED, ICU | — |
| GENERAL_MEDICAL | ED | ICU |

### 7.4 Algorithm
```
1. Hard filters:  hospital active · not on diversion for this complaint · all required capabilities present ·
                  required resource counter not known-zero (e.g., ED_BAYS = 0) · accepted-not-declined
2. For each remaining candidate compute components in [0,1]:
     s_eta   = exp(−ETA / τ_eta)          (τ_eta configurable, default 600 s)
     s_cap   = headroom of relevant counters (saturating)
     s_pref  = fraction of preferred capabilities present
     s_fresh = 1 if data age ≤ 15 min; linear decay to 0 at 120 min
3. Score = w_eta·s_eta + w_cap·s_cap + w_pref·s_pref + w_fresh·s_fresh
4. Rank; return top N with: score components, reasons, warnings (e.g., "capacity data 47 min old"),
   and excluded hospitals with exclusion reasons.
```

| Triage | `w_eta` | `w_cap` | `w_pref` | `w_fresh` |
|---|---:|---:|---:|---:|
| IMMEDIATE | 0.50 | 0.25 | 0.15 | 0.10 |
| URGENT | 0.40 | 0.25 | 0.20 | 0.15 |
| DELAYED | 0.25 | 0.30 | 0.25 | 0.20 |

*(Initial values; clinically unvalidated; configurable per authority.)*

If **no** hospital passes hard filters → return nearest `ED`-capable hospitals flagged **"capability gap — medical control advice required"**.

### 7.4.1 Pre-alert payload (minimal)
`incident_ref, ambulance_callsign, eta_seconds (live), triage_category, complaint, age_band, sex, key vitals (optional), resource flags, destination acceptance code`. **No name/ID by default**; free-text notes encrypted and optional.

---

## 8. SMS Fallback (Authenticated)

- **Trigger:** no WebSocket heartbeat for 10 s (two missed 5 s heartbeats) → terminal switches to **DEGRADED** and sends signed SMS frames every 30 s (15–60 s configurable) plus on status change.
- **Frame:** 96 bytes = 32-byte body + 64-byte ES256 (r‖s) signature → base64url (128 chars) + 4-char prefix `AP1.` = **132 chars**, inside one 160-char GSM-7 segment. Byte layout: [API §6](API.md).
- **Verification (server):** parse → lookup `device_id` → verify signature → **anti-replay** (strictly newer counter, or unseen within a 32-counter sliding window) → timestamp skew ≤ 15 min (older frames accepted but flagged *stale*) → apply to state.
- **Types:** `POSITION`, `STATUS`, `ACTIVATION`, `TRIAGE_CODE`.
- **Outbound SMS** (server → hospital duty phone): human-readable pre-alert with an acknowledgement code; reply `ACK <code>`. This reply path is **weaker** (sender-number match + code) and is flagged as such; production should add signed responses or an app-based channel.
- **No SMS to civilians** (no phone numbers collected).
- **Constraints:** SMS delivery latency/loss is not guaranteed; Android restricts programmatic SMS (Play policy) → managed-fleet distribution; iOS cannot send SMS silently ([LIMITATIONS](LIMITATIONS.md)).

---

## 9. Simulation Engine

| Aspect | Model |
|---|---|
| Road network | Real OSM graph via OSRM geometry |
| Civilian agents | Trips generated from origin/destination samples; follow routes; simplified IDM car-following; Drive Mode flag; opt-in probability |
| Traffic | Density/speed multipliers per road class & scenario (free-flow, congested, gridlock, expressway) |
| Ambulance agent | Speed profile limited by `ρ` and by blockage from vehicles ahead; yielding reduces blockage |
| Driver response (**assumption**) | `P_yield(alert stage)` and delay distribution are **explicit scenario parameters**, labelled assumptions |
| GPS noise | Gaussian horizontal error with configurable σ; occasional outliers |
| Connectivity | Per-device packet loss/latency; ambulance link outage windows (triggers SMS fallback) |
| SMS gateway | Latency/loss distribution; out-of-order delivery option |
| Hospitals | Seeded capabilities/resources with random-walk availability (**SIMULATED**) |
| Determinism | Seeded PRNG; scenario + seed ⇒ byte-identical event log; record/replay |
| Outputs | Event log, per-stage timings, precision/recall vs ground truth, baseline-vs-AmbuPath transit-time comparison **labelled model-conditional** |

Calibration note: yielding behaviour and delays have **no empirical basis yet**; results must be presented as *"under assumption set X"*.

---

## 10. Performance Budget (targets — unvalidated)

| Stage | Target (p95) |
|---|---|
| Ambulance fix received → engine state updated | ≤ 50 ms |
| Engine tick (route slice + cell query + projection + decisions) for one incident | ≤ 200 ms |
| Alert decision → message handed to WS/push | ≤ 100 ms |
| **Server-side total** | **< 500 ms** (NFR-1) |
| WS delivery to foreground client | network-dependent (not controlled) |
| Web Push / FCM / APNs delivery | **best-effort, variable, not guaranteed** — hence A1 uses push, A2 requires live socket |

Scale design targets: 10,000 simulated civilians, 20 concurrent incidents on one dev node; scale-out via per-incident worker ownership and geohash-prefix sharding of presence.

---

## 11. Dependencies & External Systems

| Dependency | Use | Prototype status | Risk |
|---|---|---|---|
| OSM data | Road geometry | LIVE | Coverage/quality varies by region |
| OSRM | Routing, map-matching | LIVE (self-hosted) | No native live traffic; large extract build time |
| Tile source | Base map | LIVE (self-hosted/provider) | Licensing/usage terms |
| Web Push services | Browser push | LIVE | Delivery not guaranteed; browser support |
| FCM / APNs | Native push | STUBBED | iOS critical alerts need Apple entitlement |
| SMS aggregator | Fallback SMS | STUBBED / SIMULATED | DLT registration, cost, delivery SLA |
| Traffic provider | Live congestion | STUBBED | Licensing/cost |
| CAD / dispatch | Incident feed | STUBBED | Government integration |
| HIS / ABDM-style exchange | Hospital data | STUBBED | Data-sharing agreements, standards |
| Government IdP / VAHAN-style registry | Identity, vehicle verification | STUBBED | Government partnership |

---

## 12. Configuration Management

All parameters in §4.2 live in `system_config` ([DATABASE](DATABASE.md)) with versioning; changes require `ADMIN` role, are audit-logged, and are stamped on every alert (`config_version`) for post-hoc analysis.

---

## 13. Requirement Traceability (TRD → PRD)

| TRD section | PRD requirements |
|---|---|
| §4 Adaptive logic | FR-E2, E4, E5, E7, FR-C3–C5 |
| §4.7 HCPP | FR-C2, NFR-3 |
| §5 Route prediction | FR-E1, E8 |
| §6 Geospatial | FR-E3 |
| §7 Hospital Matcher | FR-H1–H5, FR-A5 |
| §8 SMS fallback | FR-A6, FR-S3 |
| §9 Simulation | FR-M1–M5 |
| [SECURITY](SECURITY.md) | FR-S1–S4, FR-C8 |
