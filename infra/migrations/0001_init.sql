CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE provenance_t      AS ENUM ('LIVE','SIMULATED','STUBBED');
CREATE TYPE role_t            AS ENUM ('AMBULANCE_CREW','DISPATCHER','HOSPITAL_STAFF',
                                       'AUTHORITY_SUPERVISOR','ADMIN','AUDITOR','SIM_OPERATOR');
CREATE TYPE org_type_t        AS ENUM ('EMS_OPERATOR','HOSPITAL','AUTHORITY');
CREATE TYPE device_status_t   AS ENUM ('PENDING','ACTIVE','SUSPENDED','REVOKED');
CREATE TYPE device_kind_t     AS ENUM ('AMBULANCE_TERMINAL');
CREATE TYPE incident_status_t AS ENUM ('CREATED','ASSIGNED','EN_ROUTE_SCENE','ON_SCENE',
                                       'TRANSPORTING','AT_HOSPITAL','CLOSED','CANCELLED');
CREATE TYPE leg_type_t        AS ENUM ('TO_SCENE','TO_HOSPITAL');
CREATE TYPE triage_cat_t      AS ENUM ('IMMEDIATE','URGENT','DELAYED');
CREATE TYPE complaint_t       AS ENUM ('TRAUMA','CARDIAC','STROKE','OBSTETRIC','PEDIATRIC',
                                       'BURNS','RESPIRATORY','POISONING','GENERAL_MEDICAL');
CREATE TYPE age_band_t        AS ENUM ('INFANT','CHILD','ADOLESCENT','ADULT','ELDERLY');
CREATE TYPE sex_t             AS ENUM ('M','F','U');
CREATE TYPE alert_stage_t     AS ENUM ('A1','A2','A3','CLEAR');
CREATE TYPE pos_source_t      AS ENUM ('GPS','SMS','DEAD_RECKONED');
CREATE TYPE channel_t         AS ENUM ('WS','WEB_PUSH','FCM','APNS','SMS','NONE');
CREATE TYPE ack_status_t      AS ENUM ('PENDING','ACCEPTED','DECLINED','TIMEOUT');

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type org_type_t NOT NULL,
  provenance provenance_t NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (                       -- staff only; civilians have NO user accounts
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  role role_t NOT NULL,
  email citext UNIQUE NOT NULL,
  display_name text NOT NULL,
  password_hash text NOT NULL,             -- Argon2id
  mfa_secret_enc bytea,                    -- TOTP secret, envelope-encrypted
  mfa_enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'ACTIVE',   -- ACTIVE | LOCKED | DISABLED
  failed_logins int NOT NULL DEFAULT 0,
  provenance provenance_t NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE TABLE ambulances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  registration_no text UNIQUE NOT NULL,    -- vehicle registration (verification STUBBED)
  callsign text UNIQUE NOT NULL,
  level text NOT NULL DEFAULT 'BLS',       -- BLS | ALS | NEONATAL ...
  status text NOT NULL DEFAULT 'OFFLINE',  -- OFFLINE | AVAILABLE | BUSY | DEGRADED
  provenance provenance_t NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (                     -- ambulance terminals (hardware-bound keys)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id bigint UNIQUE,         -- uint32 used in SMS frames
  ambulance_id uuid NOT NULL REFERENCES ambulances(id),
  kind device_kind_t NOT NULL DEFAULT 'AMBULANCE_TERMINAL',
  public_key_jwk jsonb NOT NULL,           -- ES256 / P-256
  key_thumbprint text UNIQUE NOT NULL,     -- JWK SHA-256 thumbprint
  attestation_state text NOT NULL DEFAULT 'STUBBED', -- STUBBED | VERIFIED | FAILED
  status device_status_t NOT NULL DEFAULT 'PENDING',
  sms_msisdn_hash bytea,                   -- HMAC of the SIM number, not the number itself
  sms_counter_high bigint NOT NULL DEFAULT 0,   -- anti-replay: highest accepted
  sms_counter_window bigint NOT NULL DEFAULT 0, -- 32-bit seen-bitmap
  enrolled_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  last_seen_at timestamptz,
  provenance provenance_t NOT NULL DEFAULT 'LIVE'
);

CREATE TABLE crew_sessions (               -- duty session = user + device + ambulance
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  device_id uuid NOT NULL REFERENCES devices(id),
  ambulance_id uuid NOT NULL REFERENCES ambulances(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  end_reason text
);
CREATE UNIQUE INDEX one_open_session_per_device ON crew_sessions(device_id) WHERE ended_at IS NULL;

CREATE TABLE signing_keys (                -- server alert-signing keys (public parts; private in KMS/HSM)
  kid text PRIMARY KEY,
  alg text NOT NULL DEFAULT 'ES256',
  public_jwk jsonb NOT NULL,
  status text NOT NULL,                    -- ACTIVE | RETIRING | RETIRED | COMPROMISED
  not_before timestamptz NOT NULL,
  not_after timestamptz NOT NULL
);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref text UNIQUE NOT NULL,                 -- human-readable e.g. INC-20261219-0042
  short_ref bigint UNIQUE NOT NULL,         -- uint32 for SMS frames
  origin text NOT NULL DEFAULT 'DISPATCH',  -- DISPATCH | CREW_ADHOC
  adhoc_reviewed_by uuid REFERENCES users(id),
  complaint complaint_t,
  status incident_status_t NOT NULL DEFAULT 'CREATED',
  scene_location geography(Point,4326) NOT NULL,
  scene_address text,
  created_by uuid NOT NULL REFERENCES users(id),
  ambulance_id uuid REFERENCES ambulances(id),
  destination_hospital_id uuid,             -- FK added after hospitals
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  provenance provenance_t NOT NULL DEFAULT 'LIVE'
);
CREATE INDEX incidents_status_idx ON incidents(status);

CREATE TABLE incident_legs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id),
  leg_type leg_type_t NOT NULL,
  origin geography(Point,4326) NOT NULL,
  destination geography(Point,4326) NOT NULL,
  planned_route geography(LineString,4326),
  route_meta jsonb,                         -- candidate set, distance, base ETA, osrm version
  emergency_mode_at timestamptz,            -- when signed activation verified
  activation_device_id uuid REFERENCES devices(id),
  activation_signature bytea,               -- ES256 sig over activation challenge
  activation_nonce text,
  config_version int NOT NULL,              -- corridor params version in force
  ended_at timestamptz,
  provenance provenance_t NOT NULL DEFAULT 'LIVE',
  UNIQUE (incident_id, leg_type)
);

