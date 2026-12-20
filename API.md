# AmbuPath — API & Protocol Specification

> **Status:** Draft v1.0 · **Related:** [ARCHITECTURE](ARCHITECTURE.md) · [TRD](TRD.md) · [DATABASE](DATABASE.md) · [SECURITY](SECURITY.md)

Surfaces: **REST** (`/api/v1`), **WebSocket** (`/ws/v1`), **SMS frames** (§6), **Webhooks** (§7), **Integration adapters** (§8). Schemas are defined once in `packages/protocol` (Zod) and exported as OpenAPI for REST.

---

## 1. Conventions

| Item | Rule |
|---|---|
| Transport | HTTPS (TLS 1.3) / WSS. Prototype dev may use local TLS or loopback. |
| Format | JSON, UTF-8. Timestamps ISO-8601 UTC. IDs are UUIDs unless noted. |
| Auth | `Authorization: Bearer <access_token>` (ES256 JWT). Ambulance tokens are **device-bound** (`cnf.jkt` thumbprint). |
| Versioning | URI major version (`/v1`); additive changes only within a major. |
| Provenance | Every resource/message includes `"provenance": "LIVE" \| "SIMULATED" \| "STUBBED"`. |
| Errors | RFC 9457-style: `{ "type", "title", "status", "code", "detail", "traceId" }` |
| Idempotency | `Idempotency-Key` header on POSTs that create state; WS messages carry `id`. |
| Rate limits | Per subject/IP; `429` with `Retry-After`. |
| Roles | `AMBULANCE_CREW`, `DISPATCHER`, `HOSPITAL_STAFF`, `AUTHORITY_SUPERVISOR`, `ADMIN`, `AUDITOR`, plus `CIVILIAN_DEVICE` (anonymous, pseudonymous). |
| Privacy | No endpoint returns an individual civilian's location. Aggregates only. |

**Common error codes:** `AUTH_REQUIRED`, `FORBIDDEN`, `VALIDATION_FAILED`, `NOT_FOUND`, `CONFLICT`, `SIGNATURE_INVALID`, `REPLAY_DETECTED`, `DEVICE_REVOKED`, `SESSION_INVALID`, `INCIDENT_STATE_INVALID`, `RATE_LIMITED`, `STALE_DATA`.

---

## 2. Authentication & Device Trust

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/auth/crew/login` | public | Email + password → `mfa_required` + `mfa_ticket` |
| POST | `/auth/mfa/verify` | public (ticket) | TOTP → user session token (no device binding yet) |
| POST | `/auth/device/challenge` | crew | Returns `nonce`, `exp` (≤ 60 s) |
| POST | `/auth/device/token` | crew | Body: `{ device_id, nonce, signature }` (ES256 over `nonce‖device_id‖ts`) → **device-bound access token** (15 min) + refresh token |
| POST | `/auth/refresh` | any | Rotate tokens (refresh rotation, reuse detection) |
| POST | `/auth/logout` | any | End session / duty |
| POST | `/auth/staff/login` | dispatcher/hospital/authority/admin/auditor | Password + MFA (prototype TOTP; production SSO) |

**Device enrolment**

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/devices/enroll` | `ADMIN` / `AUTHORITY_SUPERVISOR` | Register ambulance terminal: `{ ambulance_id, public_key_jwk, attestation? }` → `PENDING` |
| POST | `/devices/{id}/approve` | `ADMIN` | → `ACTIVE`; assigns `short_id` (uint32) |
| POST | `/devices/{id}/suspend` · `/revoke` | `ADMIN` | Immediate; kills sessions; blocks SMS frames |
| POST | `/devices/{id}/rotate-key` | `ADMIN` | New JWK; old key retired with overlap window |

---

## 3. REST Endpoints

