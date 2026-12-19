import { test, expect, describe } from "vitest";
import fc from "fast-check";
import {
  defaults,
  type Point,
  type Route,
  type Triage,
  complaints,
} from "../packages/protocol/src/index.ts";
import {
  decide,
  corridor,
  fresh,
  reach,
  Fatigue,
  type Input,
} from "../packages/core/src/engine.ts";
import {
  direction,
  project,
  length,
  distance,
  hash,
  neighbours,
  bbox,
  hotCells,
  hotCellsForRoutes,
  position,
  timeAt,
  routeAtTime,
  posterior,
} from "../packages/core/src/geo.ts";
import { hospitals } from "../infra/seeds/delhi.ts";
import { rank, rules } from "../packages/core/src/hospital.ts";
import { tick, runState, random } from "../apps/sim/src/model.ts";
import { packs, message } from "../apps/pwa/src/voice.ts";
import type { Trip } from "../packages/protocol/src/index.ts";
const points: Point[] = [
  [77.21, 28.58],
  [77.21, 28.61],
  [77.21, 28.65],
];
const testRoute: Route = {
  points,
  distances: [
    0,
    distance(points[0], points[1]),
    distance(points[0], points[2]),
  ],
  times: [0, 300, 700],
  duration: 700,
  source: "OSRM",
  steps: [],
};
const input: Input = {
  gap: 210,
  v: 11,
  u: 0,
  L: 275,
  dir: "SAME",
  reliable: true,
  active: true,
  onPath: true,
  leg: "l",
  now: 1,
  cfg: defaults,
};
const run = (v: Partial<Input> = {}, state = fresh()) =>
  decide(state, { ...input, ...v });
