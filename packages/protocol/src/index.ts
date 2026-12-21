import { z } from "zod";

export const roles = [
  "ADMIN",
  "SIM_OPERATOR",
  "DISPATCHER",
  "AMBULANCE_CREW",
  "HOSPITAL_STAFF",
  "AUTHORITY_SUPERVISOR",
  "AUDITOR",
  "CIVILIAN_DEVICE",
] as const;
export type Role = (typeof roles)[number];

export const complaints = [
  "TRAUMA",
  "CARDIAC",
  "STROKE",
  "OBSTETRIC",
  "PEDIATRIC",
  "BURNS",
  "RESPIRATORY",
  "POISONING",
  "GENERAL_MEDICAL",
] as const;
export type Complaint = (typeof complaints)[number];

export const triage = z.strictObject({
  complaint: z.enum(complaints),
  category: z.enum(["IMMEDIATE", "URGENT", "DELAYED"]),
  age: z.enum(["INFANT", "CHILD", "ADOLESCENT", "ADULT", "ELDERLY"]),
  sex: z.enum(["M", "F", "U"]),
  flags: z
    .array(
      z.enum([
        "NEEDS_BLOOD",
        "TRAUMA_TEAM",
        "CATH_LAB",
        "STROKE_TEAM",
        "VENTILATOR",
        "ISOLATION",
      ]),
    )
    .max(6),
  vitals: z
    .strictObject({
      hr: z.int().min(0).max(300).optional(),
      spo2: z.int().min(0).max(100).optional(),
      sbp: z.int().min(0).max(350).optional(),
      rr: z.int().min(0).max(100).optional(),
      gcs: z.int().min(3).max(15).optional(),
    })
    .optional(),
  notes: z.string().max(500).optional(),
});
export type Triage = z.infer<typeof triage>;

export const provenance = z.enum(["LIVE", "SIMULATED", "STUBBED"]);
export type Provenance = z.infer<typeof provenance>;

export const point = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);
export type Point = z.infer<typeof point>;

export const fix = z.strictObject({
  point,
  speed: z.number().min(0).max(75),
  heading: z.number().min(0).max(360).nullable(),
  accuracy: z.number().min(0).max(10000),
  ts: z.int(),
});
export type Fix = z.infer<typeof fix>;

export const ambStatusSchema = z.strictObject({
  status: z.enum(["ONLINE", "DEGRADED", "OFFLINE"]),
  connectivity: z.enum(["WS", "SMS", "NONE"]).optional(),
});

export const civReceiptSchema = z.strictObject({
  alert_jti: z.string().min(8).max(120),
  leg: z.string().max(120).optional(),
  displayed_at: z.string().max(40).optional(),
  spoken: z.boolean().default(false),
  rejected: z.boolean().default(false),
});

export const pushSubscriptionSchema = z.strictObject({
  endpoint: z.url().max(2048),
  expirationTime: z.number().nullable().optional(),
  keys: z.strictObject({
    p256dh: z.string().min(16).max(256),
    auth: z.string().min(8).max(128),
  }),
});

export const smsInboundSchema = z.strictObject({
  message: z.string().min(4).max(320),
  from: z.string().max(32).optional(),
  gateway_msg_id: z.string().max(120).optional(),
  gateway: z.enum(["SIMULATED", "ANDROID_BRIDGE", "AGGREGATOR"]).default("AGGREGATOR"),
});

export const smsStatusSchema = z.strictObject({
  gateway_msg_id: z.string().min(1).max(120),
  status: z.enum(["QUEUED", "SENT", "DELIVERED", "FAILED"]),
});

export const configSchema = z.strictObject({
  lead: z.number().min(180).max(300),
  action: z.number().min(15).max(40),
  extent: z.number().min(300).max(600),
  version: z.int().positive(),
});
export type Config = z.infer<typeof configSchema>;
export const defaults: Config = {
  lead: 300,
  action: 25,
  extent: 500,
  version: 1,
};

