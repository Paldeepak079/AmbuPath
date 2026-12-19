import { test, expect } from "vitest";
import { rejectionProbe } from "../apps/server/src/scenarios.ts";
import { measure, loadSample } from "../apps/sim/src/experiments.ts";
import { type Route } from "../packages/protocol/src/index.ts";
const route: Route = {
  points: [
    [77.21, 28.56],
    [77.21, 28.635],
  ],
  distances: [0, 8339],
  times: [0, 750],
  duration: 750,
  source: "OSRM",
  steps: [],
};
test("S09 and S10 validation drills reject invalid device and reused frame", () => {
  expect(rejectionProbe(false)).toBe("SIGNATURE_INVALID");
  expect(rejectionProbe(true)).toBe("REPLAY_DETECTED");
});
test("S13 measures all isolated actors", () => {
  const sample = loadSample(route, 42, 3);
  expect(sample.incidents).toBe(20);
  expect(sample.slots).toBe(10000);
  expect(sample.events).toBeGreaterThan(0);
});
test("paired benchmark has repeatable event hash and silent baseline", () => {
  const run = measure(route, 1, 10, "AMBUPATH");
  expect(run.hash).toBe(measure(route, 1, 10, "AMBUPATH").hash);
  expect(measure(route, 1, 10, "BASELINE").counts.A1).toBe(0);
  expect(run.driverNearSeconds).toBeGreaterThan(15);
  expect(run.invalid + run.duplicate).toBe(0);
});