describe("corridor and timing", () => {
  test.each([
    [5, 200],
    [10, 200],
    [20, 200],
    [30, 208],
    [40, 278],
    [50, 347],
    [60, 417],
    [80, 500],
  ])("%d km/h", (v, m) => expect(Math.round(corridor(v / 3.6))).toBe(m));
  test("congestion, poor accuracy, high-speed cap and crawl", () => {
    expect(corridor(10, 15, 4)).toBe(300);
    expect(corridor(2, 0, 90)).toBe(200);
    expect(corridor(11, 0, 20, true)).toBe(452.5);
    expect(run({ gap: 560, v: 2, L: 200 }).events[0].stage).toBe("A1");
    expect(run({ gap: 640, v: 2, L: 200 }).events).toHaveLength(0);
  });
  test("A1 window and late catch-up", () => {
    expect(run({ gap: 3437 }).events.map((e) => e.stage)).toEqual(["A1"]);
    expect(run({ gap: 3438 }).events).toHaveLength(0);
    expect(run({ gap: 750 }).events[0].ttr).toBe(68);
  });
  test("velocity and heading", () => {
    expect(reach(200, 10, -10)).toBe(10);
    expect(reach(100, 10, 10)).toBe(Infinity);
    expect(direction(5, 350)).toBe("SAME");
    expect(direction(null, 80)).toBe("AMBIGUOUS");
    expect(direction(90, 180)).toBe("CROSS");
    expect(direction(0, 180)).toBe("ONCOMING");
    expect(run({ u: 12 }).events).toHaveLength(0);
    expect(run({ dir: "ONCOMING", divided: true }).events).toHaveLength(0);
  });
  test("no duplicate near alerts until confirmed exit and genuine re-entry", () => {
    const a = run({ gap: 90 });
    expect(a.events.map((e) => e.stage)).toEqual(["A1", "A2", "A3"]);
    expect(run({ gap: 90 }, a.state).events).toHaveLength(0);
    const jitter = run({ gap: 331, now: 2 }, a.state);
    expect(jitter.events).toHaveLength(0);
    expect(run({ gap: 220, now: 3 }, jitter.state).events).toHaveLength(0);
    const exit = run({ gap: 340, now: 5 }, jitter.state);
    expect(exit.events[0].stage).toBe("CLEAR");
    expect(
      run({ gap: 90, now: 6 }, exit.state).events.map((e) => e.stage),
    ).toEqual(["A2", "A3"]);
    expect(run({ gap: -80 }, a.state).events[0].stage).toBe("CLEAR");
    expect(run({ confidence: 0.09 }, a.state).events[0].stage).toBe("CLEAR");
  });
  test("never issue A2 or A3 on stale, ambiguous or poor location", () => {
    for (const safety of [
      { reliable: false },
      { accuracy: 55 },
      { dir: "AMBIGUOUS" as const },
    ]) {
      expect(run({ gap: 15, ...safety }).events.map((e) => e.stage)).toEqual([
        "A1",
      ]);
    }
  });
  test("cooldowns permit higher priority", () => {
    const f = new Fatigue();
    expect(f.allow("x", "a", 0, 1)).toBe(true);
    expect(f.allow("x", "b", 10, 1)).toBe(false);
    expect(f.allow("x", "b", 12, 2)).toBe(true);
  });
  test("bounds for every speed and accuracy", () =>
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 80 }),
        fc.integer({ min: 0, max: 500 }),
        (v, a) => {
          const L = corridor(v, 10, a);
          return L >= 200 && L <= (v <= 12 ? 300 : 500);
        },
      ),
    ));
});
describe("road geometry and geohash", () => {
  test("projection and arc-length time integration round-trip", () =>
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 7700 }), (s) => {
        const p = position(testRoute, s);
        const q = project(testRoute, p);
        return (
          Math.abs(q.at - s) < 0.01 &&
          q.lateral < 0.01 &&
          Math.abs(routeAtTime(testRoute, timeAt(testRoute, s)) - s) < 0.01
        );
      }),
    ));
  test("inside geohash, symmetric neighbours", () =>
    fc.assert(
      fc.property(
        fc.integer({ min: -80000, max: 80000 }),
        fc.integer({ min: -178000, max: 178000 }),
        (i, j) => {
          const p: Point = [j / 1000, i / 1000],
            h = hash(p, 7),
            [a, , b] = bbox(h);
          return (
            a[0] <= p[0] &&
            a[1] <= p[1] &&
            b[0] >= p[0] &&
            b[1] >= p[1] &&
            neighbours(h).every((n) => neighbours(n).includes(h))
          );
        },
      ),
    ));
  test("hot cell coverage, multi-branch posteriors and high-latitude neighbours", () => {
    const cells = hotCells(testRoute, 0, 4200, 10);
    expect(cells[hash(points[0])]).toBe(1);
    expect(cells[hash(points[1])]).toBe(5);
    const other = {
      ...testRoute,
      points: points.map(([x, y]) => [x + 0.05, y] as Point),
    };
    expect(posterior([other, testRoute], points)[0]).toBeLessThan(0.1);
    const multiIncluded = hotCellsForRoutes([testRoute, other], [0.6, 0.4], 0, 1000, 10);
    expect(multiIncluded[hash(other.points[0])]).toBeDefined();
    const multiExcluded = hotCellsForRoutes([testRoute, other], [0.85, 0.15], 0, 1000, 10);
    expect(multiExcluded[hash(other.points[0])]).toBeUndefined();
    const london: Route = {
      ...testRoute,
      points: [
        [-0.1276, 51.5072],
        [-0.118, 51.515],
      ],
      distances: [0, 1100],
      times: [0, 100],
      duration: 100,
    };
    const lonCells = hotCells(london, 0, 1100, 10);
    for (const n of neighbours(hash(london.points[0])))
      expect(lonCells[n]).toBeDefined();
  });
});
describe("hospital matching", () => {
  test.each(complaints)("excludes missing capabilities for %s", (complaint) => {
    const tr: Triage = {
      complaint,
      category: "IMMEDIATE",
      age: "ADULT",
      sex: "U",
      flags: [],
    };
    const now = Date.now();
    const capable = {
      ...hospitals[0],
      available: 4,
      caps: ["ED", ...rules[complaint][0]],
    };
    const result = rank(
      tr,
      [capable, { ...hospitals[1], caps: [] }],
      { [capable.id]: 100, [hospitals[1].id]: 10 },
      [],
      now,
    );
    expect(result[0].id).toBe(capable.id);
    expect(result[0].excluded).toEqual([]);
    expect(result[1].excluded).toContain("Missing ED");
  });
  test("staleness, zero capacity, diversion and exclusion after refusal", () => {
    const hs = hospitals.slice(0, 3).map((h) => ({ ...h, updated: 0 }));
    hs[0].available = 0;
    hs[1].divert = true;
    const rs = rank(
      {
        complaint: "GENERAL_MEDICAL",
        category: "URGENT",
        age: "ADULT",
        sex: "U",
        flags: [],
      },
      hs,
      Object.fromEntries(hs.map((h) => [h.id, 60])),
      [hs[2].id],
      Date.now(),
    );
    expect(rs.every((r) => r.excluded.length && r.warnings.length)).toBe(true);
    expect(rs[0].warnings[0]).toContain("unverified");
    expect(rs[0].components[3]).toBe(0);
    const perComplaint = rank(
      {
        complaint: "TRAUMA",
        category: "IMMEDIATE",
        age: "ADULT",
        sex: "U",
        flags: [],
      },
      [
        {
          ...hospitals[0],
          divert: false,
          diversionByComplaint: { TRAUMA: true },
          updated: Date.now(),
        },
      ],
      { [hospitals[0].id]: 100 },
      [],
      Date.now(),
    );
    expect(perComplaint[0].excluded).toContain("On TRAUMA diversion");
  });
});
describe("seeded models", () => {
  function simulate(scenario: number) {
    const t = {
      route: testRoute,
      scenario,
      v: 11,
      s: 0,
      seed: 42,
      elapsed: 0,
      stamp: 0,
      leg: "scene",
      mode: "AMBUPATH",
      counts: { A1: 0, A2: 0, A3: 0, CLEAR: 0 },
      faults: {},
      sms: 0,
    } as Trip;
    const m = runState(t);
    const rows = [];
    let degraded = false;
    while (m.trueS < length(testRoute) && t.elapsed < 6000) {
      t.elapsed++;
      const step = tick(t, m, defaults, true, 8);
      if (t.degraded) {
        degraded = true;
        expect(
          step.events.every((e) => !["A2", "A3"].includes(e.alert.stage)),
        ).toBe(true);
      }
      for (const e of step.events) rows.push([t.elapsed, e.id, e.alert.stage]);
    }
    return { rows, counts: t.counts, degraded, duration: t.elapsed };
  }
  test.each([1, 2, 3, 4, 6, 7, 8, 14, 15])(
    "scenario %d repeats exactly",
    (scenario) => {
      const a = simulate(scenario);
      expect(a).toEqual(simulate(scenario));
      expect(a.counts.A1).toBeGreaterThan(0);
      expect(a.degraded).toBe([6, 7].includes(scenario));
    },
  );
  test("two independent seeds differ", () =>
    expect(random(11)()).not.toBe(random(12)()));
  test("voice packs cover each direction and convoy collapse", () => {
    for (const dir of ["SAME", "CROSS", "ONCOMING"] as const) {
      const a = run({ dir }).events.find((a) => a.stage === "A2")!;
      expect(message(a, "hi")).toBe(packs.hi.strings[dir]);
      expect(message(a, "en")).toBe(packs.en.strings[dir]);
      expect(message({ ...a, convoyCount: 2 }, "en")).toContain("2 ambulances");
      expect(message({ ...a, convoyCount: 2 }, "hi")).toContain("2 एम्बुलेंस");
    }
  });
});
