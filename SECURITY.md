# AmbuPath — Security, Privacy & Threat Model

> **Status:** Draft v1.0 · **Related:** [ARCHITECTURE](ARCHITECTURE.md) · [API](API.md) · [DATABASE](DATABASE.md) · [TRD](TRD.md) · [TESTING](TESTING.md) · [LIMITATIONS](LIMITATIONS.md)

AmbuPath can cause real-world behaviour (drivers moving over) and handles location and health data. Security therefore covers **three goals**: (1) *no one can forge or abuse alerts*, (2) *no one is tracked or exposed unnecessarily*, (3) *failure never harms an ambulance or the public*.

> **Honesty note:** the prototype implements the cryptographic and privacy mechanisms for real, but hardware attestation, government identity, and production key custody (HSM) are **STUBBED**. This document marks which controls are prototype-LIVE vs production-only.

---

## 1. Security Objectives

| ID | Objective |
|---|---|
| SO-1 | Only authenticated, authorised ambulances on a dispatcher-assigned incident can trigger public alerts |
| SO-2 | Civilian devices can verify that an alert is authentic, fresh, and not replayed |
| SO-3 | Civilian location is collected minimally, held briefly, never durably stored, and never exposed individually |
| SO-4 | Health data is minimised, access-controlled, and encrypted where free-form |
| SO-5 | SMS fallback is as hard to forge as the data path |
| SO-6 | All privileged actions are attributable and tamper-evident |
| SO-7 | Failures are fail-safe (advisory system; siren-only fallback) |

---

## 2. Assets & Trust Boundaries

| Asset | Sensitivity | Where |
|---|---|---|
| Ambulance device private keys | Critical | Device secure storage (non-extractable WebCrypto key in prototype; Secure Enclave/StrongBox in production) |
| Server alert-signing private keys | Critical | Prototype: encrypted key file/env (**not production-grade**); production: HSM/KMS |
| Staff credentials/MFA secrets | High | Argon2id hash; TOTP secret envelope-encrypted |
| Civilian presence (coordinates) | High (location) | Redis, TTL 20 s |
| Triage/health data | High (health) | PostgreSQL; free text encrypted |
| Audit log | High (integrity) | PostgreSQL hash chain |
| Hospital capacity data | Medium (integrity) | PostgreSQL |

```mermaid
flowchart LR
  subgraph TB1["Untrusted: Internet / mobile networks"]
    CIV[Civilian devices]
    ATT[Attackers]
  end
  subgraph TB2["Semi-trusted: managed ambulance terminals"]
    AMB[Ambulance terminals]
  end
  subgraph TB3["Trusted core"]
    GW[Gateway] --> CORE[Auth · Engine · Orchestrator]
    CORE --> DB[(PG / Redis)]
    CORE --> KEY[(Key store)]
  end
  subgraph TB4["External (verify, don't trust)"]
    SMSG[SMS gateway]
    PUSH[Push providers]
    FED[CAD / HIS / IdP]
  end
  CIV -->|TLS + device token| GW
  AMB -->|TLS + device-bound token + signatures| GW
  SMSG -->|HMAC webhook; frames self-authenticated by ES256| GW
  CORE -->|signed payloads| PUSH
  FED -->|mTLS/HMAC (prod)| GW
```

---

## 3. Authentication & Authorisation