### 3.1 Ambulances & Crew sessions
| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/ambulances` | dispatcher, authority, admin | List with status (`AVAILABLE/BUSY/DEGRADED/OFFLINE`), last-seen, provenance |
| POST | `/ambulances` | admin | Create |
| GET | `/ambulances/{id}` | dispatcher+ | Detail |
| POST | `/crew-sessions` | crew (device token) | Start duty session |
| DELETE | `/crew-sessions/current` | crew | End duty |

### 3.2 Incidents
| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/incidents` | dispatcher | Create `{ complaint?, scene:{lat,lon}, address? }` |
| GET | `/incidents` · `/incidents/{id}` | dispatcher, authority, crew (own) | List / detail (+ legs, status) |
| POST | `/incidents/{id}/assign` | dispatcher | `{ ambulance_id }` |
| POST | `/sim/alert-ahead` | ADMIN or SIM_OPERATOR, nonproduction simulations enabled | Use `{"action":"preview","position":"approach","inactive":[]}` for the map. Change `action` to `alert` for simulated results, `position` to `past` to cross the junction, and pass driver letters A–G in `inactive` to disable Driver Mode. Returns `SIMULATED` route, ambulance progress, extent, drivers, individual alerts or exclusion reasons, and `received`. No phone delivery. |
| POST | `/incidents/{id}/activate` | crew (device token) | **Signed activation** (below) |
| POST | `/incidents/{id}/alert-ahead` | activating crew terminal | Body `{ "leg": "<approved leg UUID>" }`. Returns `{ "notified": 2, "unconfirmed": 1 }` for two distinct confirmed displays and one unconfirmed send in this example. No client-supplied recipients or coordinates. |
| POST | `/incidents/{id}/status` | crew | `ON_SCENE`, `TRANSPORTING`, `AT_HOSPITAL`, etc. (state-machine checked) |
| POST | `/incidents/{id}/cancel` | dispatcher | Cancels, emits CLEAR |
| POST | `/incidents/adhoc` | crew | If `policy.allow_adhoc`; flagged for review |
| GET | `/incidents/{id}/corridor` | dispatcher, authority | Current corridor geometry, window `W_A1`, `L`, regime, degraded flag — **no civilian identities** |

**Signed activation request**
```http
POST /api/v1/incidents/{id}/activate
Authorization: Bearer <device-bound token>
Idempotency-Key: 7d1c…

{
  "leg": "TO_SCENE",
  "challenge_nonce": "q3Xk…",            // from POST /auth/device/challenge
  "client_ts": "2026-12-19T15:56:02Z",
  "signature": "base64url(ES256 over canonical(incident_id|leg|nonce|client_ts|device_id))"
}
```
Server verifies: token valid & device `ACTIVE`; open crew session; incident assigned to this ambulance; nonce unused (Redis) & fresh; `client_ts` skew ≤ ±60 s; signature over canonical string with the enrolled public key. Success → `incident_legs.emergency_mode_at`, actor started, audit `EMERGENCY_ACTIVATED`.

### 3.3 Triage & Hospitals
| Method | Path | Role | Purpose |
|---|---|---|---|
| PUT | `/incidents/{id}/triage` | crew, dispatcher (relay) | Triage payload |
| GET | `/incidents/{id}/hospital-recommendations` | crew, dispatcher | Ranked list + excluded + reasons |
| POST | `/incidents/{id}/destination` | crew | `{ hospital_id, recommendation_id }` → creates pre-alert, starts leg `TO_HOSPITAL` (after activation) |
| GET | `/hospitals` · `/hospitals/{id}` | dispatcher, crew, authority, hospital (own) | Profile, capabilities, resources (+ `updated_at`, provenance) |
| PUT | `/hospitals/{id}/resources` | hospital staff (own) | `{ ED_BAYS:{available,total}, … }` |
| PUT | `/hospitals/{id}/diversion` | hospital staff (own) | `{ TRAUMA: true }` |
| GET | `/hospitals/{id}/incoming` | hospital staff (own) | Pre-alerts with live ETA |
| POST | `/hospital-notifications/{id}/ack` | hospital staff | `{ status: "ACCEPTED" \| "DECLINED", reason? }` (accepts `hospital_notifications.id` or incident ID for compatibility) |

**Triage payload**
```json
{
  "triage_category": "IMMEDIATE",
  "complaint": "STROKE",
  "age_band": "ELDERLY",
  "sex": "F",
  "vitals": { "hr": 96, "sbp": 188, "rr": 18, "spo2": 95, "gcs": 13 },
  "flags": ["STROKE_TEAM"],
  "notes": "optional free text (encrypted at rest)"
}
```

