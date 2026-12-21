import { strict as assert } from "node:assert";
import {
  evaluateAhead,
  forwardMatch,
} from "../../../packages/core/src/ahead.ts";
import { corridor } from "../../../packages/core/src/engine.ts";
import { position, project } from "../../../packages/core/src/geo.ts";
import type {
  Config,
  Fix,
  Point,
  Route,
} from "../../../packages/protocol/src/index.ts";
import { roadIndex } from "../../server/src/road-index.ts";

// Controlled variations on a single eligible fix on the Sansad Marg route.
// Only the adjacent street is synthetic. Use the same spatial index as the server.
export function simulateDeliveryCases(route: Route, config: Config) {
  const now = 100_000;
  const at = (metres: number) => {
    const point = position(route, metres);
    return {
      point,
      heading: project(route, point).heading,
      speed: 4,
      accuracy: 3,
      ts: now,
    };
  };
  const ambulance = { ...at(102), speed: 10 };
  const origin = forwardMatch(route, ambulance, now);
  assert.ok(origin, "The ambulance must match the test route");
  const extent = corridor(
    ambulance.speed,
    30,
    ambulance.accuracy,
    false,
    config,
  );
  const driver = at(175);
  // About five metres east, inside the seven-metre matching tolerance.
  const east = ([lng, lat]: Point): Point => [lng + 0.00005, lat];
  const closer = roadIndex([route.points.map(east)]);
  const evaluate = (fix: Fix) =>
    evaluateAhead(route, origin, fix, extent, now, closer);
  assert.ok(evaluate(driver).gap, "The unmodified driver must be eligible");
  return {
    "S-1": evaluate({ ...driver, heading: (driver.heading + 180) % 360 }).code,
    "S-2": evaluate({ ...driver, point: east(driver.point) }).code,
    "S-3": evaluate(at(origin.at + extent + 1)).code,
    "S-4": evaluate({ ...driver, ts: now - 8_000 }).code,
  };
}