export type Stage = "A1" | "A2" | "A3" | "CLEAR";
export type Direction = "SAME" | "ONCOMING" | "CROSS" | "AMBIGUOUS";
export type Phase =
  | "CREATED"
  | "ASSIGNED"
  | "EN_ROUTE_SCENE"
  | "ON_SCENE"
  | "TRANSPORTING"
  | "AT_HOSPITAL"
  | "CLOSED"
  | "CANCELLED";

export type Route = {
  points: Point[];
  distances: number[];
  duration: number;
  times: number[];
  steps: { at: number; name: string; turn: string }[];
  source: "OSRM";
};

export const crewAheadKey = "a2.crew-ahead.v1";
export const isCrewAhead = (a: Alert) =>
  a.stage === "A2" &&
  a.dir === "SAME" &&
  a.msgKey === crewAheadKey &&
  a.priority === "high";

export type Alert = {
  stage: Stage;
  dir: Direction;
  gap: number;
  ttr: number;
  L: number;
  leg: string;
  encounter: number;
  degraded: boolean;
  cfg: number;
  msgKey?: string;
  priority?: "high";
  convoyCount?: number;
  provenance: "LIVE" | "SIMULATED";
};

export type Hospital = {
  id: string;
  name: string;
  point: Point;
  address?: string;
  phone?: string;
  externalId?: string;
  sourceLicense?: string;
  caps: string[];
  available: number;
  total: number;
  icu: number;
  vents: number;
  nicu?: number;
  ot?: number;
  divert: boolean;
  diversionByComplaint?: Record<string, boolean>;
  updated: number;
  provenance: Provenance;
};

export type Rank = {
  id: string;
  eta: number;
  score: number;
  reasons: string[];
  warnings: string[];
  excluded: string[];
  components: number[];
  fallback?: boolean;
};

export type Feed = { at: number; text: string };
export type Fault = "link" | "noise" | "congestion" | "dropout" | "delay";

export const scenarioNames = [
  "Urban arterial",
  "Congested crawl",
  "Expressway speed",
  "Junction crossing",
  "Route deviation",
  "GPS noise",
  "Data outage",
  "Driver offline",
  "Unrecognised device",
  "Frame replay",
  "Overlapping responses",
  "Hospital diversion",
  "Fleet load",
  "Speed transition",
  "Divided road",
];

export type Vehicle = { id: string; call: string; point: Point; provenance?: Provenance };

export const scenes: { name: string; point: Point }[] = [
  { name: "Barakhamba Road", point: [77.22772, 28.62937] },
  { name: "India Gate", point: [77.23042, 28.61312] },
  { name: "Connaught Place", point: [77.21667, 28.63158] },
  { name: "Pragati Maidan", point: [77.2444, 28.6195] },
  { name: "Lodhi Garden", point: [77.2186, 28.5916] },
  { name: "Khan Market", point: [77.2275, 28.5998] },
  { name: "Mandi House", point: [77.2336, 28.6255] },
  { name: "Karol Bagh", point: [77.1905, 28.6441] },
];

export const base: Point = [77.2074, 28.5684];

export type Trip = {
  id: string;
  ref: string;
  ambulance: string;
  scene: string;
  location: Point;
  phase: Phase;
  request: string | null;
  auto: boolean;
  created: number;
  leg: string;
  route: Route;
  options: Route[];
  posteriors: number[];
  s: number;
  elapsed: number;
  stamp: number;
  v: number;
  speed: number;
  eta: number;
  L: number;
  gate: number | null;
  fixAge: number;
  degraded: boolean;
  noise: number;
  sms: number;
  scenario: number;
  seed: number;
  paused: boolean;
  triage?: Triage;
  rank: Rank[];
  destination?: string;
  notificationId?: string;
  ack?: "PENDING" | "ACCEPTED" | "DECLINED";
  ackMethod?: "APP" | "SMS";
  declined: string[];
  faults: Record<Fault, boolean>;
  counts: Record<Stage, number>;
  timeline: Feed[];
  provenance: "LIVE" | "SIMULATED";
  runId?: string;
  comparison?: { withAlerts: number; baseline: number; hash: string };
  load?: { ticks: number; p95ms: number };
  convoy?: { s: number; v: number };
  forkAt?: number;
  alternateAt?: number;
  lastAlert?: Alert;
  reason?: string;
  version: number;
  mode: "AMBUPATH" | "BASELINE";
  activationDevice?: string;
  signature?: string;
  nonce?: string;
  lastFixTs?: number;
  canAlertAhead?: boolean; // Derived for the streaming crew socket only.
};

