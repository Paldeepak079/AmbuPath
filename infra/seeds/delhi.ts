import type {
  Vehicle,
  Hospital,
  Point,
  Role,
} from "../../packages/protocol/src/index.ts";
import { base } from "../../packages/protocol/src/index.ts";
export const staff: [string, Role, string][] = [
  ["admin", "ADMIN", "Anika · Admin"],
  ["sim", "SIM_OPERATOR", "Dev · Simulation"],
  ["dispatch", "DISPATCHER", "Kavita · Dispatch"],
  ["crew", "AMBULANCE_CREW", "Ravi · Crew"],
  ["supervisor", "AUTHORITY_SUPERVISOR", "Rao · Supervisor"],
  ["audit", "AUDITOR", "Sana · Audit"],
];
const facilities: [string, number, number, string][] = [
  [
    "Central City Medical",
    77.2351,
    28.6351,
    "ICU CT STROKE_UNIT BLOOD_BANK TRAUMA_CENTER CATH_LAB VENTILATOR ISOLATION",
  ],
  [
    "Janpath Clinical Centre",
    77.217,
    28.621,
    "ICU OBSTETRICS NICU PEDIATRIC_ER",
  ],
  ["Lodhi Emergency Care", 77.2272, 28.5912, "CT STROKE_UNIT ICU CATH_LAB"],
  [
    "Ridgeway Hospital",
    77.1933,
    28.634,
    "BLOOD_BANK TRAUMA_CENTER CT VENTILATOR",
  ],
  ["Lotus General", 77.2454, 28.6071, "ICU BURN_UNIT VENTILATOR"],
  ["South City Medical", 77.2135, 28.5687, "ICU CATH_LAB VENTILATOR ISOLATION"],
  ["Nirman Health Centre", 77.1982, 28.6091, "PEDIATRIC_ER OBSTETRICS NICU"],
  ["Pragati Hospital", 77.2447, 28.619, "CT TRAUMA_CENTER BLOOD_BANK ICU"],
  ["Northgate Hospital", 77.2102, 28.6523, "ICU CT STROKE_UNIT VENTILATOR"],
  ["Dhaula General", 77.174, 28.5984, "ICU BLOOD_BANK BURN_UNIT"],
  ["Defence Colony Care", 77.2322, 28.5706, "OBSTETRICS PEDIATRIC_ER"],
  ["Yamuna Clinical Centre", 77.2595, 28.621, "ICU CT CATH_LAB"],
];
export const uuid = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const hospitals: Hospital[] = facilities.map(
  ([name, x, y, caps], i) => ({
    id: uuid(100 + i),
    name,
    point: [x, y],
    caps: ["ED", ...caps.split(" ")],
    total: 12 + (i % 4),
    available: i === 0 ? 8 : (i * 5) % 9,
    icu: 3 + (i % 4),
    vents: 2 + (i % 3),
    updated: Date.now() - i * 90000,
    divert: false,
    provenance: "SIMULATED",
  }),
);
const depots: Point[] = [
  base,
  [77.189, 28.642],
  [77.209, 28.639],
  [77.232, 28.602],
  [77.241, 28.59],
  [77.201, 28.606],
  [77.232, 28.643],
  [77.184, 28.59],
  [77.257, 28.62],
  [77.233, 28.574],
];
export const fleet: Vehicle[] = depots.map((point, i) => ({
  id: uuid(200 + i),
  point,
  call: "AMB-" + String(i + 1).padStart(2, "0"),
}));
export const demoPassword = "DelhiDemo!26";
export const demoSecret = "JBSWY3DPEHPK3PXP";