-- Ambulance (not civilian) trace, for replay & audit. Partition by day; short retention.
CREATE TABLE ambulance_positions (
  ambulance_id uuid NOT NULL,
  leg_id uuid NOT NULL,
  ts timestamptz NOT NULL,
  geom geography(Point,4326) NOT NULL,
  speed_mps real,
  heading_deg real,
  accuracy_m real,
  source pos_source_t NOT NULL DEFAULT 'GPS',
  provenance provenance_t NOT NULL DEFAULT 'LIVE',
  PRIMARY KEY (leg_id, ts)
) PARTITION BY RANGE (ts);

CREATE TABLE triage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid UNIQUE NOT NULL REFERENCES incidents(id),
  triage_category triage_cat_t NOT NULL,
  complaint complaint_t NOT NULL,
  age_band age_band_t NOT NULL,
  sex sex_t NOT NULL DEFAULT 'U',
  vitals jsonb,                             -- {hr,sbp,rr,spo2,gcs,...} all optional
  flags text[] NOT NULL DEFAULT '{}',       -- NEEDS_BLOOD, TRAUMA_TEAM, CATH_LAB, STROKE_TEAM, VENTILATOR, ISOLATION
  notes_enc bytea,                          -- optional free text, application-level encrypted
  recorded_by uuid REFERENCES users(id),
  source text NOT NULL DEFAULT 'APP',       -- APP | SMS_CODE | DISPATCHER_RELAY
  recorded_at timestamptz NOT NULL DEFAULT now(),
  provenance provenance_t NOT NULL DEFAULT 'LIVE'
);