**Recommendation response (excerpt)**
```json
{
  "recommendation_id": "…", "algo_version": "matcher-1.0", "config_version": 3,
  "ranked": [{
    "hospital_id": "…", "name": "City General (demo)", "provenance": "SIMULATED",
    "eta_seconds": 540, "score": 0.81,
    "components": { "eta": 0.56, "capacity": 0.9, "preferred": 1.0, "freshness": 1.0 },
    "reasons": ["Has ED, CT, STROKE_UNIT", "ED_BAYS available: 3/10"],
    "warnings": []
  }],
  "excluded": [{ "hospital_id": "…", "reason": "Missing STROKE_UNIT" }],
  "disclaimer": "Decision support only — crew/medical control decides."
}
```

### 3.4 Civilians (anonymous, privacy-first)
| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/civilians/register` | public (rate-limited) | `{ platform, locale, consent:{policy_version,scopes} }` → `device_token`, `pseudonym_epoch` |
| PUT | `/civilians/me/consent` | civilian | Update/withdraw scopes |
| POST | `/civilians/me/push-subscription` | civilian | Web Push subscription (stored encrypted) |
| GET | `/civilians/me/data` | civilian | Everything held about this device (registration, consent, stats) |
| DELETE | `/civilians/me` | civilian | Full erase (DB rows + Redis keys) |
| GET | `/alert-keys` | public | JWKS of **active alert-signing public keys** (for client pinning/rotation) |

### 3.5 Authority & Audit
| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/dashboard/overview` | authority, dispatcher, admin | Active incidents, ambulances, hospital load |
| GET | `/dashboard/alert-stats` | authority, admin | **Aggregate** counts by stage/channel/provenance, delivery latency percentiles |
| GET | `/dashboard/health` | authority, admin | Degradation level, SMS-mode ambulances, queue depth, tick timings |
| GET | `/audit` | auditor, admin | Filterable audit entries |
| GET | `/audit/verify` | auditor, admin | Recompute and verify hash chain |
| GET/PUT | `/config/corridor` | admin (PUT) / authority (GET) | Versioned parameters from [TRD §4.2](TRD.md) |
| GET | `/anomalies` | authority, admin | Flags (e.g., emergency mode with implausible movement) |

### 3.6 Simulation
| Method | Path | Role | Purpose |
|---|---|---|---|
| GET/POST | `/sim/scenarios` | admin, authority | List / create scenarios |
| POST | `/sim/runs` | admin | `{ scenario_id, seed, mode: "AMBUPATH"\|"BASELINE", assumptions }` |
| POST | `/sim/runs/{id}/control` | admin | `pause`, `resume`, `speed: 1\|2\|5\|10` |
| POST | `/sim/runs/{id}/inject` | admin | Faults: `ambulance_link_down`, `civilian_dropout`, `gps_noise`, `gateway_delay`, `hospital_diversion`, `fake_ambulance_attempt`, `replay_attack` |
| GET | `/sim/runs/{id}/metrics` | admin, authority | Metrics (labelled model-conditional) |
| GET | `/sim/runs/{id}/replay` | admin | Event log stream for deterministic replay |

### 3.7 System
| Method | Path | Purpose |
|---|---|---|
| GET | `/health` · `/ready` | Liveness / readiness |
| GET | `/metrics` | Prometheus (internal network only) |
| GET | `/provenance` | Which subsystems are LIVE / SIMULATED / STUBBED right now |

---

## 4. WebSocket Protocol (`/ws/v1`)

**Handshake:** `GET /ws/v1?role=civilian|ambulance|dashboard|hospital` with bearer token in `Sec-WebSocket-Protocol` or first message `auth`. Heartbeat: client `ping` every **5 s**; server drops after **10 s** silence (this timer also drives SMS-fallback detection on the ambulance side).

**Envelope**
```json
{ "v": 1, "type": "presence.update", "id": "uuid", "ts": "2026-12-19T15:56:02.123Z",
  "seq": 1042, "provenance": "LIVE", "payload": { } }
```

