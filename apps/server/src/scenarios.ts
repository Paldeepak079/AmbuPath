import { generateKeyPairSync, createPublicKey } from "node:crypto";
import type { Trip } from "../../../packages/protocol/src/index.ts";
import { verifyFrame, encode, type Frame } from "./sms.ts";
import { simulatorKey } from "./trust.ts";
import { loadSample, measure } from "../../sim/src/experiments.ts";
import { db, audit } from "./storage.ts";
import {
  length,
  position,
  posterior,
  project,
} from "../../../packages/core/src/geo.ts";
import { match } from "./routing.ts";
export function rejectionProbe(replay: boolean) {
  const sample: Frame = {
    device: 1,
    ts: 10000,
    type: 1,
    counter: 12,
    point: [77.21, 28.62],
    speed: 8,
    heading: 170,
    incident: 1,
    status: 1,
    flags: 1,
  };
  const text = encode(
    sample,
    replay
      ? simulatorKey
      : generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
  );
  const read = { high: 0, bits: 0 };
  const check = () =>
    verifyFrame(text, createPublicKey(simulatorKey), 1, 1, read, 10000);
  if (replay) check();
  try {
    check();
  } catch (e) {
    const message = (e as Error).message;
    if (message === (replay ? "REPLAY_DETECTED" : "SIGNATURE_INVALID"))
      return message;
    throw e;
  }
  throw Error("Expected invalid sample to be rejected");
}
export async function lab(t: Trip) {
  const scenario = t.scenario;
  const log = (text: string) => t.timeline.unshift({ at: t.elapsed, text });
  if ([9, 10].includes(scenario)) {
    const action = rejectionProbe(scenario === 10);
    await audit("sim", action, t.id, { test: true });
    log(
      scenario === 9
        ? "Unrecognised ambulance signature rejected"
        : "Duplicate signed SMS rejected",
    );
  }
  if (scenario === 13) {
    const sample = loadSample(t.route, t.seed);
    log(
      "Engine only · 20 incidents, 10k slots · " +
        sample.p95ms +
        " ms p95 over " +
        sample.ticks +
        " ticks",
    );
    t.load = sample;
  }
  if (scenario === 11) {
    t.convoy = { s: 0, v: 0 };
    log("Two simulated ambulances · nearest response leads the alert");
  }
  if (scenario === 5 && t.options.length > 1) {
    // Locate an actual divergence before moving onto a different OSRM route.
    const alt = t.options[1];
    for (let s = 120; s < length(alt); s += 40) {
      const p = position(alt, s);
      const q = project(t.route, p);
      if (q.lateral > 60 && q.at > 0) {
        t.forkAt = q.at;
        t.alternateAt = s;
        break;
      }
    }
  }
  const run = measure(t.route, scenario, t.seed, "AMBUPATH"),
    baseline = measure(t.route, scenario, t.seed, "BASELINE");
  t.comparison = {
    withAlerts: run.seconds,
    baseline: baseline.seconds,
    hash: run.hash,
  };
  if (t.runId)
    await db.query(
      "INSERT INTO sim_metrics(run_id,metric,value,unit) VALUES($1,'primary_leg_model',$2,'s'),($1,'primary_leg_baseline',$3,'s')",
      [t.runId, run.seconds, baseline.seconds],
    );
}
export async function deviate(t: Trip) {
  const alt = t.options[1];
  const trace = [0, 30, 60, 90].map((d) => position(alt, t.alternateAt! + d));
  const snapped = await match(trace).catch(() => trace);
  t.posteriors = posterior(t.options, snapped.length ? snapped : trace, 20);
  t.s = t.alternateAt! + 90;
  t.route = alt;
  t.forkAt = undefined;
}
