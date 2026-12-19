/**
 * Import real hospital directory records into PostgreSQL.
 *
 * Supported formats:
 *   --format csv      data.gov.in National Hospital Directory CSV (GODL-India)
 *   --format overpass OpenStreetMap Overpass API JSON export (ODbL 1.0)
 *   --format geojson  GeoJSON FeatureCollection (ODbL 1.0 / custom)
 *   --format hfr      ABDM Health Facility Registry JSON export
 *
 * Usage:
 *   pnpm exec tsx infra/data/import-hospitals.ts --format overpass --file delhi-hospitals.json [--state Delhi] [--dry-run]
 *
 * Honesty note: Directory names/coordinates are marked `LIVE`, while ED/ICU/ventilator
 * counts are initialized to `0` with `updated_at = epoch` (unverified) until hospital
 * staff update live availability via the Hospital Portal or an authenticated HIS feed.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { db, tx } from "../../apps/server/src/storage.ts";

type ParsedHospital = {
  externalId: string;
  name: string;
  lon: number;
  lat: number;
  address?: string;
  phone?: string;
  caps: string[];
  license: string;
  sourceProvenance: "LIVE";
};

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function stableUuid(key: string) {
  const hex = createHash("sha256").update(key).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function inferCaps(text: string): string[] {
  const s = text.toUpperCase();
  const caps = new Set<string>(["ED"]);
  if (s.includes("ICU") || s.includes("CRITICAL CARE") || s.includes("INTENSIVE"))
    caps.add("ICU");
  if (s.includes("TRAUMA")) caps.add("TRAUMA_CENTER");
  if (s.includes("BLOOD")) caps.add("BLOOD_BANK");
  if (s.includes("CARDI") || s.includes("CATH") || s.includes("HEART"))
    caps.add("CATH_LAB");
  if (s.includes("STROKE") || s.includes("NEURO")) caps.add("STROKE_UNIT");
  if (s.includes("CT ") || s.includes("TOMOGRAPHY") || s.includes("RADIOLOG"))
    caps.add("CT");
  if (s.includes("NICU") || s.includes("NEONAT")) caps.add("NICU");
  if (s.includes("OBSTET") || s.includes("MATERN") || s.includes("GYNAEC"))
    caps.add("OBSTETRICS");
  if (s.includes("PEDIAT") || s.includes("PAEDIAT") || s.includes("CHILD"))
    caps.add("PEDIATRIC_ER");
  if (s.includes("BURN")) caps.add("BURN_UNIT");
  if (s.includes("VENTILAT") || s.includes("PULMON") || s.includes("RESPIR"))
    caps.add("VENTILATOR");
  if (s.includes("ISOLAT") || s.includes("INFECT")) caps.add("ISOLATION");
  return [...caps];
}

function validCoord(lon: number, lat: number) {
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    Math.abs(lon) <= 180 &&
    Math.abs(lat) <= 90 &&
    !(lon === 0 && lat === 0)
  );
}

function parseCsv(raw: string, stateFilter?: string): ParsedHospital[] {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const pick = (row: string[], ...candidates: string[]) => {
    for (const c of candidates) {
      const idx = header.findIndex((h) => h.includes(c));
      if (idx >= 0 && row[idx]) return row[idx];
    }
    return "";
  };
  const out: ParsedHospital[] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    const state = pick(row, "state");
    if (
      stateFilter &&
      state &&
      !state.toLowerCase().includes(stateFilter.toLowerCase())
    )
      continue;
    const name = pick(row, "hospital_name", "facility_name", "name");
    const coordStr = pick(row, "location_coordinates", "coordinates");
    let lat = Number(pick(row, "latitude", "lat"));
    let lon = Number(pick(row, "longitude", "lon", "lng"));
    if ((!validCoord(lon, lat) || !lat || !lon) && coordStr.includes(",")) {
      const [a, b] = coordStr.split(",").map((x) => Number(x.trim()));
      if (Math.abs(a) <= 90 && Math.abs(b) <= 180) {
        lat = a;
        lon = b;
      }
    }
    if (!name || !validCoord(lon, lat)) continue;
    const id =
      pick(row, "sr_no", "hospital_id", "facility_id", "id") ||
      createHash("sha256")
        .update(`${name}|${lon.toFixed(5)}|${lat.toFixed(5)}`)
        .digest("hex")
        .slice(0, 16);
    const specialties = [
      pick(row, "specialties"),
      pick(row, "facilities"),
      pick(row, "discipline"),
      pick(row, "emergency"),
    ].join(" ");
    out.push({
      externalId: `datagovin:${id}`,
      name,
      lon,
      lat,
      address: pick(row, "address_original", "address") || undefined,
      phone: pick(row, "emergency_num", "telephone", "phone", "mobile") || undefined,
      caps: inferCaps(specialties),
      license: "GODL-India (data.gov.in)",
      sourceProvenance: "LIVE",
    });
  }
  return out;
}

function parseOverpass(raw: string): ParsedHospital[] {
  const doc = JSON.parse(raw);
  const els: any[] = doc.elements || [];
  const out: ParsedHospital[] = [];
  for (const el of els) {
    const t = el.tags || {};
    const name = t["name:en"] || t.name;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (!name || !validCoord(lon, lat)) continue;
    const address = [
      t["addr:street"],
      t["addr:suburb"],
      t["addr:city"],
      t["addr:postcode"],
    ]
      .filter(Boolean)
      .join(", ");
    const capText = [
      t.speciality,
      t["healthcare:speciality"],
      t.emergency === "yes" ? "EMERGENCY" : "",
      name,
    ]
      .filter(Boolean)
      .join(" ");
    out.push({
      externalId: `osm:${el.type}/${el.id}`,
      name,
      lon,
      lat,
      address: address || undefined,
      phone: t["contact:phone"] || t.phone || undefined,
      caps: inferCaps(capText),
      license: "ODbL-1.0 (OpenStreetMap contributors)",
      sourceProvenance: "LIVE",
    });
  }
  return out;
}

function parseGeoJson(raw: string): ParsedHospital[] {
  const doc = JSON.parse(raw);
  const out: ParsedHospital[] = [];
  for (const f of doc.features || []) {
    const p = f.properties || {};
    const name = p["name:en"] || p.name || p.facility_name;
    const coords =
      f.geometry?.type === "Point"
        ? f.geometry.coordinates
        : f.geometry?.type === "Polygon"
          ? f.geometry.coordinates?.[0]?.[0]
          : null;
    if (!name || !coords || !validCoord(coords[0], coords[1])) continue;
    const rawId =
      f.id ||
      p.id ||
      createHash("sha256")
        .update(`${name}|${coords[0].toFixed(5)}|${coords[1].toFixed(5)}`)
        .digest("hex")
        .slice(0, 16);
    out.push({
      externalId: `geojson:${rawId}`,
      name,
      lon: coords[0],
      lat: coords[1],
      address: p.address || undefined,
      phone: p.phone || p.emergency_phone || undefined,
      caps: Array.isArray(p.caps)
        ? p.caps
        : inferCaps(String(p.specialties || p.specialty || name)),
      license: String(p.license || "ODbL-1.0 / imported GeoJSON"),
      sourceProvenance: "LIVE",
    });
  }
  return out;
}

function parseHfr(raw: string): ParsedHospital[] {
  const doc = JSON.parse(raw);
  const rows: any[] = Array.isArray(doc)
    ? doc
    : doc.facilities || doc.data || [];
  const out: ParsedHospital[] = [];
  for (const r of rows) {
    const name = r.facilityName || r.name;
    const lat = Number(r.latitude ?? r.lat ?? r.location?.lat);
    const lon = Number(r.longitude ?? r.lon ?? r.location?.lon);
    const id = r.facilityId || r.hfrId || r.id;
    if (!name || !id || !validCoord(lon, lat)) continue;
    out.push({
      externalId: `abdm-hfr:${id}`,
      name,
      lon,
      lat,
      address: r.address || r.facilityAddress || undefined,
      phone: r.contactNumber || r.phone || undefined,
      caps: inferCaps(
        JSON.stringify(r.specialties || r.medicalSpecialties || r.services || ""),
      ),
      license: "ABDM Health Facility Registry (NHA)",
      sourceProvenance: "LIVE",
    });
  }
  return out;
}

const format = arg("format");
const file = arg("file");
const stateFilter = arg("state");
const dryRun = hasFlag("dry-run");

if (!format || !file) {
  console.error(
    "Usage: tsx infra/data/import-hospitals.ts --format <csv|overpass|geojson|hfr> --file <path> [--state Delhi] [--dry-run]",
  );
  process.exit(1);
}

const raw = readFileSync(file, "utf8");
const items =
  format === "csv"
    ? parseCsv(raw, stateFilter)
    : format === "overpass"
      ? parseOverpass(raw)
      : format === "geojson"
        ? parseGeoJson(raw)
        : format === "hfr"
          ? parseHfr(raw)
          : (() => {
              throw new Error(`Unsupported format: ${format}`);
            })();

console.log(`Parsed ${items.length} hospital record(s) from ${file} (${format}).`);
if (dryRun) {
  console.table(
    items.slice(0, 15).map((h) => ({
      externalId: h.externalId,
      name: h.name,
      lon: +h.lon.toFixed(5),
      lat: +h.lat.toFixed(5),
      caps: h.caps.join(","),
    })),
  );
  process.exit(0);
}

try {
  await tx(async (c) => {
    for (const h of items) {
      const hid = stableUuid(`hospital:${h.externalId}`);
      const orgId = stableUuid(`org:${h.externalId}`);
      await c.query(
        "INSERT INTO organizations(id,name,type,provenance) VALUES($1,$2,'HOSPITAL','LIVE') ON CONFLICT(id) DO UPDATE SET name=$2",
        [orgId, h.name],
      );
      await c.query(
        `INSERT INTO hospitals(id,org_id,name,location,address,emergency_phone,external_id,source_license,provenance,active)
         VALUES($1,$2,$3,ST_MakePoint($4,$5)::geography,$6,$7,$8,$9,'LIVE',true)
         ON CONFLICT(external_id) WHERE external_id IS NOT NULL DO UPDATE
           SET name=$3, location=ST_MakePoint($4,$5)::geography, address=$6, emergency_phone=$7, source_license=$9, provenance='LIVE'`,
        [
          hid,
          orgId,
          h.name,
          h.lon,
          h.lat,
          h.address ?? null,
          h.phone ?? null,
          h.externalId,
          h.license,
        ],
      );
      for (const code of h.caps) {
        await c.query(
          "INSERT INTO capability_catalog(code,description) VALUES($1,$1) ON CONFLICT DO NOTHING",
          [code],
        );
        await c.query(
          "INSERT INTO hospital_capabilities(hospital_id,capability_code) VALUES($1,$2) ON CONFLICT DO NOTHING",
          [hid, code],
        );
      }
      // Initialize capacity counters at epoch so freshness flags them as unverified until staff update.
      for (const code of ["ED_BAYS", "ICU_BEDS", "VENTILATORS", "NICU_BEDS", "OT_AVAILABLE"]) {
        await c.query(
          `INSERT INTO hospital_resources(hospital_id,resource_code,available,total,updated_at,provenance)
           VALUES($1,$2,0,0,to_timestamp(0),'LIVE')
           ON CONFLICT(hospital_id,resource_code) DO NOTHING`,
          [hid, code],
        );
      }
    }
  });
  console.log(`Imported/updated ${items.length} hospitals with LIVE directory provenance and unverified capacity markers.`);
} finally {
  await db.end();
}
