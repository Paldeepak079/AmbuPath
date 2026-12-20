import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { Point } from "../../../packages/protocol/src/index.ts";
import { segmentProjection } from "../../../packages/core/src/geo.ts";

// Compare against nearby roads locally. Never send a driver's coordinates to
// the router or put them in request logs. The grid stores only public map data.
type Segment = [Point, Point];
const grid = (n: number) => Math.floor(n * 500);
const key = (x: number, y: number) => x * 100000 + y;
export function roadIndex(roads: Point[][]) {
  const cells = new Map<number, Segment[]>();
  for (const road of roads) {
    for (let i = 1; i < road.length; i++) {
      const a = road[i - 1],
        b = road[i];
      const segment: Segment = [a, b];
      // Pad each segment by at least the 7 metre matching tolerance in Delhi.
      for (
        let x = grid(Math.min(a[0], b[0]) - 0.0001);
        x <= grid(Math.max(a[0], b[0]) + 0.0001);
        x++
      ) {
        for (
          let y = grid(Math.min(a[1], b[1]) - 0.0001);
          y <= grid(Math.max(a[1], b[1]) + 0.0001);
          y++
        ) {
          const k = key(x, y);
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k)!.push(segment);
        }
      }
    }
  }
  return (point: Point, lateral: number) =>
    cells
      .get(key(grid(point[0]), grid(point[1])))
      ?.some(([a, b]) => segmentProjection(a, b, point).d + 1 < lateral) ??
    false;
}

let closer: ReturnType<typeof roadIndex> | undefined;
export function nearerStreet(point: Point, lateral: number) {
  if (lateral <= 1) return false;
  if (!closer) {
    const map = JSON.parse(
      gunzipSync(readFileSync("infra/osrm/map.json.gz")).toString(),
    );
    closer = roadIndex(
      map.features
        .filter((f: { properties: { k: string } }) => f.properties.k === "road")
        .map(
          (f: { geometry: { coordinates: Point[] } }) => f.geometry.coordinates,
        ),
    );
  }
  return closer(point, lateral);
}