CREATE TABLE capability_catalog (
  code text PRIMARY KEY,                    -- ED, ICU, VENTILATOR, CT, CATH_LAB, STROKE_UNIT,
  description text NOT NULL                 -- TRAUMA_CENTER, BLOOD_BANK, NICU, OBSTETRICS,
);                                          -- PEDIATRIC_ER, BURN_UNIT

CREATE TABLE hospitals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  location geography(Point,4326) NOT NULL,
  address text,
  emergency_phone text,
  duty_sms_msisdn_enc bytea,                -- encrypted; used for SMS pre-alert fallback
  diversion jsonb NOT NULL DEFAULT '{}',    -- {"TRAUMA": true, ...}
  active boolean NOT NULL DEFAULT true,
  provenance provenance_t NOT NULL DEFAULT 'SIMULATED',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE incidents ADD CONSTRAINT incidents_dest_fk
  FOREIGN KEY (destination_hospital_id) REFERENCES hospitals(id);
CREATE INDEX hospitals_geo_idx ON hospitals USING gist(location);

CREATE TABLE hospital_capabilities (
  hospital_id uuid REFERENCES hospitals(id) ON DELETE CASCADE,
  capability_code text REFERENCES capability_catalog(code),
  level text,                               -- optional, e.g. trauma level
  available_24x7 boolean NOT NULL DEFAULT true,
  PRIMARY KEY (hospital_id, capability_code)
);

CREATE TABLE hospital_resources (           -- current counters
  hospital_id uuid REFERENCES hospitals(id) ON DELETE CASCADE,
  resource_code text,                       -- ED_BAYS, ICU_BEDS, VENTILATORS, NICU_BEDS, OT_AVAILABLE
  available int NOT NULL CHECK (available >= 0),
  total int NOT NULL CHECK (total >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id),     -- NULL when simulated
  provenance provenance_t NOT NULL DEFAULT 'SIMULATED',
  PRIMARY KEY (hospital_id, resource_code)
);

CREATE TABLE hospital_resource_history (    -- append-only
  id bigserial PRIMARY KEY,
  hospital_id uuid NOT NULL, resource_code text NOT NULL,
  available int NOT NULL, total int NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid, provenance provenance_t NOT NULL
);

CREATE TABLE hospital_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id),
  generated_at timestamptz NOT NULL DEFAULT now(),
  algo_version text NOT NULL,
  config_version int NOT NULL,
  inputs jsonb NOT NULL,                    -- triage summary, ETA basis
  ranked jsonb NOT NULL,                    -- [{hospital_id,score,components,reasons,warnings}]
  excluded jsonb NOT NULL,                  -- [{hospital_id,reason}]
  selected_hospital_id uuid REFERENCES hospitals(id),
  selected_by uuid REFERENCES users(id),
  selected_at timestamptz
);

CREATE TABLE hospital_notifications (       -- pre-alerts
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id),
  hospital_id uuid NOT NULL REFERENCES hospitals(id),
  payload jsonb NOT NULL,                   -- minimal triage payload
  eta_seconds int,
  channel channel_t NOT NULL,
  ack_code text,                            -- for SMS acknowledgements
  sent_at timestamptz NOT NULL DEFAULT now(),
  ack_status ack_status_t NOT NULL DEFAULT 'PENDING',
  ack_at timestamptz, ack_by uuid REFERENCES users(id), decline_reason text,
  provenance provenance_t NOT NULL DEFAULT 'LIVE'
);

-- De-identified alert record. NO coordinates, NO persistent device identifier.
CREATE TABLE alert_events (
  id bigserial PRIMARY KEY,
  leg_id uuid NOT NULL REFERENCES incident_legs(id),
  stage alert_stage_t NOT NULL,
  recipient_tag bytea NOT NULL,            -- HMAC(leg_id || pseudonym) truncated; unlinkable across incidents
  cell_gh6 text,                           -- coarse area only
  ttr_at_send_s int,
  corridor_len_m int,
  amb_speed_kmh real,
  channel channel_t NOT NULL,
  degraded boolean NOT NULL DEFAULT false,
  decided_at timestamptz NOT NULL,
  delivered_at timestamptz,                -- from client receipt, if reported
  suppressed_reason text,                  -- e.g. SUPPRESSED_COOLDOWN
  kid text REFERENCES signing_keys(kid),
  config_version int NOT NULL,
  provenance provenance_t NOT NULL
);
CREATE INDEX alert_events_leg_idx ON alert_events(leg_id, stage);

