# AmbuPath — Real Data & Open Dataset Sources

This document catalogs verified public datasets, registries, and APIs for running AmbuPath on real New Delhi / India geospatial and healthcare data, along with the ingestion commands included in this repository.

> **Honesty boundary:** Directory locations and road geometry can be imported as **`LIVE`** data. Real-time hospital bed availability, emergency dispatch feeds (CAD/112), live traffic speeds, and carrier SMS delivery require authorised provider credentials or hospital-portal updates and are **never fabricated** as live data.

---

## 1. Road Network & Routing (Already Active)

| Dataset / Service | Source & License | How AmbuPath Uses It |
|---|---|---|
| **OpenStreetMap (New Delhi extract)** | [Geofabrik India Extracts](https://download.geofabrik.de/asia/india.html) / [BBBike New Delhi](https://download.bbbike.org/osm/bbbike/NewDelhi/) · **ODbL 1.0** | Road network graph for self-hosted OSRM (`infra/osrm/delhi.osm.pbf`) and 3D basemap vector geometry (`infra/osrm/map.json.gz`). |
| **OSRM preparation pipeline** | [prepare.py](infra/osrm/prepare.py) · `osmium 4.x` | Extracts drivable highways, turn restrictions, parks, water, rail, and buildings inside your configured bounding box. |

To refresh or change the region:
```bash
python infra/osrm/prepare.py path/to/region.osm.pbf
docker compose up -d --build osrm
```

---

## 2. Hospitals & Healthcare Facilities

| Dataset / API | Access & License | Fields Available | Notes |
|---|---|---|---|
| **data.gov.in — National Hospital Directory** | [data.gov.in](https://data.gov.in) (search *"National Hospital Directory"* / *"Hospitals with Geo Code"*) · **GODL-India** | Name, state, district, address, pin code, lat/lon geocodes, phone, ownership, core services | Download CSV directly or pull via OGD REST API: `https://api.data.gov.in/resource/<RESOURCE_ID>?api-key=<KEY>&format=json&filters[state]=Delhi`. |
| **ABDM Health Facility Registry (HFR)** | [facility.abdm.gov.in](https://facility.abdm.gov.in/) · API via [sandbox.abdm.gov.in](https://sandbox.abdm.gov.in/) | Official 12-char facility ID (`IN...`), facility type, ownership, specialties, bed metadata, operational status | Requires free sandbox registration (`ClientId` / `ClientSecret`) and institutional onboarding for production access. |
| **OpenStreetMap Hospitals (Overpass API)** | [Overpass Turbo](https://overpass-turbo.eu/) / [HDX India Health Facilities](https://data.humdata.org/) · **ODbL 1.0** | Nodes/ways/relations tagged `amenity=hospital`, coordinates, address, phone, `emergency=yes`, `speciality` | Query template provided in [overpass-delhi-hospitals.ql](infra/data/overpass-delhi-hospitals.ql). |

### Importing into AmbuPath

Validate first with `--dry-run`, then load into PostgreSQL:

```bash
# From data.gov.in CSV (filtered to Delhi)
pnpm import-hospitals --format csv --file hospital_directory.csv --state Delhi --dry-run
pnpm import-hospitals --format csv --file hospital_directory.csv --state Delhi

# From Overpass API JSON export (using infra/data/overpass-delhi-hospitals.ql)
pnpm import-hospitals --format overpass --file delhi-hospitals.json --dry-run
pnpm import-hospitals --format overpass --file delhi-hospitals.json

# From ABDM HFR JSON export
pnpm import-hospitals --format hfr --file hfr-delhi.json
```

> Imported records receive `provenance = 'LIVE'` for directory identity and coordinates, and their capacity counters (`ED_BAYS`, `ICU_BEDS`, `VENTILATORS`, `NICU_BEDS`, `OT_AVAILABLE`) are initialized at **epoch (`updated_at = 0`)**. The Hospital Matcher flags them as **`Capacity unverified`** until hospital staff submit live counts via the Hospital Portal or an authenticated HIS feed.

---

## 3. Ambulance Deployment & Road Safety Data

| Dataset / Source | Access | Notes |
|---|---|---|
| **CATS Delhi (Centralised Accident and Trauma Services)** | [cats.delhi.gov.in](https://cats.delhi.gov.in) | Publishes ambulance fleet breakdowns (BLS/ALS/PTA) and strategic station/location point references for NCT of Delhi (helpline **102**). Live GPS dispatch is internal to the Laxmi Nagar control room and requires institutional integration. |
| **MoRTH "Road Accidents in India" & data.gov.in** | [data.gov.in](https://data.gov.in) / `morth.nic.in` | State- and city-level crash counts, road features (junctions, straight roads), and fatality statistics for calibrating hotspot/scenario modeling. |
| **Delhi Traffic Police Crash Reports** | [delhi.gov.in](https://delhi.gov.in) | Periodic fatal crash analyses and GIS heat maps for corridor prioritization. |
| **MoRTH e-DAR & NHAI IMS Care** | Institutional / government access | Standardizes golden-hour and AIS-140 GPS ambulance arrival tracking (e.g., NHAI 10-min highway response SLA); not publicly downloadable microdata. |

---

## 4. Traffic Speeds & Road Congestion

OSRM does **not** include live traffic by default. You can feed real historical or live speeds into OSRM via `--segment-speed-file`:

| Source | Access & License | Best For |
|---|---|---|
| **Kaggle — New Delhi Traffic Probe & Analytics** | Search *"New Delhi Traffic Probe & Analytics"* on [kaggle.com](https://www.kaggle.com/) · **CC BY 4.0** | Historical hourly congestion patterns and probe-derived speed baselines for offline calibration. |
| **Zenodo / Academic Delhi Traffic Inventories** | Search *"hourly traffic emission megacity Delhi"* on Zenodo · **CC licenses** | Research-grade hourly link flow and speed calibration. |
| **TomTom Traffic Flow API** | [developer.tomtom.com](https://developer.tomtom.com/) · Freemium tier | Real-time segment flow speeds via API key (requires attribution and terms compliance). |
| **HERE Speed Data / Traffic API** | [here.com](https://www.here.com/) · Commercial API | Historical probe speed profiles and live flow feeds by bounding box. |
| **Open Transit Data Delhi (OTD)** | [otd.delhi.gov.in](https://otd.delhi.gov.in/) / [delhi.gov.in](https://delhi.gov.in) | Static & real-time GTFS bus/transit feeds (useful auxiliary mobility layer). |

*(Note: Uber Movement has scaled back/deprecated public city updates and is no longer recommended as a primary source.)*

### Loading Speed Overrides into OSRM

Convert any CSV with `osm_way_id` (or `way_id`) and `speed_kmh` (or `speed`) columns into OSRM's `way_id,speed` format:

```bash
pnpm convert-traffic --in raw-delhi-speeds.csv --out infra/osrm/speeds.csv
docker compose restart osrm
```

[compose.yaml](compose.yaml) automatically detects `infra/osrm/speeds.csv` during `osrm-customize` whenever the PBF changes (or re-run customization against `/data/delhi.osrm`).

---

## 5. External Integrations Needed for Full Field Operation

These cannot be downloaded as static datasets and must be connected via authorised accounts/contracts (leave empty in `.env` until provisioned; `/api/v1/provenance` reports them honestly as unconfigured):

- **SMS Aggregator (`SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY`)**: Licensed carrier gateway + DLT sender/template registration (India) and managed Android terminals for programmatic outbound SMS frames.
- **Web Push** is off by default. A1 fallback requires `DRIVER_WEB_PUSH_ENABLED=true`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, a VAPID subject, and driver opt-in. See [Driver notifications](README.md#driver-notifications) for scope and setup.
- **CAD / ERSS-112 (`CAD_WEBHOOK_URL`)**: Official emergency dispatch integration.
- **Hospital Information Systems (`HIS_WEBHOOK_URL`)**: Automated live bed/ICU/ventilator feeds (e.g., ABDM-compliant exchange).
- **Government Identity Provider (`OIDC_ISSUER_URL`) & Device Attestation**: SSO/OIDC + Play Integrity / App Attest hardware verification.
- **Live Traffic Feed (`TRAFFIC_FEED_URL`)**: Licensed real-time speed/incident stream.
