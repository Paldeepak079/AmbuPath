import gh from "ngeohash";
import type { Point, Route, Direction } from "../../protocol/src/index.ts";
export const clamp = (x: number, a: number, b: number) =>
  Math.min(b, Math.max(a, x));
const rad = Math.PI / 180;
const delta = (a: Point, b: Point): Point => [
  (b[0] - a[0]) * 111195 * Math.cos(((a[1] + b[1]) * rad) / 2),
  (b[1] - a[1]) * 111195,
];
export const distance = (a: Point, b: Point) => Math.hypot(...delta(a, b));
export const bearing = (a: Point, b: Point) =>
  (Math.atan2(...delta(a, b)) / rad + 360) % 360;
export function direction(h: number | null, b: number): Direction {
  if (h === null) return "AMBIGUOUS";
  const d = Math.abs(((h - b + 540) % 360) - 180);
  return d <= 45 ? "SAME" : d >= 135 ? "ONCOMING" : "CROSS";
}
export const length = (r: Route) => r.distances.at(-1)!;
function index(arr: number[], s: number) {
  let lo = 0,
    hi = arr.length - 1;
  while (hi - lo > 1) {
    const mid = (hi + lo) >> 1;
    if (arr[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}
const interp = (arr: number[], i: number, k: number) =>
  arr[i] + k * (arr[i + 1] - arr[i]);
function ratio(arr: number[], i: number, s: number) {
  return clamp((s - arr[i]) / (arr[i + 1] - arr[i] || 1), 0, 1);
}
export function position(r: Route, s: number): Point {
  const i = index(r.distances, s),
    k = ratio(r.distances, i, s),
    a = r.points[i],
    b = r.points[i + 1];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}
export function slice(r: Route, a: number, b: number) {
  return [
    position(r, a),
    ...r.points.slice(index(r.distances, a) + 1, index(r.distances, b) + 1),
    position(r, b),
  ];
}
export function timeAt(r: Route, s: number) {
  const i = index(r.distances, s);
  return interp(r.times, i, ratio(r.distances, i, s));
}
export function routeAtTime(r: Route, t: number) {
  const i = index(r.times, t);
  return interp(r.distances, i, ratio(r.times, i, t));
}
export function segmentProjection(a: Point, b: Point, p: Point) {
  const [x, y] = delta(a, b),
    [px, py] = delta(a, p);
  const k = clamp((x * px + y * py) / (x * x + y * y || 1), 0, 1);
  return { k, d: Math.hypot(px - k * x, py - k * y) };
}
export function project(r: Route, p: Point) {
  let min = Infinity,
    at = 0,
    heading = 0;
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1],
      b = r.points[i];
    const { k, d } = segmentProjection(a, b, p);
    if (d < min) {
      min = d;
      at = interp(r.distances, i - 1, k);
      heading = bearing(a, b);
    }
  }
  return { lateral: min, at, heading };
}
export function posterior(routes: Route[], trace: Point[], lambda = 35) {
  const weights = routes.map(
    (r, i) =>
      (routes.length === 1 ? 1 : i ? 0.2 / (routes.length - 1) : 0.8) *
      Math.exp(
        -Math.min(
          600,
          trace.reduce((a, p) => a + project(r, p).lateral, 0) /
            Math.max(trace.length, 1) /
            lambda,
        ),
      ),
  );
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => w / sum);
}
export const hash = (p: Point, n = 6) => gh.encode(p[1], p[0], n);
export const neighbours = (s: string) => [s, ...gh.neighbors(s)];
export function bbox(s: string): Point[] {
  const [y, x, Y, X] = gh.decode_bbox(s);
  return [
    [x, y],
    [X, y],
    [X, Y],
    [x, Y],
    [x, y],
  ];
}
export function hotCells(r: Route, start: number, end: number, v: number) {
  const cells: Record<string, 1 | 2 | 5> = {};
  const finish = Math.min(end, length(r));
  for (let d = Math.max(0, start); d <= finish + 100; d += 100) {
    const p = position(r, Math.min(d, length(r)));
    const center = hash(p, 6);
    const t = Math.max(0, d - start) / Math.max(1, v);
    const tier: 1 | 2 | 5 = t < 60 ? 1 : t <= 180 ? 2 : 5;
    for (const h of neighbours(center)) {
      if (!cells[h] || tier < cells[h]) cells[h] = tier;
    }
  }
  return cells;
}

export function hotCellsForRoutes(
  routes: Route[],
  posteriors: number[],
  start: number,
  end: number,
  v: number,
  threshold = 0.3,
) {
  const merged: Record<string, 1 | 2 | 5> = {};
  routes.forEach((r, i) => {
    if (i > 0 && (posteriors[i] ?? 0) < threshold) return;
    const part = hotCells(r, i === 0 ? start : 0, i === 0 ? end : Math.min(length(r), end), v);
    for (const [h, tier] of Object.entries(part) as [string, 1 | 2 | 5][]) {
      if (!merged[h] || tier < merged[h]) merged[h] = tier;
    }
  });
  return merged;
}
