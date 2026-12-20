# AmbuPath — Limitations, Risks & Real-World Feasibility

> **Status:** Draft v1.0 · **Related:** [PRD](PRD.md) · [TRD](TRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [SECURITY](SECURITY.md) · [TESTING](TESTING.md) · [IMPLEMENTATION](IMPLEMENTATION.md)

This document states plainly what AmbuPath **can**, **cannot** and **cannot yet** do. It exists so that stakeholders do not mistake a simulation-backed prototype for a proven emergency service.

---

## 1. Overall Feasibility Verdict

| Question | Verdict |
|---|---|
| Can a **working, secure, simulation-backed prototype** be built software-only? | **Yes.** Every algorithm, protocol and UI in this set is implementable with commodity technology. |
| Can it demonstrate the **5-minute advance alert** and **200–300 m corridor**? | **Yes — as a layered design** (A1 window at ≈ 5 min, A2 corridor at 200–300 m+). The two numbers cannot describe the same distance except at ≈ 3.6 km/h ([TRD §4.1](TRD.md)). |
| Would it **reduce ambulance transit time or save lives** in the real world? | **Unknown.** Plausible mechanism, **no evidence yet**. Depends on adoption, alert delivery reliability, and driver behaviour. Requires a pilot. |
| Is it **ready for production emergency use**? | **No.** Production requires native apps, real integrations, security hardening, regulatory/clinical review ([§9](#9-gap-to-production)). |

---

## 2. Alert-Logic Limitations (core concept)

| # | Limitation | Detail / consequence | Mitigation in design |
|---|---|---|---|
| L-1 | **5 min ≠ 300 m** | At 40 km/h the ambulance is ≈ 3.3 km away at T−5 min. A 200–300 m zone can't be the 5-minute zone. | Layered A1/A2: window **at** 5 min, corridor **ahead of** ambulance |
| L-2 | **A2 warning is short at speed** | 300 m ≈ 18 s at 60 km/h, 13.5 s at 80 km/h | Extended band ≤ 500 m above ≈ 43 km/h; A1 carries the "advance" burden |
| L-3 | **Latency matters for A2, not A1** | Push can take seconds or more; A2 with ~20 s margin tolerates little | A2 relies on live WS; A1 on push; server budget < 500 ms; A2 suspended if data stale |
| L-4 | **"≈ 5 minutes" is approximate** | Window length `L` gives ± `T_base/2` ≈ ± 12.5 s at design speeds; wider at crawl; ETA error grows with horizon (traffic, junctions, signals, yielding) | ETA bucket text; catch-up rule; withdraw/CLEAR |
| L-5 | **Early alerts can produce false positives** | Route forks, diversions, hospital change → users alerted then not reached | Probabilistic branch weighting, `θ_alert/θ_withdraw`, CLEAR messages; residual false-alert rate measured in S05 |
| L-6 | **Alert fatigue / habituation** | Over-notifying reduces trust and compliance | Caps, cooldown, convoy collapse, precise corridors, calm A1 |
| L-7 | **Behavioural uncertainty** | Drivers may panic, brake abruptly, run signals, ignore alerts, or be unable to move in gridlock. Alerts could *cause* incidents | Advisory wording, "follow traffic rules", direction-specific guidance, early calm notice, no illegal instructions; needs human-factors study |
| L-8 | **Congestion can make "making way" physically impossible** | Notice doesn't create space | Longer lead helps; limited by physics and road design |
| L-9 | **Opposite/parallel roads** | Oncoming and parallel carriageway users may be mis-targeted at close range | Direction classification, divided-road handling, accuracy gating (data-dependent) |
| L-10 | **Interaction with signals** | AmbuPath does not alter signals; vehicles stopped at red lights may be unable to clear | Messages instruct "stop safely at junction" for cross-traffic; no signal pre-emption (out of scope) |
| L-11 | **Single-ambulance model strongest** | Convoys/multiple ambulances increase complexity | Collapse/priority rules; S11; limited validation |

---

## 3. Technical Constraints

### 3.1 Location accuracy & sensing
- Phone GPS is typically good in the open but **degrades in urban canyons, tunnels, flyovers and underpasses**; vertical separation (flyover vs underpass) is hard to resolve in 2D. Impact: wrong-road alerts or missed users. Mitigation: accuracy gating, map-matching, A1-only for poor fixes — *residual risk remains*.
- Heading is unreliable at low speed → ambiguous direction → A1 only.
- Phone-in-pocket vs mounted phone, passengers' phones, pedestrians/two-wheelers/buses: **the system cannot tell whether a device is in a car, bus, bike or being carried by a pedestrian** (speed heuristics only).

### 3.2 Mobile platform limits (the biggest prototype gap)
| Area | PWA prototype | Production (native) |
|---|---|---|
| Background location | Not reliable; effectively **foreground-only** | Possible with OS permissions, battery cost, strict store policies |
| Background voice (TTS) | Foreground only; may be blocked by autoplay policies | Native TTS with audio focus/ducking |
| Push priority | Web Push urgency best-effort; iOS web push has constraints | FCM high-priority / APNs time-sensitive; **iOS Critical Alerts need an Apple entitlement** (limited approval) |
| Screen locked / app killed | Alerts may be delayed or silent | Better but not guaranteed (battery optimisers, OEM restrictions) |
| Hands-free enforcement | None | CarPlay/Android Auto integration (production consideration) |
| Distraction/regulation | Shown while driving | Must align with local road-safety law and platform driving-UX rules |

**Consequence:** the prototype can demonstrate the *experience* with foregrounded devices and the simulator; it cannot honestly claim background reliability.

### 3.3 Connectivity & infrastructure
- Mobile data and push delivery are **best-effort**; no guarantee of timeliness.
- **SMS fallback constraints:** latency of seconds to minutes and potential loss/reorder; **frames are authenticated, not encrypted**; SMS only helps the **ambulance → server** (and server → hospital) path. **Civilians receive no SMS** (we hold no numbers), so degraded-mode benefit to civilians is limited to A1 push, which itself needs data.
- Programmatic SMS sending is feasible on **managed Android** terminals; **iOS cannot silently send SMS**; Play Store policy restricts SMS permissions → managed distribution.
- Area-wide alerts independent of data (cell broadcast) require telecom integration — **out of scope**.
- **Dead reckoning** drifts; A2 is deliberately suspended in degraded mode.

### 3.4 Geospatial & routing
- **OSM quality varies:** missing/incorrect attributes (lanes, turn restrictions, one-way, divided roads) cause errors; Indian regions have uneven coverage.
- **OSRM has no native live traffic**; ETA depends on our traffic model (simulated in prototype). Real accuracy needs licensed traffic feeds.
- **Ambulance route is not always the planned route** (crew knowledge, blockages, instructions); probabilistic weighting mitigates but cannot remove.
- Geohash cells distort with latitude and have boundary artefacts; handled via neighbour expansion, abstraction for H3 migration.

### 3.5 Scale & performance
- Targets (10 k simulated civilians, 20 incidents on one node) are **design goals unvalidated** until Phase 8. City-scale (hundreds of thousands of devices) needs sharding, regional deployments and capacity engineering not covered by the prototype.
- WebSocket scale, battery drain from frequent location reporting (1 Hz in `IMMINENT` tier), and cellular data costs are real; HCPP bounds them but production measurement is required.

### 3.6 AI/ML
- Prototype "AI" = probabilistic route weighting + optional ML ETA corrector **trained on simulated data**. It has **no demonstrated real-world accuracy** and must not be marketed as such. ML enablement is gated on simulator evidence only.

---

## 4. Adoption & Network-Effect Limits

| Limitation | Impact |
|---|---|
| **Value ∝ adoption.** Only drivers running the app with Drive Mode on are reachable. | At low penetration, most drivers on the corridor never get an alert; benefit may be negligible. |
| **Cold-start problem** | Early deployments have sparse participation; benefit is uneven (higher on commuter corridors). |
| **Presence is needed to target** | HCPP requires opt-in location sharing; privacy-protective users reduce coverage. |
| **Two-wheelers, buses, pedestrians, cars without phones/apps** | Not reached. |
| **Trust & acceptance** | False alerts or perceived surveillance can end adoption. |

**Implication:** adoption strategy (integration with popular navigation/vehicle platforms, public-awareness campaigns) is a *product* risk beyond this software scope. We make **no** adoption-rate assumption in this documentation; simulations sweep opt-in rates as a parameter.

---

## 5. Safety, Legal, Regulatory & Ethical Risks

| Risk | Notes | Required action |
|---|---|---|
| **Road-safety liability** | Alerts could contribute to accidents or be cited in disputes | Legal review; clear advisory disclaimers; human-factors testing; incident-review process |
| **Driver-distraction regulation** | Interactive alerts while driving may be restricted | Voice-first, minimal text, platform driving modes; legal check per jurisdiction |
| **Medical-device software** | Hospital recommendation influencing care may be regulated | Regulatory classification; clinical validation; keep strictly "decision support, crew decides" |
| **Clinical validity** | Capability mapping and weights are **illustrative** | Clinical governance sign-off before pilot |
| **Data protection (DPDP/GDPR-like)** | Location & health data | DPIA/PIA, consent management, data-principal rights, breach procedures ([SECURITY §7](SECURITY.md)); legal counsel |
| **Telecom regulation** | SMS templates/sender registration; cell broadcast | Aggregator & regulator engagement |
| **Misuse (stalking via alerts, activation abuse)** | Insider/false-ambulance risk | RBAC, device-bound activation, audit, kill switch ([SECURITY](SECURITY.md)) |
| **Equity** | Alerts reach app users only; may favour affluent corridors | Monitor coverage; combine with non-app channels over time |
| **Government/EMS ownership** | Trust root & registry must be operated by an accountable authority | Governance model in pilot agreement |
| **Emergency-number/CAD integration** | Official dispatch remains primary | AmbuPath augments, never replaces |

---

## 6. Prototype vs Production Boundary

| Capability | Prototype | Needed for production |
|---|---|---|
| Corridor logic, HCPP, matcher, crypto, audit | **Real** | Hardening, scaling, formal review |
| Road network/routing | **Real OSM + OSRM** | Traffic data, map curation |
| Traffic conditions | **Simulated** | Live traffic provider |
| Civilian devices | Few **real PWA** devices + **simulated** fleet | Native apps at scale |
| Push | Web Push **live**; FCM/APNs **stub** | FCM/APNs, critical-alert entitlement |
| Voice | Web Speech (foreground) | Native TTS + audio focus |
| Ambulance auth | Real keys; **attestation stubbed** | Hardware-backed keys + attestation + government SSO |
| SMS | Frame protocol real; gateway **simulated** | Licensed aggregator; managed Android terminals |
| Hospital data | **Simulated** seed + manual updates | HIS/health-exchange integration |
| Dispatch/CAD | **Stubbed** (in-app console) | Official CAD integration |
| Key custody | File/env (**insecure for prod**) | HSM/KMS |
| Benefit evidence | **Model-conditional simulation** | Pilot measurement |

---

## 7. Simulation Validity Caveats

1. **Assumption-driven:** yielding probability, response delay, opt-in rate and `T_base` have **no empirical basis** here; results can flip with assumptions.
2. **Simplified driver model** (IDM-like); real behaviour (lane discipline, blocking, panic) is richer and region-specific.
3. **Traffic is synthetic**; no calibration against real data.
4. **Simulator ≠ reality for networks:** latency/loss distributions are parameters, not measurements.
5. **Therefore:** reports carry "model-conditional" watermarks; sensitivity sweeps are mandatory; the prototype makes **no claim** of minutes saved or lives saved.

---

## 8. Risk Register

Likelihood (L) / Impact (I): Low, Medium, High — qualitative judgements.

| ID | Risk | L | I | Mitigation | Owner (suggested) |
|---|---|:-:|:-:|---|---|
| R1 | Real-world benefit negligible due to low adoption | H | H | Adoption strategy; integration partnerships; pilot to measure | Product |
| R2 | PWA limits mislead stakeholders about reliability | H | M | In-app/limitations notices; demo script honesty; native roadmap | Product/Eng |
| R3 | Alerts cause unsafe driver behaviour | M | H | Advisory language, human-factors tests, kill switch, incident review | Safety/Product |
| R4 | False/forged alerts erode trust | M | H | Cryptographic auth, audit, revocation, anomaly detection | Security |
| R5 | Privacy incident (location exposure) | L–M | H | HCPP, no durable civilian coordinates, reviews, DPIA | Security/Legal |
| R6 | Hospital data stale → wrong recommendation | H | M | Freshness scoring/warnings; crew confirmation; HIS integration later | Product/Clinical |
| R7 | OSM/ETA errors → mistimed/mis-targeted alerts | M | M | Map QA, ETA-error monitoring, conservative thresholds | Eng |
| R8 | iOS/Android background restrictions | H | H | Native apps; OS-compliant designs; realistic expectations | Mobile |
| R9 | SMS fallback delayed/lost/unavailable | M | M | Treat as best-effort; widen A1; dead reckoning; siren-only fail-safe | Eng |
| R10 | Regulatory classification surprises | M | H | Early legal/regulatory engagement | Legal |
| R11 | Alert fatigue → opt-outs | M | M | Caps, precision tuning, feedback loop | Product |
| R12 | Insider abuse | L–M | H | RBAC, no individual civilian query, audit, dual control | Security |
| R13 | Scope/complexity overrun (3D polish) | M | M | Core-first, quality tiers, phase gates | PM |
| R14 | Key compromise | L | H | HSM, rotation, JWKS revocation, IR playbook | Security |
| R15 | Simulator results over-interpreted | M | M | Watermarks, assumption disclosure, sensitivity bands | Product/QA |

---

## 9. Gap to Production

Before any real emergency use (Phase 9, not committed): native apps; managed ambulance terminals; real SMS aggregator; FCM/APNs; HSM/KMS; government IdP/SSO; CAD & HIS integrations; DPIA, security assessment and pen test; clinical governance & medical-device assessment; legal review (road safety, data protection, telecom); human-factors study; pilot protocol with predefined KPIs and stop rules ([TESTING §9](TESTING.md)); operations (SRE, 24×7 support, incident response).

---

## 10. What This Project Will *Not* Claim

- No claim of minutes saved, lives saved, or accident reduction.
- No claim of background-alert reliability on iOS/Android from the PWA.
- No claim that hospital recommendations are clinically validated.
- No claim of coverage beyond participating app users.
- No claim that simulated metrics predict field performance.
