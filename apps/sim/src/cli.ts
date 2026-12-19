import { routes } from "../../server/src/routing.ts";
import {
  base,
  scenes,
  defaults,
} from "../../../packages/protocol/src/index.ts";
import { measure, loadSample } from "./experiments.ts";
import { assumptions } from "./model.ts";
import { writeFileSync, mkdirSync } from "node:fs";
import { strict as assert } from "node:assert";
const [route] = await routes(base, scenes[0].point);
const seed = Number(process.env.SEED || 42);
const reports = [1, 2, 3, 4, 6, 7, 8, 14, 15].map((n) => {
  const a = measure(route, n, seed, "AMBUPATH"),
    baseline = measure(route, n, seed, "BASELINE");
  assert.deepEqual(measure(route, n, seed, "AMBUPATH"), a);
  assert.equal(a.duplicate, 0);
  assert.equal(a.invalid, 0);
  return {
    ...a,
    baselineSeconds: baseline.seconds,
    deltaSeconds: baseline.seconds - a.seconds,
  };
});
const load = loadSample(route, seed, Number(process.env.LOAD_TICKS || 60));
const sweeps = [1, 2, 3, 14].flatMap((s) =>
  [20, 25, 30].flatMap((action) =>
    [400, 500].map((extent) => ({
      action,
      extent,
      ...measure(route, s, seed, "AMBUPATH", { ...defaults, action, extent }),
    })),
  ),
);
const report = {
  notice: "Simulation results are model-conditional. No field measurements.",
  provenance: "SIMULATED",
  scope: "one travel leg, fixed primary route, no external delivery",
  seed,
  assumptions,
  config: defaults,
  reports,
  load,
  sweeps,
};
mkdirSync(".artifacts", { recursive: true });
writeFileSync(".artifacts/scenarios.json", JSON.stringify(report, null, 2));
console.log(report.notice);
console.table(
  reports.map(
    ({
      scenario,
      seconds,
      driverAdvanceSeconds,
      driverNearSeconds,
      duplicate,
      invalid,
      degradedSeconds,
    }) => ({
      scenario,
      seconds,
      driverAdvanceSeconds,
      driverNearSeconds,
      duplicate,
      invalid,
      degradedSeconds,
    }),
  ),
);
console.log(load, "Report written to .artifacts/scenarios.json");
