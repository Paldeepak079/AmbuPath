import {
  alertMsgKey,
  defaults,
  type Alert,
  type Direction,
  type Config,
  type Stage,
} from "../../protocol/src/index.ts";
import { clamp } from "./geo.ts";
export function corridor(
  v: number,
  traffic = 30,
  accuracy = 0,
  fast = false,
  c = defaults,
) {
  const speed = Math.max(1, v),
    m = 1 + 0.5 * clamp(1 - traffic / 30, 0, 1);
  return clamp(
    speed * c.action * m + Math.min(2 * accuracy, 50),
    200,
    fast || speed > 12 ? c.extent : 300,
  );
}
export function reach(gap: number, v: number, u: number) {
  return u >= v ? Infinity : gap / Math.max(1, v - u);
}
export type Encounter = {
  a1: boolean;
  a2: boolean;
  a3: boolean;
  cleared: boolean;
  out: number;
  entry: number;
};
export const fresh = (): Encounter => ({
  a1: false,
  a2: false,
  a3: false,
  cleared: false,
  out: 0,
  entry: 0,
});
export type Input = {
  gap: number;
  v: number;
  u: number;
  L: number;
  dir: Direction;
  reliable: boolean;
  onPath: boolean;
  active: boolean;
  leg: string;
  cfg: Config;
  now: number;
  eta?: number;
  divided?: boolean;
  confidence?: number;
  accuracy?: number;
  provenance?: "LIVE" | "SIMULATED";
};
export function decide(previous: Encounter, input: Input) {
  const e = { ...previous },
    events: Alert[] = [];
  const {
    gap,
    v,
    u,
    L,
    dir,
    reliable,
    onPath,
    active,
    leg,
    cfg,
    now,
    divided,
    confidence = 1,
    accuracy = 4,
    provenance = "SIMULATED",
  } = input;
  const ttr = reach(gap, v, u),
    eta = input.eta ?? ttr;
  function emit(stage: Stage) {
    events.push({
      stage,
      dir,
      gap: Math.max(0, Math.round(gap)),
      ttr: Number.isFinite(ttr) ? Math.max(0, Math.round(ttr)) : 0,
      L: Math.round(L),
      leg,
      encounter: e.entry,
      degraded: !reliable,
      cfg: cfg.version,
      msgKey: alertMsgKey(stage, dir),
      provenance,
    });
  }
  const allowed =
    onPath && !(divided && dir === "ONCOMING") && confidence >= 0.1;
  const passed = gap <= -50;
  if (
    !active ||
    (reliable && (passed || !allowed || (gap > 1.2 * L && e.a2)))
  ) {
    if (active && !passed && confidence >= 0.1) {
      if (!e.out) e.out = now || 0.001;
      if (now - e.out < 3) return { events, state: e };
    }
    if (!e.cleared && (e.a1 || e.a2 || e.a3)) {
      emit("CLEAR");
      e.cleared = true;
      e.a2 = false;
      e.a3 = false;
      e.entry++;
    }
    return { events, state: e };
  }
  if (reliable) e.out = 0;
  if (!allowed || gap <= 0 || confidence < 0.3 || !Number.isFinite(ttr))
    return { events, state: e };
  const width = reliable ? L : Math.min(cfg.extent, L + 2 * v * 15);
  if (
    !e.a1 &&
    (eta <= cfg.lead + (v < 10 / 3.6 ? 0 : width / (2 * Math.max(v, 1))) ||
      gap <= L)
  ) {
    e.a1 = true;
    emit("A1");
  }
  if (!reliable || accuracy > 50 || dir === "AMBIGUOUS")
    return { events, state: e };
  if (gap <= L && !e.a2) {
    e.a2 = true;
    e.cleared = false;
    emit("A2");
  }
  if (!e.a3 && (gap <= 100 || ttr <= 10)) {
    e.a3 = true;
    e.cleared = false;
    emit("A3");
  }
  return { events, state: e };
}
export class Fatigue {
  private hits = new Map<
    string,
    { when: number; leg: string; priority: number }[]
  >();
  allow(id: string, leg: string, time: number, priority: number) {
    const prior = (this.hits.get(id) ?? []).filter((e) => time - e.when < 3600);
    if (
      prior.length >= 6 ||
      prior.some(
        (e) => e.leg !== leg && time - e.when < 60 && e.priority >= priority,
      )
    )
      return false;
    this.hits.set(id, [...prior, { leg, when: time, priority }]);
    return true;
  }
  erase(id: string) {
    this.hits.delete(id);
  }
}
