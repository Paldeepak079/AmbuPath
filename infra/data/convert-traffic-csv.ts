/**
 * Convert an open road-speed CSV (e.g., Kaggle CC BY 4.0 traffic probe export,
 * TomTom flow snapshot, or local fleet probe averages) into OSRM's `way_id,speed`
 * CSV format for `osrm-customize --segment-speed-file` / `osrm-datastore`.
 *
 * Expected input columns (case-insensitive):
 *   osm_way_id | way_id | osmid
 *   speed_kmh  | speed  | avg_speed_kmh
 *
 * Usage:
 *   pnpm exec tsx infra/data/convert-traffic-csv.ts --in raw.csv --out infra/osrm/speeds.csv
 */
import { readFileSync, writeFileSync } from "node:fs";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const input = arg("in");
const output = arg("out") || "infra/osrm/speeds.csv";
if (!input) {
  console.error("Usage: tsx infra/data/convert-traffic-csv.ts --in <raw.csv> [--out speeds.csv]");
  process.exit(1);
}

const lines = readFileSync(input, "utf8")
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean);
if (lines.length < 2) throw new Error("Input CSV is empty");

const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
const idIdx = headers.findIndex((h) =>
  ["osm_way_id", "way_id", "osmid", "id"].includes(h),
);
const spdIdx = headers.findIndex((h) =>
  ["speed_kmh", "avg_speed_kmh", "speed", "mean_speed"].includes(h),
);
if (idIdx < 0 || spdIdx < 0)
  throw new Error(
    `Missing required columns. Found headers: ${headers.join(", ")}`,
  );

const rows: string[] = [];
for (let i = 1; i < lines.length; i++) {
  const cols = lines[i].split(",").map((c) => c.trim());
  const wayId = cols[idIdx];
  const speed = Number(cols[spdIdx]);
  if (!/^\d+$/.test(wayId) || !Number.isFinite(speed)) continue;
  const clamped = Math.max(3, Math.min(120, Math.round(speed)));
  rows.push(`${wayId},${clamped}`);
}

writeFileSync(output, rows.join("\n") + "\n", "utf8");
console.log(`Wrote ${rows.length} OSRM way speed overrides to ${output}.`);