export type Viewer = {
  id: string;
  role: Role;
  name: string;
  hospital?: string;
  device?: string;
  jkt?: string;
  sub?: string;
  session: string;
};

export type State = {
  me: Viewer;
  trips: Trip[];
  fleet: Vehicle[];
  hospitals: Hospital[];
  config: Config;
  halted: boolean;
  serverTime: number;
  active: number;
  source: string;
  provenance: Provenance;
  infrastructure: boolean;
  integrations?: Record<string, Provenance>;
};

export const running = (phase: Phase) =>
  phase === "TRANSPORTING" || phase === "EN_ROUTE_SCENE";
export const ended = (phase: Phase) =>
  phase === "CLOSED" || phase === "CANCELLED";
export const simRoles: Role[] = ["ADMIN", "SIM_OPERATOR"];

export const consent = z.strictObject({
  alerts: z.boolean(),
  location: z.boolean(),
  voice: z.boolean(),
  language: z.enum(["en", "hi"]),
});

export const control = z.strictObject({
  action: z.enum(["pause", "resume", "speed", "reset", "replay"]),
  speed: z
    .union([
      z.literal(1),
      z.literal(2),
      z.literal(5),
      z.literal(10),
      z.literal(15),
    ])
    .optional(),
});

export const simulationRunSchema = z.strictObject({
  scenario: z.int().min(1).max(15).default(1),
  seed: z.int().min(1).max(2147483647).default(42),
  mode: z.enum(["AMBUPATH", "BASELINE"]).default("AMBUPATH"),
});

export const create = z
  .strictObject({
    scene: z
      .int()
      .min(0)
      .max(scenes.length - 1)
      .optional(),
    location: point.optional(),
    address: z.string().min(2).max(200).optional(),
    ambulance: z.uuid(),
    complaint: z.enum(complaints).optional(),
  })
  .refine((v) => v.scene !== undefined || v.location !== undefined, {
    message: "Provide a location coordinate or preset corridor point",
  });

export const activation = z.strictObject({
  device_id: z.uuid(),
  nonce: z.string().min(16).max(120),
  ts: z.int(),
  signature: z.string().max(180),
});

export const credentials = z.strictObject({
  email: z.email().max(120),
  password: z.string().min(8).max(200),
  otp: z.string().regex(/^\d{6}$/),
});

export const refreshSchema = z.strictObject({
  refresh_token: z.string().min(24).max(200).optional(),
});

export const diversionSchema = z.strictObject({
  divert: z.boolean().optional(),
  by_complaint: z.record(z.enum(complaints), z.boolean()).optional(),
});

export const resource = z
  .strictObject({
    available: z.int().min(0).max(200),
    total: z.int().min(1).max(200),
    icu: z.int().min(0).max(200),
    vents: z.int().min(0).max(200),
    nicu: z.int().min(0).max(200).optional(),
    ot: z.int().min(0).max(200).optional(),
    divert: z.boolean(),
    diversionByComplaint: z.record(z.string(), z.boolean()).optional(),
  })
  .refine((x) => x.available <= x.total);

export const signText = (
  id: string,
  leg: string,
  nonce: string,
  ts: number,
  device: string,
) => [id, leg, nonce, ts, device].join("|");

export const legType = (t: Trip) =>
  t.phase === "ON_SCENE" || t.phase === "TRANSPORTING"
    ? "TO_HOSPITAL"
    : "TO_SCENE";

export const alertMsgKey = (stage: Stage, dir: Direction) => {
  if (stage === "A1") return "a1.generic.v1";
  if (stage === "A3") return "a3.near.v1";
  if (stage === "CLEAR") return "clear.passed.v1";
  return `a2.${dir.toLowerCase()}.v1`;
};