CREATE TABLE civilian_devices (             -- registration only; no location, no phone number
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pseudonym_seed bytea NOT NULL,            -- rotates (see Redis pseudonyms)
  platform text NOT NULL,                   -- PWA | ANDROID | IOS | SIM
  locale text NOT NULL DEFAULT 'en',
  push_endpoint_enc bytea,                  -- Web Push subscription, encrypted
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_day date,
  delete_after date,                        -- inactivity-based purge
  provenance provenance_t NOT NULL DEFAULT 'LIVE'
);

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  civilian_device_id uuid NOT NULL REFERENCES civilian_devices(id) ON DELETE CASCADE,
  policy_version text NOT NULL,
  scopes text[] NOT NULL,                   -- e.g. {'HOT_CELL_LOCATION','ALERTS','VOICE'}
  granted_at timestamptz NOT NULL,
  withdrawn_at timestamptz
);

CREATE TABLE sms_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direction text NOT NULL,                  -- INBOUND | OUTBOUND
  device_id uuid REFERENCES devices(id),
  hospital_id uuid REFERENCES hospitals(id),
  frame_type text,                          -- POSITION | STATUS | ACTIVATION | TRIAGE_CODE
  counter bigint,
  frame_ts timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  signature_valid boolean,
  replay_rejected boolean NOT NULL DEFAULT false,
  stale boolean NOT NULL DEFAULT false,
  parsed jsonb,                             -- decoded body (ambulance data only)
  raw_hash bytea NOT NULL,                  -- SHA-256 of raw text (raw text not stored)
  gateway text NOT NULL,                    -- SIMULATED | ANDROID_BRIDGE | AGGREGATOR
  provenance provenance_t NOT NULL
);

CREATE TABLE audit_log (                    -- append-only, hash-chained
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL,                 -- USER | DEVICE | SYSTEM | SIM
  actor_id text,
  action text NOT NULL,                     -- e.g. EMERGENCY_ACTIVATED, DEVICE_REVOKED, CONFIG_CHANGED
  entity_type text, entity_id text,
  details jsonb NOT NULL DEFAULT '{}',      -- never contains civilian coordinates
  prev_hash bytea NOT NULL,
  hash bytea NOT NULL                       -- SHA-256(prev_hash || canonical(row))
);
REVOKE UPDATE, DELETE ON audit_log FROM PUBLIC;  -- plus DB role separation / trigger guard

CREATE TABLE system_config (
  key text NOT NULL,
  version int NOT NULL,
  value jsonb NOT NULL,
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, version)
);

CREATE TABLE sim_scenarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  description text,
  definition jsonb NOT NULL,                -- region, traffic regime, agent counts, faults, assumptions
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sim_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id uuid NOT NULL REFERENCES sim_scenarios(id),
  seed bigint NOT NULL,
  config_version int NOT NULL,
  mode text NOT NULL,                       -- AMBUPATH | BASELINE
  assumptions jsonb NOT NULL,               -- yield probabilities, delays — labelled assumptions
  status text NOT NULL,                     -- QUEUED | RUNNING | DONE | FAILED
  started_at timestamptz, finished_at timestamptz
);

CREATE TABLE sim_events (                   -- event log enabling deterministic replay
  run_id uuid NOT NULL REFERENCES sim_runs(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  t_ms bigint NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE sim_metrics (
  run_id uuid NOT NULL REFERENCES sim_runs(id) ON DELETE CASCADE,
  metric text NOT NULL,                     -- e.g. a1_lead_error_s_p50, corridor_precision
  value double precision NOT NULL,
  unit text,
  PRIMARY KEY (run_id, metric)
);

