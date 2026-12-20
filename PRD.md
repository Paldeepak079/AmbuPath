# AmbuPath — Product Requirements Document (PRD)

> **Status:** Active implementation v1.0 · See [README](README.md) & [DATA_SOURCES](DATA_SOURCES.md)
> **Related documents:** [TRD](TRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DESIGN](DESIGN.md) · [DATABASE](DATABASE.md) · [API](API.md) · [SECURITY](SECURITY.md) · [IMPLEMENTATION](IMPLEMENTATION.md) · [TESTING](TESTING.md) · [LIMITATIONS](LIMITATIONS.md) · [README](README.md)

---

## 1. Vision

**AmbuPath** is a software-only, privacy-first emergency-response coordination platform. It gives civilian drivers **advance, authenticated, hands-free warning** that an ambulance is approaching on their route, so they can make way *calmly and safely* instead of reacting to a siren at the last moment. It also helps ambulance crews choose a suitable hospital, pre-alerts that hospital, keeps working (in degraded form) when mobile data fails, and gives authorised authorities a live operational picture.

AmbuPath requires **no roadside hardware and no traffic-signal modification**. It is an *advisory* layer: it never controls vehicles or signals, and its absence must never impair an ambulance (fail-safe by design).

### 1.1 Vision statement

> *Give every road user a few minutes of calm notice instead of a few seconds of panic — and give every ambulance crew a better-informed, better-coordinated journey to the right hospital.*

### 1.2 What this project is (and is not)

| AmbuPath **is** | AmbuPath **is not** |
|---|---|
| An advisory notification + coordination layer | A traffic-signal pre-emption system |
| A secure, authenticated alerting platform | A replacement for sirens, police or the official dispatch system |
| A decision-support aid for hospital selection | A clinical decision-maker or certified medical device |
| A working, simulation-backed prototype | A production-certified emergency service (yet) |

---

## 2. Problem Statement

Ambulances lose time on every journey for five interlocking reasons:

| # | Problem | Consequence |
|---|---|---|
| P1 | **Traffic congestion** — road users do not know an ambulance is coming until they hear it | Late, abrupt, sometimes unsafe manoeuvres; blocked lanes |
| P2 | **Late driver response** — sirens give seconds of warning, often masked by music, AC, noise-isolated cabins | Drivers react at the last moment |
| P3 | **Unsuitable hospital selection** — nearest hospital ≠ right hospital (capability, capacity) | Re-transfers, lost "golden-hour" time |
| P4 | **Poor emergency coordination** — hospitals learn of arrivals late, with little triage information | Unprepared receiving teams |
| P5 | **Unreliable connectivity** — data networks drop in dense urban areas, tunnels, outskirts | Tracking and coordination silently fail |

> **Evidence note.** This document deliberately quotes **no statistics** on lives lost or minutes saved. Any such figures would be unsupported at this stage. Real-world benefit must be measured in a pilot (see [TESTING §9](TESTING.md) and [LIMITATIONS](LIMITATIONS.md)). The prototype's simulator can only show *model-conditional* effects under clearly stated assumptions.

---

## 3. Product Objectives

