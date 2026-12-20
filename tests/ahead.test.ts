import { describe, expect, test } from "vitest";
import {
  aheadGap,
  AheadEncounters,
  forwardMatch,
} from "../packages/core/src/ahead.ts";
import { position } from "../packages/core/src/geo.ts";
import { roadIndex, nearerStreet } from "../apps/server/src/road-index.ts";
import {
  crewAheadKey,
  isCrewAhead,
  type Alert,
  type Fix,
  type Route,
} from "../packages/protocol/src/index.ts";
import { message } from "../apps/pwa/src/voice.ts";

const route: Route = {
  source: "OSRM",
  duration: 60,
  steps: [],
  times: [0, 20, 40, 60],
  distances: [0, 200, 400, 600],
  points: [
    [77, 28],
    [77, 28.0018],
    [77.00203, 28.0018],
    [77.00203, 28],
  ],
};
const now = 1_000_000;
const fix = (at: number, change: Partial<Fix> = {}): Fix => ({
  point: position(route, at),
  heading: at < 200 ? 358 : at < 400 ? 90 : 180,
  accuracy: 4,
  ts: now - 500,
  speed: 5,
  ...change,
});
const match = (at: number, change?: Partial<Fix>) =>
  forwardMatch(route, fix(at, change), now);
const origin = match(150)!;
describe("forward route targeting", () => {
  test("uses each local bearing through bends and wraparound", () => {
    expect(aheadGap(origin, match(320)!, 200)).toBeCloseTo(170);
    expect(aheadGap(origin, match(415)!, 300)).toBeCloseTo(265);
    expect(match(300, { heading: 0 })).toBeNull();
  });
  test("excludes behind, overlapping uncertainty, and beyond the active road distance", () => {
    for (const d of [10, 150, 157, 351, 550])
      expect(aheadGap(origin, match(d)!, 200)).toBeNull();
    expect(aheadGap(origin, match(349)!, 200)).toBeCloseTo(199);
    expect(match(600)).toBeNull();
  });
  test.each([
    { heading: 180 },
    { heading: 90 },
    { heading: null },
    { speed: 0 },
    { accuracy: 11 },
    { ts: now - 8000 },
    { ts: now + 1500 },
    { point: [77.00012, 28.0016] as [number, number] },
  ])("rejects an unreliable or misaligned fix %j", (bad) => {
    expect(match(180, bad)).toBeNull();
  });
  test("rejects a closer parallel road within the lateral tolerance, even across grid cells", () => {
    const closer = roadIndex([
      [
        [77.00005, 28],
        [77.00005, 28.005],
      ],
    ]);
    const point: [number, number] = [77.00005, 28.0012];
    expect(match(180, { point: [77.00005, 28.001798] })).toBeNull();
    const q = match(180, { point })!;
    expect(q.lateral).toBeLessThan(7);
    expect(closer(point, q.lateral)).toBe(true);
    expect(closer([77, 28.001], 0)).toBe(false);
    expect(nearerStreet([77.2182, 28.631], 4)).toBeTypeOf("boolean");
  });
  test("requires verified exit and a new match before another crew alert", () => {
    const e = new AheadEncounters();
    expect(e.claim("a")).toBe(true);
    expect(e.claim("a")).toBe(false);
    expect(e.claim("b")).toBe(true);
    e.observe("a", now, true);
    e.observe("a", now + 2000, false);
    e.observe("a", now + 4000, true);
    expect(e.claim("a")).toBe(false);
    e.observe("a", now + 20000, true);
    expect(e.claim("a")).toBe(false);
    e.observe("a", now + 23100, true);
    expect(e.claim("a")).toBe(true);
    expect(e.claim("b")).toBe(false);
  });
});
test("localized crew call has a separate signed high priority message key", () => {
  const alert: Alert = {
    stage: "A2",
    msgKey: crewAheadKey,
    priority: "high",
    dir: "SAME",
    leg: "leg",
    gap: 150,
    ttr: 15,
    L: 200,
    encounter: 0,
    cfg: 1,
    degraded: false,
    provenance: "LIVE",
  };
  expect(isCrewAhead(alert)).toBe(true);
  expect(message(alert, "en")).toBe(
    "Ambulance approaching behind you — please clear the lane",
  );
  expect(message(alert, "hi")).toBe(
    "पीछे से एम्बुलेंस आ रही है — कृपया रास्ता खाली करें।",
  );
  expect(message({ ...alert, priority: undefined }, "en")).toContain(
    "Keep left",
  );
  expect(isCrewAhead({ ...alert, dir: "ONCOMING" })).toBe(false);
});