### 4.1 Client → server
| Type | Sender | Payload | Notes |
|---|---|---|---|
| `amb.position` | ambulance | `{ lat, lon, speed_mps, heading_deg, accuracy_m, ts }` | 1 Hz |
| `amb.status` | ambulance | `{ status, connectivity }` | |
| `presence.update` | civilian | `{ lat, lon, speed_mps, heading_deg, accuracy_m, ts }` | **Only inside a hot cell**; server ignores otherwise |
| `civ.subscribe` | civilian | `{ gh5 }` | Subscribe to `hot/{gh5}`; client re-subscribes when crossing cells |
| `presence.clear` | GPS civilian | empty | Invalidate the last shared fix when GPS fails or leaves the active cells |
| `civ.receipt` | civilian | `{ alert_jti, leg, displayed_at, spoken, rejected }` | A crew-triggered alert counts only an accepted display on the original connection and matching leg within two seconds |
| `hospital.ack` | hospital | `{ notification_id, status, reason? }` | |
| `ping` | any | `{}` | |

### 4.2 Server → client
| Type | Receiver | Payload |
|---|---|---|
| `hotcells.update` | civilian | `{ jws }` — signed directive (below) |
| `alert.a1` / `alert.a2` / `alert.a3` / `alert.clear` | civilian | `{ jws }`. Crew-initiated `alert.a2` uses `msgKey=a2.crew-ahead.v1`, `priority=high`, `dir=SAME` and a five-second signature lifetime. The device localizes the message. |
| `incident.update` | ambulance, dispatcher | state, route, ETA, hospital ack status |
| `amb.track` | dashboard | ambulance position, corridor geometry, degraded flag, provenance (**no civilians**) |
| `stats.tick` | dashboard | aggregate counts (alerts by stage, participants-in-hot-cells count) |
| `hospital.prealert` | hospital | minimal triage payload + live ETA |
| `system.degraded` | all relevant | `{ level, reason }` |
| `error` | any | error object |

### 4.3 Signed hot-cell directive (JWS, ES256)
```json
// header: { "alg":"ES256", "kid":"ak-2026-12", "typ":"ambupath-hot+jws" }
{
  "iss": "ambupath", "v": 1, "leg": "<leg-id-short>", "seq": 88,
  "iat": 1766159762, "exp": 1766159792,          // 30 s
  "cells": [ { "c": "tsy6mf", "tier": "WATCH" }, { "c": "tsy6mg", "tier": "NEAR" } ],
  "cadence_s": { "WATCH": 5, "NEAR": 2, "IMMINENT": 1 },
  "prov": "SIMULATED"
}
```

### 4.4 Signed alert token (JWS, ES256)
```json
// header: { "alg":"ES256", "kid":"ak-2026-12", "typ":"ambupath-alert+jws" }
{
  "iss": "ambupath", "v": 1, "jti": "uuid",
  "stage": "A2", "dir": "SAME",                  // SAME | ONCOMING | CROSS | AMBIGUOUS
  "leg": "<leg-id-short>",
  "iat": 1766159800, "exp": 1766159860,          // 60 s validity
  "ttr_s": 24, "gap_m": 270, "L_m": 278,
  "degraded": false, "cfg": 3,
  "msg_key": "a2.same.v1",                       // client localises text/voice
  "prov": "LIVE",
  "hint": { "poly6": "…", "prof": [[0,0],[250,22]], "exp": 1766159920 }   // optional approach hint (FR-C7)
}
```
**Client verification (FR-C8, mandatory):** reject if `alg ≠ ES256`, `kid` not in pinned set (refresh via `/alert-keys`, itself pinned to a root key), signature invalid, `exp` passed, `jti` seen before, or `leg` not matching an active directive. Rejections are logged locally and reported (no location) as `civ.receipt` with `spoken:false, rejected:true`.

`display` (non-authoritative, for convenience): `{ title, body, voice_text, locale }`. **The signed `msg_key` is authoritative**; clients render from local templates so a tampered `display` cannot inject content.

---