| ID | Objective | How it is verified |
|---|---|---|
| O1 | Warn relevant road users **approximately 5 minutes ahead** of ambulance arrival (nominal; adaptive) | Simulation lead-time error distribution ([TESTING §5](TESTING.md)) |
| O2 | Provide a **dynamic 200–300 m forward corridor** for precise, voice-first "make way now" alerts, adaptive to speed, traffic and uncertainty | Corridor precision/recall vs. simulator ground truth |
| O3 | Prevent **fake alerts** through cryptographic ambulance authentication and signed broadcasts | Security tests ([SECURITY](SECURITY.md), [TESTING §7](TESTING.md)) |
| O4 | Recommend **suitable hospitals** (capability + capacity + ETA) with explainable reasoning | Rule-oracle agreement tests |
| O5 | **Pre-alert hospitals** with minimal triage data and ETA; support accept/decline | End-to-end scenario tests |
| O6 | **Degrade gracefully** under connectivity loss, including authenticated SMS fallback | Fault-injection scenarios |
| O7 | Give authorities a **real-time, auditable** operational view without exposing individual civilians | Dashboard + privacy tests |
| O8 | Be a **functional, realistic prototype** — real processing, real maps, real crypto — with all simulated/stubbed elements clearly labelled | Provenance audit ([§9](#9-prototype-vs-production-scope)) |

---

## 4. User Personas

> Personas are **fictional composites** used for design purposes.

### P-1 · Ravi — Ambulance Paramedic / Driver (primary)
- **Context:** 12-hour shifts, high stress, one hand on the wheel, glances at a mounted device.
- **Goals:** Get to the scene and hospital fast; decide the hospital quickly; not be distracted by tooling.
- **Pains:** Blocked lanes, unknown hospital capacity, patient hand-over surprises, flaky data.
- **Needs:** One-tap incident acceptance, minimal-typing triage, clear hospital recommendation, visible connectivity state, automatic SMS fallback.

### P-2 · Meera — Civilian Commuter Driver (primary)
- **Context:** Drives daily, phone on a mount, may not hear sirens.
- **Goals:** Help if she can, safely; not be startled; not be spammed.
- **Pains:** Sudden sirens from behind; unsure which way to move; alert fatigue.
- **Needs:** Early, calm notice; short **voice** alerts; clear direction ("keep left and slow down"); control over her privacy; trust that alerts are real.

### P-3 · Dr. Anand — Hospital Emergency Coordinator
- **Context:** Manages ED capacity; receives patients with little notice.
- **Goals:** Prepare the right team/resources; accept or divert early.
- **Pains:** Arrivals with no pre-alert; stale capacity assumptions.
- **Needs:** Incoming-patient list with triage, ETA and needs; one-tap accept/divert; easy resource-count updates.

### P-4 · Kavita — Control-Room Dispatcher
- **Context:** Creates and assigns incidents; supervises many ambulances.
- **Goals:** Assign the right ambulance; see who is online/degraded.
- **Needs:** Incident creation form, ambulance status board, live map, ability to relay triage by voice if data fails.

### P-5 · Inspector Rao — Emergency Authority Supervisor
- **Context:** Oversees city emergency response; accountable to the public.
- **Goals:** Situational awareness; confidence the system is not misused.
- **Needs:** Live dashboard (ambulances, corridors, aggregate alert counts, hospital load, system health), audit trail; **no** ability to track individual civilians.

### P-6 · Sana — Platform Admin / Security Officer
- **Needs:** Ambulance enrolment/revocation, key management, anomaly review, configuration of corridor parameters.

### P-7 · Auditor / Regulator (read-only)
- **Needs:** Tamper-evident audit log, data-retention evidence, ability to verify alert provenance.

### Indirect stakeholder: Patient and family
Not a direct user; their **privacy** (minimal data) and **outcomes** shape requirements.

---

## 5. Scope

### 5.1 In scope (prototype)
1. Corridor Engine (adaptive A1/A2/A3 alerting) on real road geometry.
2. Geohash-based spatial indexing and the **Hot-Cell Presence Protocol (HCPP)** for privacy-minimising location reporting.
3. Route prediction (candidate routes + probability weighting; baseline-first, optional ML ETA correction).
4. Ambulance terminal (PWA): duty login, incident, navigation view, triage, hospital recommendation, connectivity state.
5. Civilian app (PWA): consent, Drive Mode, notifications, **voice alerts** (foreground).
6. Hospital portal: profile, resource availability, incoming pre-alerts, accept/divert.
7. Authority dashboard: live interactive map, incident timeline, health, aggregate stats, audit viewer, ambulance registry.
8. Cryptographic ambulance authentication; signed alert tokens; hash-chained audit log.
9. Authenticated SMS fallback (compact signed frames) with a **simulated** SMS gateway.
10. Simulation Engine: scenario-driven traffic, virtual civilians, ambulance agents, GPS noise, connectivity faults, deterministic replay.

### 5.2 Out of scope
- Traffic-signal pre-emption or any roadside hardware.
- Controlling vehicles, V2X/autonomous-vehicle interfaces (noted as future research).
- Law enforcement use, enforcement of "yielding", fines, or tracking individuals.
- Civilian-targeted SMS (privacy: we do not collect civilians' phone numbers). Area-wide public alerting (e.g., cell broadcast) is a **production integration**, not prototyped.
- Clinical protocols/diagnosis. Triage and hospital-matching rules are **illustrative** and must be set by a medical authority before any real use.
- Native iOS/Android apps (production path; prototype uses PWAs — see [LIMITATIONS](LIMITATIONS.md)).

### 5.3 Assumptions (flagged for confirmation)
| ID | Assumption |
|---|---|
| A-1 | Initial deployment context is **India** (left-hand traffic, emergency number 112, SMS regulations such as DLT registration, DPDP Act 2023 for privacy). All region-specific values are **configuration**, not code. *(Please confirm.)* |
| A-2 | Ambulance terminals are **managed devices** (Android phone/tablet or vehicle unit), not personal phones — required for reliable SMS fallback and hardware-backed keys. |
| A-3 | A dispatch/authority operator creates incidents. A crew-initiated *ad-hoc* incident is allowed only if authority policy permits and is flagged for review. |
| A-4 | Civilians **opt in** and enable *Drive Mode* themselves (or via vehicle connection in production). |
| A-5 | Simulation parameters (driver yielding rate, response delay) are **assumptions**, not measurements. |

---

## 6. Core Concept: Layered Adaptive Alerting

The two headline requirements — **~5-minute advance notice** and a **200–300 m forward corridor** — cannot both describe *the same distance*: at 40 km/h, five minutes is ≈ 3.3 km, not 300 m (they coincide only at ≈ 3.6 km/h; full analysis in [TRD §4](TRD.md)). AmbuPath therefore preserves both by giving them **different jobs**:

| Stage | Purpose | Timing | Channel | Who |
|---|---|---|---|---|
| **A1 — Advance Notice** | Awareness & planning | ≈ **5 min** before ambulance reaches the user (nominal, `T_lead = 300 s`) | Push notification (+ optional soft voice) | Users inside a **sliding 200–300 m window** positioned where predicted ETA ≈ 5 min |
| **A2 — Corridor Alert** | "Make way now" | When user is inside the **dynamic 200–300 m forward corridor** ahead of the ambulance (typ. ≈ 18–36 s warning) | **Voice** + banner + haptic | Users inside the corridor |
| **A3 — Imminent** | Final nudge | ≤ 100 m or ≤ 10 s | Short voice + haptic | Users still in path |
| **CLEAR** | Cancel/relief | Ambulance passed / diverged / incident ended | Banner | Anyone previously alerted |

The corridor length adapts: `L = clamp(v_a × T_act × m_traffic + padding, 200 m, 300 m)`, with an **extended band (up to 500 m)** on fast roads where 300 m would give < ~20 s. Everything is specified once, in [TRD §4](TRD.md), and referenced elsewhere.

---

## 7. Functional Requirements

Priority: **M** = Must (prototype acceptance) · **S** = Should · **C** = Could (stretch).

### 7.1 Ambulance (AMB)
| ID | Requirement | Pri |
|---|---|---|
| FR-A1 | Crew logs in (password + MFA) to a **duty session** bound to an enrolled ambulance device | M |
| FR-A2 | Crew accepts an assigned incident and **activates emergency mode** via a **signed** request | M |
| FR-A3 | Display route, ETA, and the live predicted corridor; navigation to scene then hospital | M |
| FR-A4 | Structured triage entry (category, complaint, age band, sex, optional vitals, resource flags) in ≤ ~30 s of interaction | M |
| FR-A5 | Show ranked hospital recommendations with reasons; crew confirms destination | M |
| FR-A6 | Show connectivity state; automatically enter **degraded mode** and send authenticated SMS frames | M |
| FR-A7 | Ad-hoc (crew-initiated) incident, if allowed by policy, flagged for supervisor review | C |

### 7.2 Civilian (CIV)
| ID | Requirement | Pri |
|---|---|---|
| FR-C1 | Anonymous registration, informed consent, **Drive Mode** toggle; no account required | M |
| FR-C2 | **HCPP:** report location **only** while inside server-designated "hot cells" | M |
| FR-C3 | Receive **A1** advance notice with plain-language ETA bucket | M |
| FR-C4 | Receive **A2** corridor alert with **voice**, banner, haptic and direction guidance | M |
| FR-C5 | Receive **A3** imminent and **CLEAR** notices | M |
| FR-C6 | Privacy centre: pause, view what is shared, delete all data | M |
| FR-C7 | **Local A2 fallback** from a signed *approach hint* if connectivity drops after A1 | C |
| FR-C8 | Verify every alert's **signature** before presenting | M |

### 7.3 Corridor Engine (ENG)
| ID | Requirement | Pri |
|---|---|---|
| FR-E1 | **Route prediction:** primary + alternative candidate routes, probability weighting from the live trace | M |
| FR-E2 | **ETA / time-to-reach (TTR)** per road position, relative-speed-aware | M |
| FR-E3 | **Geohash index** (precision 7) and hot-cell set (precision 6) generation | M |
| FR-E4 | **Adaptive alert logic** (A1 window, A2 corridor, A3, CLEAR) per [TRD §4](TRD.md) | M |
| FR-E5 | De-duplication, hysteresis, per-user cooldown, rate limiting | M |
| FR-E6 | Multi-ambulance overlap handling (priority & collapse) | S |
| FR-E7 | Direction classification (same-direction / oncoming / cross-traffic) with tailored messages | S |
| FR-E8 | Optional ML ETA correction, enabled only if it beats the baseline in simulation | C |

### 7.4 Hospital (HOS)
| ID | Requirement | Pri |
|---|---|---|
| FR-H1 | Hospital profile: capabilities, resource availability, diversion status | M |
| FR-H2 | **Recommendation engine:** hard constraints + weighted, explainable score | M |
| FR-H3 | **Pre-arrival notification** with minimal triage payload and live ETA | M |
| FR-H4 | Hospital **accept / decline / divert**, feeding back into recommendations | M |
| FR-H5 | Data-freshness indicator on resource counts | S |

### 7.5 Authority (AUT)
| ID | Requirement | Pri |
|---|---|---|
| FR-D1 | Live map: ambulances, incidents, corridors, hospitals | M |
| FR-D2 | Aggregate alert statistics and delivery/latency health (no individual civilians) | M |
| FR-D3 | Tamper-evident audit-log viewer with chain verification | M |
| FR-D4 | Ambulance registry: enrol / approve / revoke / key rotation | M |
| FR-D5 | Role-based access control | M |
| FR-D6 | Dispatcher incident creation and assignment | M |
| FR-D7 | Anomaly flags (e.g., emergency mode with implausible movement) | S |

### 7.6 Security & Trust (SEC)
| ID | Requirement | Pri |
|---|---|---|
| FR-S1 | **Cryptographic ambulance authentication** (device-bound ES256 keys, challenge–response, short-lived tokens) | M |
| FR-S2 | **Signed alert tokens** verified by clients against pinned keys | M |
| FR-S3 | **Authenticated SMS fallback** (signed compact frames, anti-replay) | M |
| FR-S4 | Hash-chained audit log | M |

### 7.7 Simulation (SIM)
| ID | Requirement | Pri |
|---|---|---|
| FR-M1 | Scenario-driven simulator: road-network agents, traffic density, ambulance profile, GPS noise, connectivity faults | M |
| FR-M2 | **Provenance labelling** (`LIVE` / `SIMULATED` / `STUBBED`) on all data and UI | M |
| FR-M3 | Baseline-vs-AmbuPath comparison, reported as **model-conditional** | M |
| FR-M4 | Deterministic seeded runs with record/replay | M |
| FR-M5 | Interactive control: pause/resume/speed, fault injection | S |

---

## 8. Non-Functional Requirements

> Numeric items are **design targets to be validated**, not measured results.

| ID | Category | Requirement |
|---|---|---|
| NFR-1 | Latency | Engine tick 1 Hz (configurable 0.5–2 s). Target: p95 ambulance-position-in-to-alert-out processing < 500 ms server-side on reference hardware *(unvalidated target)*. Network/push latency is outside our control (see [LIMITATIONS](LIMITATIONS.md)). |
| NFR-2 | Availability / safety | **Fail-safe:** if any AmbuPath component fails, ambulance operation is unaffected; the system degrades along a defined ladder ([ARCHITECTURE §9](ARCHITECTURE.md)). |
| NFR-3 | Privacy | Data minimisation, purpose limitation, no durable civilian location storage, pseudonymous rotating IDs ([SECURITY §7](SECURITY.md)). |
| NFR-4 | Security | TLS 1.3, ES256 signatures, replay protection, RBAC, audit ([SECURITY](SECURITY.md)). |
| NFR-5 | Scalability | Design target: 10,000 simulated civilians and 20 concurrent incidents on a single development node; horizontal path via per-incident actors and geohash-sharded presence *(unvalidated target)*. |
| NFR-6 | Accessibility | WCAG 2.2 AA for non-driving UIs; **driver alert surface** is opaque, high-contrast, voice-first; respects reduced-motion/transparency ([DESIGN](DESIGN.md)). |
| NFR-7 | Observability | Structured logs, metrics, traces; alert-pipeline stage timings. |
| NFR-8 | Testability | Deterministic simulation, seeded RNG, property-based tests on geometry. |
| NFR-9 | Portability | `docker compose up` for the full stack; no cloud dependency for demos. |
| NFR-10 | Honesty | Every UI element and API payload that is not live carries a provenance marker. |

---

## 9. Prototype vs Production Scope

Legend: **LIVE** = real logic/data/device · **SIMULATED** = generated by the simulator · **STUBBED** = placeholder mimicking an external system's interface.

| Capability | Prototype | Production path |
|---|---|---|
| Corridor Engine, Geohash index, HCPP | **LIVE** (real algorithms on real OSM geometry) | Same, hardened & scaled |
| Road network & routing | **LIVE** (OSM via self-hosted OSRM) | + licensed live-traffic data |
| Traffic conditions | **SIMULATED** | Traffic-data provider / telematics (**STUBBED** adapter interface) |
| Ambulance GPS | **LIVE** (terminal PWA) or **SIMULATED** (agent) | Managed vehicle terminal |
| Civilian devices | **LIVE** (a few PWA devices) + **SIMULATED** fleet | Native iOS/Android apps |
| Push notifications | **LIVE** Web Push (PWA); FCM/APNs **STUBBED** | FCM/APNs; iOS Time-Sensitive/Critical Alerts (entitlement) |
| Voice alerts | **LIVE** Web Speech API (foreground only) | Native TTS with audio-focus handling |
| Ambulance authentication | **LIVE** crypto; device attestation **STUBBED** | Hardware-backed keys + attestation + government IdP |
| SMS fallback | Frame protocol **LIVE**; gateway **SIMULATED** (optional Android bridge for live tests) | Licensed aggregator, DLT-registered templates |
| Hospital data | **SIMULATED** seed + manual portal updates | HIS / health-data-exchange integration (**STUBBED** interface) |
| Dispatch / CAD | **STUBBED** (in-app dispatcher console) | Integration with official emergency-dispatch system |
| Public area alerting | Not implemented | Telecom cell-broadcast integration (out of prototype scope) |
| Benefit analytics | **SIMULATED**, model-conditional | Pilot measurement |

---

## 10. Success Criteria

### 10.1 Prototype acceptance (verifiable now)
1. A scripted scenario runs end-to-end: dispatch → authenticated activation → A1/A2/A3 alerts to simulated and real devices → hospital recommendation → pre-alert → hospital accept → incident closed.
2. Alert **authenticity**: tampered, replayed, unsigned or revoked-ambulance alerts are rejected in 100 % of the security test cases.
3. **Privacy:** after a run, no civilian coordinates exist in durable storage (verified by test).
4. **Degraded mode:** killing the ambulance's data link switches to SMS frames and the dashboard shows the degraded state within the configured detection window.
5. Every non-live data item is visibly labelled.
6. Adaptive logic produces the corridor lengths/warning times in the [TRD §4 table](TRD.md) under unit tests.

### 10.2 Pilot KPIs (defined now, **measured later**)
- Alert lead-time accuracy (actual vs nominal) and A2 warning time distribution.
- Alert precision (alerted users actually on route) and recall (users on route who were alerted).
- Ambulance transit time on instrumented segments vs. matched control runs.
- Hospital re-transfer rate; pre-alert-to-arrival lead time.
- Driver-reported alert usefulness / annoyance; opt-out rate.

---

## 11. Release Plan Summary

Detailed in [IMPLEMENTATION](IMPLEMENTATION.md): Phase 0 foundations → 1 geo core + simulator → 2 real-time + dashboard → 3 security → 4 clients → 5 hospital → 6 degraded connectivity → 7 route-prediction tuning → 8 hardening → 9 pilot readiness (post-prototype).

---

## 12. Open Questions

1. Confirm assumption **A-1** (India-first) and the demo region for the OSM extract.
2. Which authority/organisation will own the trust root (signing keys, ambulance registry)?
3. Is crew-initiated ad-hoc activation permitted (A-3)?
4. Who will clinically approve triage categories and hospital-matching rules before any pilot?
5. Which languages are required for voice alerts in the first pilot region?
