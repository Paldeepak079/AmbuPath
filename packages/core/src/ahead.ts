import {
  crewAheadKey,
  type Alert,
  type Fix,
  type Route,
} from "../../protocol/src/index.ts";
import { length, project } from "./geo.ts";

// A crew request must never widen its search to compensate for poor GPS.
export const freshAhead = (ts: number, now: number) =>
  now - ts >= -1000 && now - ts < 8000;

function checkFix(route: Route, fix: Fix, now: number) {
  if (!freshAhead(fix.ts, now))
    return { reason: "Unreliable GPS", code: "dropped-stale" } as const;
  if (fix.accuracy > 10)
    return { reason: "Unreliable GPS", code: "dropped-accuracy" } as const;
  if (fix.heading == null)
    return { reason: "Unreliable GPS", code: "dropped-heading" } as const;
  if (fix.speed < 1.39)
    return { reason: "Unreliable GPS", code: "dropped-speed" } as const;
  const q = project(route, fix.point);
  const error = Math.abs(((fix.heading - q.heading + 540) % 360) - 180);
  if (error >= 135 && q.lateral <= 15)
    return { reason: "Opposite direction", code: "dropped-heading" } as const;
  if (q.lateral > 7 || q.at >= length(route))
    return { reason: "Off route", code: "dropped-geometry" } as const;
  if (error > 30)
    return { reason: "Heading mismatch", code: "dropped-heading" } as const;
  return { at: q.at, lateral: q.lateral, accuracy: fix.accuracy, ts: fix.ts };
}

export function forwardMatch(route: Route, fix: Fix, now: number) {
  const result = checkFix(route, fix, now);
  return "reason" in result ? null : result;
}

export type RouteMatch = NonNullable<ReturnType<typeof forwardMatch>>;

export function aheadGap(
  origin: RouteMatch,
  driver: RouteMatch,
  extent: number,
) {
  const gap = driver.at - origin.at;
  // If the two error circles overlap we cannot establish who is in front.
  return gap > origin.accuracy + driver.accuracy && gap <= extent ? gap : null;
}

// Live delivery and the isolated test both evaluate this same decision.
// The caller owns consent, connectivity, encounter state and delivery.
export function evaluateAhead(
  route: Route,
  origin: RouteMatch,
  fix: Fix,
  extent: number,
  now: number,
  nearerStreet: (point: Fix["point"], lateral: number) => boolean,
) {
  const driver = checkFix(route, fix, now);
  if ("reason" in driver) return { ...driver, gap: null };
  const gap = aheadGap(origin, driver, extent);
  if (!gap) {
    const reason =
      driver.at <= origin.at
        ? "Behind ambulance"
        : driver.at - origin.at > extent
          ? "Out of range"
          : "Position uncertain";
    const code = driver.at <= origin.at ? "dropped-behind" : "dropped-geometry";
    return { reason, code, gap: null } as const;
  }
  if (nearerStreet(fix.point, driver.lateral))
    return { reason: "Off route", code: "dropped-parallel-street", gap: null } as const;
  return { reason: null, code: null, gap };
}

export function aheadAlert(
  gap: number,
  speed: number,
  context: Pick<Alert, "leg" | "L" | "encounter" | "cfg" | "provenance">,
): Alert {
  return {
    ...context,
    stage: "A2",
    dir: "SAME",
    priority: "high",
    msgKey: crewAheadKey,
    gap: Math.round(gap),
    L: Math.round(context.L),
    ttr: Math.round(gap / Math.max(1, speed)),
    degraded: false,
  };
}

// Only distinct, reliable fixes can establish an exit. Pausing or reconnecting
// does not reset the encounter.
export class AheadEncounters {
  private sent = new Map<string, number | null>();

  claim(tag: string) {
    if (this.sent.has(tag)) return false;
    this.sent.set(tag, null);
    return true;
  }

  observe(tag: string, ts: number, outside: boolean) {
    const since = this.sent.get(tag);
    if (since === undefined) return;
    if (!outside) this.sent.set(tag, null);
    else if (since === null || ts - since > 8000) this.sent.set(tag, ts);
    else if (ts - since >= 3000) this.sent.delete(tag);
  }
}
