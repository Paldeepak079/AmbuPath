# AmbuPath — Testing, Simulation & Validation Strategy

> **Status:** Draft v1.0 · **Related:** [PRD](PRD.md) · [TRD](TRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [SECURITY](SECURITY.md) · [IMPLEMENTATION](IMPLEMENTATION.md) · [LIMITATIONS](LIMITATIONS.md)

> **Honesty rule:** numbers below marked **target** are *proposed acceptance thresholds to be confirmed after the first baseline run* — they are not results. Simulation results are always reported as **model-conditional** (valid only under the stated assumptions). Real-world benefit can only be established by a pilot (§9).

---

## 1. Strategy

| Principle | Practice |
|---|---|
| **Test the algorithm where it is cheapest** | Corridor logic is a pure function → exhaustive unit + property tests |
| **Deterministic simulation** | Seed + scenario ⇒ identical event log; failures are replayable |
| **Ground truth from the simulator** | The simulator knows who is *actually* on the route and when the ambulance *actually* arrives → precision/recall and lead-time error are measurable |
| **Same protocol everywhere** | Simulated devices use the real WS/REST/crypto paths, so integration tests exercise production code |
| **Security & privacy are tests, not documents** | Executable negative tests and storage inspections |
| **Provenance-aware reporting** | Every report splits LIVE / SIMULATED / STUBBED |

```
            ▲  Pilot / field validation (post-prototype)
           ╱ ╲  Scenario simulation (S01–S15)  ← main evidence for prototype
          ╱   ╲  E2E (Playwright, multi-client)
         ╱     ╲  Integration + contract (API/WS/SMS/DB/Redis)
        ╱       ╲  Property-based (geohash, projection, replay window)
       ╱─────────╲  Unit (core, matcher, codec, crypto helpers)
```

---

## 2. Test Levels

| Level | Scope | Tools | Examples |
|---|---|---|---|
| **Unit** | `packages/core`, matcher, SMS codec, message templates | Vitest | Corridor table rows; ECDSA sign/verify vectors; scoring components |
| **Property-based** | Geometry & protocol invariants | fast-check | geohash encode/decode round-trip; neighbours symmetric; projection distance non-negative & monotone along route; replay window never accepts a duplicate; `clamp(L)` always within bounds |
| **Integration** | Server modules with real Postgres/Redis/OSRM | Vitest + docker compose | Activation verification; engine tick with Redis presence; audit chain |
| **Contract** | REST/WS/SMS schemas | Zod schemas, OpenAPI diff | Backward compatibility; unknown-field rejection |
| **E2E** | Browsers/devices | Playwright (multi-context) | Crew activation → civilian alert → hospital ack |
| **Scenario simulation** | Whole system, many agents | Simulator CLI + assertions | §4 |
| **Load/soak/chaos** | Capacity & resilience | k6, custom sim load | §8 |
| **Security** | Abuse cases | Custom harness, fuzzers | §7 |
| **Accessibility/visual** | UI | axe, Playwright screenshots, manual audit | WCAG checks, reduced-motion/transparency |

---

## 3. Environments & Determinism

- **Local:** `docker compose` (Postgres+PostGIS, Redis, OSRM, server, sim, web).
- **CI:** compose test profile; small OSM extract fixture (kept small, checked-in or cached).
- **Determinism controls:** seeded PRNG (single source), virtual clock in the simulator, no wall-clock in engine core (time injected), stable ordering of agents; event log hashed per run (`run_hash`) for equality checks.
- **Data:** seeds are `SIMULATED`; fixtures never contain real personal data.

---

## 4. Simulation Scenario Catalogue

All scenarios specify: region, route, ambulance profile, traffic regime, agent counts, opt-in rate, yield-behaviour assumptions, faults, seed(s). Assumption sets are versioned (`assumptions_v1`…) and printed in every report.

| ID | Scenario | Key conditions | What it validates |
|---|---|---|---|
| **S01** | Free-flow urban arterial | Ambulance ≈ 30–45 km/h; moderate density | A1 at ≈ 5 min ± ~12.5 s; A2 `L` in 200–300 m unclamped; A2 warning ≈ 25 s |
| **S02** | Congested crawl | Ambulance < 10 km/h; dense; high `m_c` | Crawl rule (A1 covers ≤ D_lead); `L = 200 m`; long A2 warning; no alert storm |
| **S03** | Expressway | 70–80 km/h; sparse | Extended band (≤ 500 m); A1 distance ≈ 5–6.7 km; stricter rate limits; A2 warning ≈ 22 s |
| **S04** | Junction cross-traffic | Signalised/priority junctions; cross flows | CROSS direction classification; "stop safely at junction" message; no alert to non-route cross roads beyond approach legs |
| **S05** | Route fork & deviation | 2–3 candidate routes; ambulance deviates | Posterior update; alert to `P ≥ 0.30` branches; **withdraw/CLEAR** when `P < 0.10`; false-alert rate |
| **S06** | GPS noise / urban canyon | σ and outliers varied (ambulance and civilians) | `a_pad` behaviour; accuracy gating (no A2 for poor fixes); precision/recall vs noise |
| **S07** | Ambulance link loss → SMS fallback | Link-down windows; SMS latency/loss/reorder | Detection ≤ 10 s; frames verified; dead reckoning; A2 suspended; A1 widened; recovery |
| **S08** | Civilian connectivity dropout | % of devices lose WS after A1 | A1 push still delivered; A2 for connected devices only; (optional) local A2 from approach hint (FR-C7) |
| **S09** | Fake ambulance attempts | Unknown key; wrong sig; revoked device; no incident; stolen token only | 100 % rejection; audit + anomaly flags |
| **S10** | Replay attacks | Replayed activation, SMS frame, alert token | Rejected via nonce/counter/`jti` |
| **S11** | Two ambulances overlapping | Same road, different speeds/priorities | Convoy collapse; priority; cooldown; no contradictory messages |
| **S12** | Hospital diversion & capacity | Required capability missing; zero bays; stale data; decline | Hard filters; warnings; re-rank after decline; capability-gap fallback |
| **S13** | Load | 10,000 simulated civilians; 20 incidents *(target scale)* | Tick/decision latency; Redis footprint; WS fan-out; no unbounded growth |
| **S14** | Regime transition | Ambulance accelerates 10→80 km/h along a route | Smooth `L` changes; band switch at ≈ 43.2 km/h; window re-centring; no duplicate alerts |
| **S15** | Divided road & oncoming | Dual carriageway with oncoming lanes | ONCOMING suppression/downgrade where data allows; same-direction unaffected |

**Baseline comparison (FR-M3):** each scenario can run in `BASELINE` (siren-only: simulated drivers react only within an assumed audible range) vs `AMBUPATH`. Reported effect = *difference under assumptions*, with sensitivity bands across the assumption grid — **never presented as a real-world claim**.

---

## 5. Metrics & Validation Definitions

### 5.1 Alert timing (validates the TRD §4 compatibility logic)
| Metric | Definition | Proposed target (simulation) |
|---|---|---|
| **A1 lead error** | `actual_arrival_time − A1_send_time − T_lead` per user, distribution (p50/p90) | Median within ± `T_base/2` (≈ 12.5 s) in unclamped regimes; reported separately by regime. Wider tolerance at crawl (± `L_min/2v`). |
| **A1 coverage** | % of eligible route users notified by `TTR = T_lead − tol` | ≥ 95 % with perfect GPS *(target)* |
| **A2 warning time** | `arrival_time − A2_send_time` | ≥ `L/v` × 0.8 median *(accounts for latency)*; ≥ ~20 s for urban band at ≤ 50 km/h *(target)* |
| **A2 corridor length compliance** | `L` always within [200, 300] urban / ≤ 500 extended | 100 % |
| **Regime correctness** | Band/crawl rule applied per speed | 100 % (unit-tested table) |

### 5.2 Selection quality
| Metric | Definition | Target |
|---|---|---|
| **Precision** | alerted users who truly were on the ambulance's path ÷ alerted | ≥ 0.90 *(target, noise-free)* |
| **Recall** | users on path (within window) alerted ÷ users on path | ≥ 0.90 *(target, noise-free)* |
| **False-alert rate** | alerts to users the ambulance never reached | Report by scenario; compare with/without posterior withdraw |
| **Duplicate rate** | repeats of same stage per user/leg | 0 |
| **Fatigue** | alerts/user/hour distribution | Within configured cap |

### 5.3 Latency (server-side stages)
Metered per stage: ingest → state update → tick → decision → handoff. **Target** p95 server total < 500 ms ([TRD §10](TRD.md)). Network/push latency is measured and reported but **not controlled**.

### 5.4 Route prediction
ETA error vs simulator truth by horizon (60 s … 300 s); route-posterior calibration (reliability of `P_k`); ML-vs-baseline MAE with pre-registered margin; ML remains off unless gate passes.

### 5.5 Hospital matcher
Agreement with a **rule oracle** (independent implementation of the spec) on generated cases; explanation completeness (every exclusion has a reason); staleness warnings raised when age > thresholds.

### 5.6 Degraded mode
Detection time of link loss (≤ 10 s target); SMS decode success rate vs gateway loss; position-age distribution; A2 suspension correctness; recovery time to L0.

### 5.7 Privacy metrics
Count of civilian coordinate rows in PostgreSQL (**must be 0**); max presence key age (**≤ 20 s + sweep slack**); share of presence messages accepted outside hot cells (**0**); API surface scan for per-civilian location (**none**).

---

## 6. Functional & Acceptance Tests (traceability)

| Requirement | Test(s) |
|---|---|
| FR-A1, A2 | E2E-AUTH-01 (login+MFA+device token), E2E-ACT-01 (hold-to-activate, signed) |
| FR-A3, A4, A5 | E2E-NAV-01, E2E-TRIAGE-01, E2E-HOSP-01 |
| FR-A6, FR-S3 | S07 + SMS codec vectors + replay tests |
| FR-C1–C6 | E2E-CIV-01 (consent, Drive Mode, hot-cell gating, voice, erase) |
| FR-C8, FR-S2 | SEC-ALERT-01…06 (tamper, expiry, kid, replay, wrong leg) |
| FR-C7 | S08 (optional) |
| FR-E1 | S05 + posterior unit tests |
| FR-E2 | Unit: relative-speed TTR (same-dir, oncoming, v_u ≥ v_a) |
| FR-E3 | Property tests: geohash, neighbour expansion, cover |
| FR-E4 | Unit: TRD §4.3 table (all rows), S01–S03, S14 |
| FR-E5 | S11, idempotency/cooldown tests |
| FR-E6, E7 | S11, S04, S15 |
| FR-E8 | ML gate test (S01–S03 held-out) |
| FR-H1–H5 | S12 + matcher oracle + E2E-HOSP-02 (decline loop) |
| FR-D1–D7 | E2E-DASH-01…, RBAC matrix tests, audit verify tests |
| FR-M1–M5 | Simulator determinism tests, replay equality, provenance rendering checks |
| NFR-1 | S13 latency, per-stage timers |
| NFR-2 | Chaos: kill Redis/OSRM/WS → ladder behaviour (ARCHITECTURE §9) |
| NFR-3 | Privacy suite (§7.2) |
| NFR-4 | Security suite (§7.1) |
| NFR-6 | axe + manual audit; driver overlay contrast checks |
| NFR-10 | Provenance conformance tests (every API payload & UI mixed view) |

---

## 7. Security & Privacy Tests

### 7.1 Security test pack
| ID | Test | Expected |
|---|---|---|
| SEC-AUTH-01 | Activation with unknown public key | `401 SIGNATURE_INVALID`; audit; anomaly |
| SEC-AUTH-02 | Valid token, **no device signature** | Rejected |
| SEC-AUTH-03 | Reused/expired nonce | `409 REPLAY_DETECTED` |
| SEC-AUTH-04 | Revoked/suspended device | Rejected immediately; sessions killed |
| SEC-AUTH-05 | Incident not assigned to this ambulance | Rejected |
| SEC-AUTH-06 | Token theft (token replayed from another key) | Rejected (`cnf.jkt` mismatch) |
| SEC-ALERT-01 | Client receives alert with altered payload | Verification fails; not shown |
| SEC-ALERT-02 | `alg: none` / wrong alg / unknown `kid` | Rejected |
| SEC-ALERT-03 | Expired token (`exp`) | Rejected |
| SEC-ALERT-04 | Duplicate `jti` | Rejected |
| SEC-ALERT-05 | Alert for inactive/unknown leg | Rejected |
| SEC-ALERT-06 | Key rotation & emergency revocation (JWKS) | Clients pick up new keys; revoked `kid` rejected |
| SEC-SMS-01 | Forged frame (bad signature) | Rejected; counter not advanced |
| SEC-SMS-02 | Replay of valid frame | Rejected |
| SEC-SMS-03 | Out-of-order within 32-window | Accepted once |
| SEC-SMS-04 | Stale (> 15 min) | Marked stale; `ACTIVATION` refused |
| SEC-SMS-05 | Truncated/garbled base64url, wrong length | Rejected, no crash |
| SEC-SMS-06 | Spoofed sender with valid frame from other device | Signature identifies true device |
| SEC-SMS-07 | Forged hospital ACK from unregistered MSISDN | Rejected |
| SEC-ABUSE-01 | Presence flood / out-of-hot-cell reports | Dropped, rate-limited, counted |
| SEC-ABUSE-02 | Synthetic density spike | Clamped in `m_c`; no alert storm |
| SEC-RBAC-01 | Each role × endpoint matrix | Matches [SECURITY §3.4](SECURITY.md) |
| SEC-INJ-01 | Fuzz REST/WS/SMS inputs (Zod boundary) | No crash; consistent errors |
| SEC-AUDIT-01 | Tamper with a row | `/audit/verify` detects |
| SEC-CFG-01 | Out-of-bounds config (e.g., `L_min=10`) | Rejected |
| SEC-KILL-01 | Authority kill switch | Alerts stop; CLEAR sent; system → siren-only |
| SEC-DEPS-01 | Dependency/secret/image scans | No high severity unaddressed |

### 7.2 Privacy test pack
| ID | Test | Expected |
|---|---|---|
| PRIV-01 | After full scenario, query PostgreSQL for civilian coordinates | **None** |
| PRIV-02 | Scan Redis during run | `presence:*` keys have TTL ≤ 20 s |
| PRIV-03 | Network capture of a real device outside hot cells | **No location messages** |
| PRIV-04 | Withdraw consent → device behaviour | Reporting stops; server purges |
| PRIV-05 | `DELETE /civilians/me` | Rows and keys removed; further calls `401` |
| PRIV-06 | API contract scan | No endpoint returns an individual civilian's position/history |
| PRIV-07 | Log scan | No civilian lat/lon, tokens, or raw SMS |
| PRIV-08 | Pseudonym rotation | Daily change; no cross-incident `recipient_tag` linkage |

---

## 8. Performance, Resilience & Chaos

| Test | Method | Pass criterion |
|---|---|---|
| Tick latency under load | S13 (10 k civilians, 20 incidents) | p95 within budget *(target)* |
| Presence ingest throughput | k6/WS storm | Stable memory; TTL pruning works |
| Fan-out | Many WS clients | Bounded queue; slow-consumer eviction |
| Redis restart | Chaos | Engine recovers state or rebuilds; no crash; degrade L3 behaviour |
| OSRM unavailable | Chaos | Cached routes used; new incidents refused with clear error; fail-safe |
| Postgres slow/unavailable | Chaos | Hot path unaffected (Redis); buffered writes with bounded backlog |
| Clock skew | Device clock ±N min | Signed-message skew handling correct |
| Soak | Multi-hour sim | No leaks; stable p95 |
| Backup/restore | Drill | Restores schema/data; audit chain verifies |

---

## 9. Real-World Validation (what simulation cannot show)

The prototype **cannot** establish that AmbuPath saves time or lives. A pilot would need:

1. **Ethics & governance approval**, privacy impact assessment, clinical governance for hospital rules.
2. **Instrumented ambulances** (consented) with matched control runs (same corridors/time bands without alerts).
3. **Measures:** transit time on instrumented segments, alert delivery/latency by OS & network, driver response (observed or self-reported), alert precision/recall against actual ambulance paths, opt-out rate, annoyance/safety incidents, hospital re-transfer rate and pre-alert lead time.
4. **Calibration:** replace assumed yielding probabilities/delays and `T_base` with measured values; re-run simulation to compare.
5. **Safety monitoring:** any alert-related incident triggers review; stop rules defined in advance.
6. **Analysis plan** pre-registered; report effect sizes with uncertainty; no cherry-picking.

---

## 10. Exit Gates

| Gate | Criteria |
|---|---|
| **E1 (Phase 1)** | TRD §4.3 table reproduced; S01–S04 deterministic; property tests green |
| **E2 (Phase 3)** | Security pack SEC-AUTH/ALERT/AUDIT/CFG green |
| **E3 (Phase 4)** | E2E civilian/ambulance green; PRIV-01…08 green |
| **E4 (Phase 6)** | S07 + SEC-SMS green |
| **E5 (Phase 7)** | S05, S14 targets met; ML gate decision recorded |
| **E6 (Phase 8)** | All scenarios S01–S15 pass; load/chaos pass; accessibility audit complete; PRD §10.1 criteria satisfied |

---

## 11. Reporting Rules

- Every report header lists: git SHA, `config_version`, assumption-set id, seed(s), **provenance split**, and the banner **"Simulation results are model-conditional."**
- Metrics are reported with distributions (not just means) and per-regime breakdowns.
- Failed scenarios are kept in the report (no silent exclusion).
- Any parameter change requires re-running S01–S03, S14 and recording before/after.
