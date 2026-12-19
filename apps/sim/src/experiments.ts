import {
  type Route,
  type Trip,
  defaults,
  type Alert,
  type Config,
} from "../../../packages/protocol/src/index.ts";
import { length } from "../../../packages/core/src/geo.ts";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { runState, tick } from "./model.ts";
export function fixture(
  route: Route,
  scenario: number,
  seed: number,
  mode: Trip["mode"],
): Trip {
  return {
    id: "benchmark",
    ref: "LAB-01",
    ambulance: "benchmark",
    scene: "Barakhamba Road",
    location: route.points.at(-1)!,
    phase: "EN_ROUTE_SCENE",
    request: null,
    auto: true,
    created: 0,
    leg: "leg-1",
    route,
    options: [route],
    posteriors: [1],
    s: 0,
    elapsed: 0,
    stamp: 0,
    v: 11.1,
    speed: 1,
    eta: route.duration,
    L: 0,
    gate: null,
    fixAge: 0,
    degraded: false,
    noise: 0,
    sms: 0,
    scenario,
    seed,
    paused: false,
    rank: [],
    declined: [],
    faults: {
      link: false,
      noise: false,
      congestion: false,
      dropout: false,
      delay: false,
    },
    counts: { A1: 0, A2: 0, A3: 0, CLEAR: 0 },
    timeline: [],
    provenance: "SIMULATED",
    version: 1,
    mode,
  };
}
export function measure(
  route: Route,
  scenario: number,
  seed: number,
  mode: Trip["mode"],
  cfg: Config = defaults,
) {
  const t = fixture(route, scenario, seed, mode);
  const model = runState(t);
  const log: [number, number, Alert][] = [];
  const active = new Set<string>();
  let duplicate = 0,
    loss = 0,
    invalid = 0,
    advance: number | undefined,
    near: number | undefined,
    pass: number | undefined,
    frames = 0;
  while (model.trueS < length(route) && t.elapsed < 10000) {
    t.elapsed++;
    const step = tick(t, model, cfg);
    if (step.sendSms) frames++;
    if (t.degraded) loss++;
    if (
      pass === undefined &&
      model.trueS >=
        Math.min(length(route) * 0.77, Math.max(length(route) * 0.48, 3500))
    )
      pass = t.elapsed;
    for (const { id, alert } of step.events) {
      const key = id + "-" + alert.stage + "-" + alert.encounter;
      if (active.has(key)) duplicate++;
      active.add(key);
      if (t.degraded && (alert.stage === "A2" || alert.stage === "A3"))
        invalid++;
      if (!id && alert.stage === "A1") advance = t.elapsed;
      if (!id && alert.stage === "A2") near = t.elapsed;
      log.push([t.elapsed, id, alert]);
    }
  }
  const hash = createHash("sha256").update(JSON.stringify(log)).digest("hex");
  return {
    scenario,
    seed,
    mode,
    configVersion: cfg.version,
    seconds: t.elapsed,
    counts: t.counts,
    degradedSeconds: loss,
    smsFrames: frames,
    duplicate,
    invalid,
    hash,
    driverAdvanceSeconds: pass && advance ? pass - advance : null,
    driverNearSeconds: pass && near ? pass - near : null,
  };
}
export function loadSample(route: Route, seed: number, steps = 60) {
  const runs = Array.from({ length: 20 }, (_, i) => {
    const t = fixture(route, 1, seed + i, "AMBUPATH");
    return { t, s: runState(t) };
  });
  const ms: number[] = [];
  let events = 0;
  for (let i = 0; i < steps; i++) {
    const start = performance.now();
    for (const { t, s } of runs) {
      t.elapsed++;
      events += tick(t, s, defaults, true, 500).events.length;
    }
    ms.push(performance.now() - start);
  }
  ms.sort((a, b) => a - b);
  return {
    scope: "in-process engine only, no storage, signing or transport",
    slots: 10000,
    incidents: runs.length,
    ticks: steps,
    events,
    p95ms: +ms[Math.ceil(steps * 0.95) - 1].toFixed(2),
  };
}
