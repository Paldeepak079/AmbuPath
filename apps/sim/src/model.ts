import {
  type Trip,
  type Config,
  type Alert,
  type Direction,
} from "../../../packages/protocol/src/index.ts";
import {
  decide,
  fresh,
  type Encounter,
  corridor,
} from "../../../packages/core/src/engine.ts";
import {
  clamp,
  length,
  routeAtTime,
  timeAt,
} from "../../../packages/core/src/geo.ts";
export function random(seed: number) {
  return () => {
    let n = (seed = (seed + 0x6d2b79f5) | 0);
    n = Math.imul(n ^ (n >>> 15), n | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}
export function gaussian(seed: number) {
  const rng = random(seed);
  return (
    Math.sqrt(-2 * Math.log(Math.max(1e-9, rng()))) *
    Math.cos(2 * Math.PI * rng())
  );
}
export const assumptions = {
  urbanSpeed: 11.1,
  crawlSpeed: 2,
  fastSpeed: 22.2,
  delaySeconds: 4,
  yieldProbability: 0.72,
  audibleRange: 55,
  unalertedPenalty: 0.12,
  participation: 0.8,
};
export type RunState = {
  states: Map<number, Encounter>;
  trueS: number;
  lastFix: number;
  age: number;
  counter: number;
  alerted: Set<number>;
  sent: number;
  delay: number;
};
export function runState(t: Trip): RunState {
  return {
    states: new Map(),
    trueS: t.s,
    lastFix: t.s,
    age: 0,
    counter: t.sms,
    alerted: new Set(),
    sent: 0,
    delay: 0,
  };
}
export function startLeg(t: Trip, c: Config) {
  t.s = 0;
  t.stamp = t.elapsed;
  t.v = assumptions.urbanSpeed;
  t.eta = length(t.route) / t.v;
  t.L = corridor(t.v, 30, 4, false, c);
  t.gate = null;
  t.lastAlert = undefined;
  t.degraded = false;
  t.fixAge = 0;
}
export function prediction(t: Trip, c: Config) {
  const r = t.route,
    left = length(r) - t.s,
    v = Math.max(t.v, 1),
    time = timeAt(r, t.s),
    ratio = length(r) / r.duration / v;
  t.eta = Math.max(0, Math.round((r.duration - time) * ratio));
  t.gate = t.eta < c.lead ? null : routeAtTime(r, time + c.lead / ratio);
  if (!left) t.eta = 0;
}
export function eventInput(
  t: Trip,
  cfg: Config,
  gap: number,
  dir: Direction,
  u = 0,
  accuracy = 4,
) {
  const eta =
    ((timeAt(t.route, t.s + gap) - timeAt(t.route, t.s)) * length(t.route)) /
    t.route.duration /
    Math.max(1, t.v);
  return {
    gap,
    dir,
    v: t.v,
    u,
    L: t.L,
    reliable: !t.degraded,
    onPath: true,
    active: true,
    leg: t.leg,
    cfg,
    now: t.elapsed,
    eta,
    accuracy,
  };
}
export function tick(
  t: Trip,
  s: RunState,
  c: Config,
  allow = true,
  agents = 40,
) {
  const sec = t.elapsed - t.stamp;
  const f = t.faults,
    scenario = t.scenario;
  const outage = f.link || (scenario === 7 && sec >= 90 && sec < 190);
  const noisy = f.noise || (scenario === 6 && sec >= 80 && sec < 160);
  const congested = f.congestion || scenario === 2;
  const target = congested
    ? assumptions.crawlSpeed
    : scenario === 3
      ? assumptions.fastSpeed
      : scenario === 14
        ? Math.min(22, 3 + sec * 0.05)
        : assumptions.urbanSpeed;
  const rng = random(t.seed + Math.floor(s.trueS / 200));
  const yieldSuccess = rng() < assumptions.yieldProbability;
  const density = congested ? 0.8 : 0.38;
  const closeRange = assumptions.audibleRange / target;
  const reactionTime =
    t.mode === "BASELINE" ? closeRange : Math.max(closeRange, t.L / target);
  const blocked =
    rng() < density &&
    (!yieldSuccess || reactionTime < assumptions.delaySeconds + 2);
  const velocity = target * (blocked ? 1 - assumptions.unalertedPenalty : 1);
  s.trueS = Math.min(length(t.route), s.trueS + velocity);
  s.age = outage ? s.age + 1 : 0;
  if (t.convoy) {
    t.convoy.v = velocity * 0.985;
    t.convoy.s = Math.max(0, Math.min(s.trueS - 85, t.convoy.s + t.convoy.v));
  }
  t.fixAge = s.age;
  t.noise = noisy ? 75 : 4;
  t.degraded = s.age >= 10 || noisy;
  t.v = 0.7 * t.v + 0.3 * velocity;
  const sigma = noisy ? 75 : 1.5;
  if (!outage) {
    s.lastFix = clamp(
      s.trueS + gaussian(t.seed + sec) * sigma,
      0,
      length(t.route),
    );
    s.delay = 0;
  }
  t.s = outage ? s.lastFix + Math.max(0, s.age - s.delay) * t.v : s.lastFix;
  t.s = clamp(t.s, 0, length(t.route));
  t.L = corridor(t.v, congested ? 6 : 30, t.noise, scenario === 3, c);
  prediction(t, c);
  const events: { id: number; alert: Alert }[] = [];
  const sendSms = outage && s.age >= 10 && (s.age - 10) % 30 === 0;
  if (allow && t.mode === "AMBUPATH") {
    const len = length(t.route);
    for (let id = 0; id < agents; id++) {
      if (id && random(t.seed * 79 + id)() > assumptions.participation)
        continue;
      if ((f.dropout || (scenario === 8 && sec > 100 && sec < 210)) && !id)
        continue;
      const other = random(id + t.seed);
      const origin = id
        ? len * other()
        : Math.min(len * 0.77, Math.max(len * 0.48, 3500));
      const speed = id && id % 4 ? other() * 3 : 0;
      const at = origin + speed * sec;
      if (at >= len && !s.states.has(id)) continue;
      const gap = at - t.s;
      const dir =
        scenario === 4 && !id
          ? "CROSS"
          : scenario === 15 && !id
            ? "ONCOMING"
            : "SAME";
      const param = {
        ...eventInput(t, c, gap, dir, speed),
        divided: scenario === 15,
      };
      const before = s.states.get(id) ?? fresh();
      if ((gap < -50 && !before.a1) || (before.cleared && gap <= 0)) continue;
      const next = decide(before, param);
      s.states.set(id, next.state);
      for (const alert of next.events) {
        t.counts[alert.stage]++;
        events.push({ id, alert });
        if (id === 0) t.lastAlert = alert;
      }
    }
  }
  return { events, arrived: s.trueS >= length(t.route), sendSms };
}