## 5. Message Templates (keys; text localised client-side)

| `msg_key` | English (default) | Voice? |
|---|---|---|
| `a1.generic.v1` | "Ambulance approaching on your route in about {eta}. Plan to give way safely." | Soft (optional) |
| `a2.same.v1` | "Ambulance approaching from behind. Keep left and slow down." | **Yes** |
| `a2.oncoming.v1` | "Ambulance approaching ahead. Slow down and give way safely." | **Yes** |
| `a2.cross.v1` | "Ambulance crossing ahead. Stop safely at the junction." | **Yes** |
| `a3.near.v1` | "Ambulance very close. Give way now, safely." | **Yes** |
| `clear.passed.v1` | "Ambulance has passed." | No |
| `clear.diverted.v1` | "Ambulance is no longer on your route." | No |

All bodies append: *"Follow traffic rules. Do not run signals."* Hindi/regional templates to be added per [PRD open question 5](PRD.md).

---

## 6. SMS Frame Specification (`AP1`)

**Wire format:** `AP1.` + base64url(no padding) of **96 bytes** = 4 + 128 = **132 characters** (single GSM-7 segment: `A–Z a–z 0–9 - _ .` all in the basic set).

```
Bytes 0–31  : BODY (signed)
Bytes 32–95 : SIGNATURE = ES256 raw (r‖s, 32+32), computed over BODY (bytes 0–31) with the device's private key
```

**Common header (bytes 0–13, big-endian)**

| Off | Len | Field | Notes |
|---:|---:|---|---|
| 0 | 1 | `ver` | `0x01` |
| 1 | 1 | `type` | `0x01 POSITION` · `0x02 STATUS` · `0x03 ACTIVATION` · `0x04 TRIAGE_CODE` |
| 2 | 4 | `device_id` | uint32 `devices.short_id` |
| 6 | 4 | `counter` | uint32 strictly increasing per device |
| 10 | 4 | `ts` | uint32 UNIX seconds |

**Types 0x01–0x03 (bytes 14–31)**

| Off | Len | Field | Encoding |
|---:|---:|---|---|
| 14 | 4 | `lat` | int32 = round(lat × 1e6) |
| 18 | 4 | `lon` | int32 = round(lon × 1e6) |
| 22 | 2 | `speed` | uint16, 0.1 m/s |
| 24 | 2 | `heading` | uint16 degrees (0–359) |
| 26 | 4 | `incident` | uint32 `incidents.short_ref` (0 if none) |
| 30 | 1 | `status` | `0 IDLE · 1 EN_ROUTE_SCENE · 2 ON_SCENE · 3 TRANSPORTING · 4 AT_HOSPITAL` |
| 31 | 1 | `flags` | bit0 `emergency_mode` · bit1 `low_battery` · bit2 `gps_degraded` · bit3 `deactivate` |

**Type 0x04 TRIAGE_CODE (bytes 14–31)**

| Off | Len | Field | Encoding |
|---:|---:|---|---|
| 14 | 1 | `triage` | 1 IMMEDIATE · 2 URGENT · 3 DELAYED |
| 15 | 1 | `complaint` | 1 TRAUMA · 2 CARDIAC · 3 STROKE · 4 OBSTETRIC · 5 PEDIATRIC · 6 BURNS · 7 RESPIRATORY · 8 POISONING · 9 GENERAL_MEDICAL |
| 16 | 1 | `age_band` | 1 INFANT · 2 CHILD · 3 ADOLESCENT · 4 ADULT · 5 ELDERLY |
| 17 | 1 | `sex` | 0 U · 1 M · 2 F |
| 18 | 2 | `flags` | bit0 NEEDS_BLOOD · bit1 TRAUMA_TEAM · bit2 CATH_LAB · bit3 STROKE_TEAM · bit4 VENTILATOR · bit5 ISOLATION |
| 20 | 4 | `incident` | uint32 short_ref |
| 24 | 5 | `vitals` | HR u8 · SBP/2 u8 · RR u8 · SpO₂ u8 · GCS u8 (0 = unknown) |
| 29 | 3 | reserved | zero |