### 3.1 Staff
- Password hashed with **Argon2id**; account lockout with backoff; **TOTP MFA required** (prototype); production: SSO/OIDC against government IdP and **WebAuthn/passkeys** preferred.
- **RBAC** roles ([matrix §3.4](#34-rbac-matrix)). Least privilege; no shared accounts.

### 3.2 Ambulance authentication (FR-S1) — two factors, bound together

An alert-capable session requires **who** (crew) **and** **what** (enrolled device):

1. **Enrolment (admin-approved):** terminal generates an **ES256 (P-256) keypair**, private key non-extractable. Admin submits public JWK + ambulance link; approval makes device `ACTIVE`. *Production:* attestation (Play Integrity / App Attest–class) verified at enrolment (prototype: `STUBBED`, flagged).
2. **Crew login:** password + TOTP → user session.
3. **Device challenge–response:** server issues one-time `nonce` (≤ 60 s). Device signs `nonce ‖ device_id ‖ ts` → server verifies against enrolled public key → issues **device-bound access token** (JWT ES256, 15 min, `cnf.jkt` = key thumbprint) + rotating refresh token (reuse detection).
4. **Activation (the critical act):** a separate **signed activation** (fresh nonce, incident id, leg, timestamp) is required to start public alerting ([API §3.2](API.md)). A stolen bearer token alone cannot activate without the device key.
5. **Dispatcher linkage:** activation requires an incident **assigned by a dispatcher** to that ambulance (ad-hoc crew incidents only if `policy.allow_adhoc`, flagged for review). This prevents "self-declared emergencies".
6. **Revocation:** `ADMIN` suspend/revoke → sessions killed, tokens denied via revocation list, SMS frames rejected immediately.

### 3.3 Civilian devices
- **No accounts.** Anonymous registration yields a device token and rotating pseudonym; scopes limited to presence/receipts/erase.
- Registration rate-limited; abuse (flooding) is bounded by TTL, per-device caps, and cell-level sanity checks (§6).

### 3.4 RBAC matrix

| Capability | Crew | Dispatcher | Hospital | Authority Sup. | Admin | Auditor |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Start duty session | ✔ | | | | | |
| Signed activation | ✔ | | | | | |
| Create/assign incident | adhoc* | ✔ | | | | |
| Enter triage | ✔ | relay | | | | |
| View hospital recs | ✔ | ✔ | | ✔ | | |
| Update own hospital resources | | | ✔ | | | |
| Ack pre-alert | | | ✔ | | | |
| Live ambulance map | own | ✔ | | ✔ | ✔ | |
| Aggregate alert stats | | | | ✔ | ✔ | ✔ |
| Individual civilian data | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Enrol/approve/revoke devices | | | | request | ✔ | |
| Change corridor config | | | | view | ✔ | view |
| Audit log & verify | | | | | ✔ | ✔ |
| Run simulations | | | | ✔ | ✔ | |

*if policy permits. **No role can query an individual civilian's location — by design, not just by policy.**

---

## 4. Cryptographic Design

| Purpose | Mechanism |
|---|---|
| Transport | TLS 1.3; HSTS; secure WebSocket (WSS) |
| Signatures (devices, alerts, directives, SMS frames) | **ECDSA P-256 / SHA-256 (ES256)**; raw 64-byte (r‖s) in SMS frames, JWS elsewhere |
| Tokens | JWT (ES256) via `jose`; short lifetime; `cnf.jkt` device binding for ambulance tokens |
| Password hashing | Argon2id (memory-hard; tuned parameters) |
| At-rest (free text, MFA secrets, push endpoints, MSISDNs) | AES-256-GCM application-level envelope encryption; key-encryption key in KMS (prototype: env-held, **flagged**) |
| Audit | SHA-256 hash chain: `hash_n = SHA256(hash_{n-1} ‖ canonical(row_n))` |
| Pseudonyms | `HMAC-SHA256(epoch_secret, seed‖day)` rotating daily; `recipient_tag` truncated HMAC bound to the incident leg |
| Webhook auth | HMAC-SHA256 over `timestamp.body` with shared secret; ±5 min window |

**Why ES256 (not Ed25519):** hardware-backed key stores on mainstream phones support P-256; WebCrypto support is universal. Signature size (64 B) fits the SMS budget.

**Key management & rotation**
- Alert-signing keys carry `kid`, validity window, and status (`ACTIVE/RETIRING/RETIRED/COMPROMISED`). Overlap on rotation; `/alert-keys` publishes JWKS.
- **Client pinning:** apps ship a **root verification key**; the JWKS is itself signed by the root, so a compromised network/CDN cannot substitute keys. Emergency revocation = new signed JWKS marking `COMPROMISED`.
- Production: private keys in HSM/KMS; dual control for root operations. **Prototype key custody is explicitly insecure-for-production.**

---

## 5. Threat Model (STRIDE)

Likelihood/impact are qualitative judgements (L/M/H), not measured values.

| ID | Threat | STRIDE | Likelihood | Impact | Mitigations | Residual |
|---|---|---|:-:|:-:|---|---|
| T1 | **Fake ambulance** triggers alerts to cause traffic disruption or road blocking | S | M | H | Device-bound keys, MFA crew, dispatcher-assigned incident, signed activation, revocation, anomaly detection, audit | Stolen *and unlocked* genuine device + valid crew credentials |
| T2 | **Forged alert injection** (MITM/rogue broker/spoofed push) | S/T | M | H | ES256-signed alert tokens, key pinning, `exp`, `jti` replay cache, localised render from `msg_key` | Compromised signing key (HSM, rotation, revocation) |
| T3 | **Replay** of captured activation/SMS/alert | R/S | M | M | One-time nonces, counters + 32-window, timestamp skew limits, `jti` | Clock manipulation on a compromised device |
| T4 | **SMS spoofing** (sender ID forging, fake frames) | S | M | H | Message-level ES256 signature independent of sender ID; anti-replay; MSISDN hash binding (secondary) | Hospital ACK replies are weaker (code + number) — flagged |
| T5 | **GPS spoofing** by ambulance device to misdirect alerts | T | L–M | M | Plausibility checks (speed/teleport), map-matching residuals, route adherence, anomaly flag; dispatcher visibility | Sophisticated spoofing on compromised device |
| T6 | **Civilian presence flooding / Sybil** to exhaust resources or fake traffic density | D | M | M | Rate limits, per-device caps, hot-cell gating (reports outside hot cells ignored), TTL, density sanity bounds, congestion multiplier clamped | Large botnet — bounded impact (advisory alerts only) |
| T7 | **Location inference / tracking** of civilians | I | M | H | HCPP (no upload outside hot cells), Redis-only TTL 20 s, daily pseudonym rotation, de-identified alert events, no individual-query API, coarse gh5 subscription | Broker sees ~5 km cell; server sees precise position during hot-cell presence |
| T8 | **Insider misuse** (dispatcher/admin snooping, abusing activation) | E/I | M | H | RBAC, no civilian-query surface, hash-chained audit, dual-control for key/config changes, anomaly review | Collusion |
| T9 | **Health-data exposure** | I | L–M | H | Minimal payloads, no direct identifiers by default, encrypted free text, hospital-scoped access, retention limits | Over-sharing by users in free text |
| T10 | **Alert-induced accidents** (panic, unsafe manoeuvres, running signals) | — | M | H | Advisory wording, "follow traffic rules", voice-first hands-free, early A1 calm notice, direction-specific guidance, no instructions to break laws | Human behaviour (see [LIMITATIONS](LIMITATIONS.md)) |
| T11 | **Alert fatigue / DoS by spam** | D | M | M | Idempotency, cooldown, rate caps, convoy collapse, withdraw/CLEAR | Over-notification in dense areas — tune via simulation |
| T12 | **Token theft** | S | M | M | Short-lived, device-bound (`cnf.jkt`), refresh rotation + reuse detection | Malware on device |
| T13 | **Audit tampering** | T/R | L | H | Hash chain, DB role separation, periodic external anchoring (production), `/audit/verify` | DBA with full access (anchoring) |
| T14 | **Supply-chain compromise** | T | L–M | H | Lockfiles, `pnpm audit`/SCA in CI, minimal dependencies, SBOM, pinned base images, signed releases (prod) | Zero-days |
| T15 | **Config tampering** (corridor params set to harm) | T | L | M | ADMIN-only, versioned, audited, bounds-checked (`L_min ≥ 100`, `L_max_ext ≤ 600`) | Admin compromise |
| T16 | **Push provider/webhook abuse** | S | L–M | M | HMAC + timestamp + IP allowlist; provider tokens in secrets store | Provider breach |
| T17 | **Prototype-specific:** seed/demo credentials left enabled | E | M | M | Demo accounts only in `dev` profile; startup refuses `SIMULATED` seeds in `prod` profile | Operator error |

---

## 6. Abuse-Resistance Controls (summary)

- **Server never trusts client claims of "inside hot cell":** presence outside the current hot set is dropped and counted (`presence.rejected_out_of_hot`).
- **Per-device and per-cell caps** on presence rate; anomalous density (e.g., > N devices in one gh7 cell) is clamped for statistics and congestion calculation.
- **Alert caps:** per-user/hour limit; per-incident total cap with supervisor alert if exceeded.
- **Input validation:** Zod schemas on every REST/WS/SMS-decoded structure; size limits; strict coordinates bounds; JSON depth limits.
- **Fuzz/negative tests:** malformed frames, truncated base64url, oversized payloads ([TESTING §7](TESTING.md)).

---

## 7. Privacy Design (privacy-first, concretely)

### 7.1 Principles → mechanisms
| Principle | Mechanism |
|---|---|
| **Data minimisation** | HCPP: no reporting outside hot cells; no accounts, no phone numbers, no contacts |
| **Purpose limitation** | Location used only to decide alerts for an active emergency; **not** for enforcement, analytics on individuals, advertising |
| **Storage limitation** | Presence TTL 20 s in Redis; alert events de-identified; positions of ambulances (not civilians) retained 30 d (proposed) |
| **Transparency & control** | Privacy centre: what is shared, pause, erase; consent record with policy version |
| **Unlinkability** | Daily-rotating pseudonym; per-incident `recipient_tag`; no cross-incident join key |
| **Security** | See §3–§6 |
| **No individual access** | No API or UI exposes a single civilian's position or history |

### 7.2 Consent flow
1. First run explains: *what* (location only while an ambulance route is near), *why*, *who sees it* (nobody individually), *how long* (seconds), *how to stop*.
2. Scopes toggled separately: `ALERTS`, `HOT_CELL_LOCATION`, `VOICE`.
3. Withdrawal is immediate; device stops reporting and server purges keys.
4. OS location permission remains the user's ultimate control.

### 7.3 Regulatory alignment (India-first assumption A-1; verify with counsel)
- **DPDP Act, 2023** (and its rules): notice & consent, purpose limitation, data-principal rights (access/erasure), security safeguards, breach notification. Confirm current rule status and obligations before any pilot.
- **Health data:** triage payloads are sensitive; align with national digital-health data practices (e.g., ABDM consent/data-exchange norms) in production; software may be subject to **medical-device software** regulation → regulatory review needed.
- **Telecom/SMS:** commercial SMS requires registered senders/templates (DLT) — relevant to production only.
- **Other regions:** GDPR/HIPAA-style obligations differ; region packs are configuration + legal review.
- This is engineering guidance, **not legal advice**.

### 7.4 Privacy tests (see [TESTING](TESTING.md))
- After any run, query PostgreSQL for civilian coordinates → **must find none**.
- Redis scan confirms all `presence:*` keys expire ≤ 20 s after last update.
- API contract test: no endpoint returns per-civilian locations.
- Logs scanned for lat/lon patterns in civilian contexts → none.

---

## 8. Secure SMS Fallback (SO-5)

| Risk | Control |
|---|---|
| Spoofed sender | **Message-level ES256 signature** verified against enrolled device key; sender number is only a secondary signal |
| Replay / reordering | Strict counter + 32-wide sliding window; timestamp skew ≤ 15 min (stale flagged); `ACTIVATION` requires fresh (≤ 120 s) frames |
| Forged activation | Requires enrolled key + open crew session + dispatcher-assigned incident |
| Gateway compromise | Gateway can drop/delay but **cannot forge** frames (no private key); webhook HMAC protects the gateway→server hop |
| Cost/flood abuse | Per-device SMS rate cap; per-gateway quotas |
| Confidentiality | Frames are **authenticated, not encrypted** (fits 160 chars): position/status are exposed to the carrier. Documented trade-off; triage codes are coarse |
| Hospital ACK weakness | Registered MSISDN + code; flagged "SMS-acknowledged"; production: signed or app-based ack |

---

## 9. Logging, Monitoring, Incident Response

- **Logs:** structured, no civilian coordinates, no tokens, no raw SMS (hash only). Correlation IDs.
- **Alerts on:** repeated signature failures, replay detections, activation outside geofence/behaviour norms, mass presence rejections, audit-chain verification failures, config changes.
- **Audit events (minimum):** login/MFA outcomes, device enrol/approve/revoke, session start/end, activation (success/failure), config changes, key rotation, hospital selection/ack, role changes, exports.
- **IR playbooks (documented, tabletop-tested in Phase 8):** compromised ambulance device (revoke + rotate), signing-key compromise (JWKS revoke + client refresh), data exposure (notify per law), insider abuse (freeze + audit review).
- **Kill switch:** authority can globally disable public alerting instantly (system falls to siren-only).

---

## 10. Secure Development Lifecycle

- Threat-model review at each phase gate; security acceptance criteria in [IMPLEMENTATION](IMPLEMENTATION.md).
- Static analysis, dependency audit, secret scanning, container image scanning in CI.
- Mandatory code review for crypto, auth, and privacy-touching modules; **no custom cryptographic primitives** (use WebCrypto/Node `crypto`/`jose`).
- Test vectors for frame encoding and signatures; property tests for replay window.
- Penetration test before any pilot (not part of prototype acceptance).

---

## 11. Prototype vs Production Security Matrix

| Control | Prototype | Production |
|---|---|---|
| Device-bound ES256 keys, challenge–response | **LIVE** | + hardware-backed storage, attestation |
| Device attestation | **STUBBED** | Play Integrity / App Attest–class |
| Crew MFA | **LIVE** (TOTP) | Government SSO + WebAuthn |
| Signed alerts, client verification | **LIVE** | + HSM-held keys, signed JWKS, pinned root |
| Alert-signing key custody | File/env (**not secure for prod**) | HSM/KMS, dual control |
| SMS frame auth + anti-replay | **LIVE** | Same + aggregator hardening |
| SMS gateway | **SIMULATED** | Licensed aggregator |
| Audit hash chain | **LIVE** | + external anchoring |
| TLS | Local/dev certs | Managed certs, HSTS, WAF |
| Pen test / compliance review | Not done | **Required before pilot** |