**Server verification order** (stop at first failure; log reason, never trust unsigned data):
1. Gateway authenticity (HMAC/IP allowlist) · 2. Prefix/length/base64url · 3. `ver/type` known · 4. `device_id` → device `ACTIVE` · 5. **ES256 verify** · 6. **Anti-replay**: `counter` > `sms_counter_high`, or within the 32-wide window and unseen · 7. `|now − ts|` ≤ 15 min else mark `stale` (applied only as low-confidence info; `ACTIVATION` never accepted if stale) · 8. Semantics (incident assigned to this device's ambulance) · 9. Apply & audit.

**`ACTIVATION` over SMS** may start `emergency_mode` only if: device active, crew session open, incident assigned, frame fresh (≤ 120 s), and counter valid.

**Outbound hospital SMS (human-readable, server-originated):**
`AMBUPATH PRE-ALERT INC-…: STROKE/IMMEDIATE, ELDERLY F, ETA 9 min. Needs: STROKE_TEAM. Reply ACK 4821 or DECL 4821.`
Reply authentication = registered hospital MSISDN + code (**weaker**; flagged in UI as "SMS-acknowledged").

**Reference test vectors** are published in `tests/vectors/sms-frame.json`.

---

## 7. Webhooks (inbound)

| Path | Source | Auth | Purpose |
|---|---|---|---|
| `POST /webhooks/sms/inbound` | SMS gateway (simulated or live) | HMAC-SHA256 header + timestamp + IP allowlist | Deliver inbound SMS text |
| `POST /webhooks/sms/status` | SMS gateway | same | Delivery receipts |
| `POST /webhooks/cad/incident` | CAD (**STUBBED**) | mTLS/HMAC (production) | External incident creation |
| `POST /webhooks/his/resources` | HIS (**STUBBED**) | mTLS/HMAC | Hospital resource updates |

---

## 8. Integration Adapter Interfaces (internal)

```ts
interface SmsGateway   { send(to:string, text:string): Promise<{id:string}>;  // SimulatedSmsGateway | AndroidBridgeGateway | AggregatorGateway(STUB)
                         readonly provenance: 'LIVE'|'SIMULATED'|'STUBBED' }
interface PushProvider { send(sub: PushSub, payload: Uint8Array, opts:{urgency:'high'|'normal', ttl:number}): Promise<void> } // WebPush(LIVE) | FCM(STUB) | APNS(STUB)
interface TrafficFeed  { speedRatios(edgeIds: string[]): Promise<Record<string, number>> }   // SimulatedTraffic | ProviderTraffic(STUB)
interface DispatchFeed { onIncident(cb): void }                                               // InAppConsole(LIVE) | CadAdapter(STUB)
interface HospitalFeed { resources(hospitalId: string): Promise<ResourceCounters> }           // PortalManual(LIVE) | SimulatedWalk | HisAdapter(STUB)
interface IdentityProvider { verify(token: string): Promise<StaffIdentity> }                  // LocalAuth(LIVE) | GovIdp(STUB)
interface VehicleRegistry  { verify(regNo: string): Promise<VehicleInfo> }                    // Stub
```
Each adapter exposes `provenance`, which the Provenance Tagger stamps on outputs.

---

## 9. Example Flows

**A. Ambulance activation → alert**
1. `POST /auth/crew/login` → `POST /auth/mfa/verify` → `POST /auth/device/challenge` → `POST /auth/device/token`
2. `POST /crew-sessions` → receive `incident.update` (ASSIGNED)
3. `POST /auth/device/challenge` → `POST /incidents/{id}/activate` (signed)
4. WS `amb.position` @1 Hz → server emits `hotcells.update` → civilians send `presence.update` → server emits `alert.a1/a2/a3/clear`.

**B. Civilian erase**
`DELETE /civilians/me` → `204`; subsequent `presence.update` → `401`.

**C. Fake ambulance attempt (rejected)**
`POST /incidents/{id}/activate` with unknown key / wrong signature / reused nonce → `401 SIGNATURE_INVALID` or `409 REPLAY_DETECTED`; audit `ACTIVATION_REJECTED`; anomaly flag raised.
