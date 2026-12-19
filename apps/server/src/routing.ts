import type { Point, Route } from "../../../packages/protocol/src/index.ts";
import { distance } from "../../../packages/core/src/geo.ts";
const server = process.env.OSRM_URL || "http://127.0.0.1:55000";
const cache = new Map<string, Route[]>();
async function request(path: string) {
  const res = await fetch(server + path, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error("Routing unavailable");
  const obj = await res.json();
  if (obj.code !== "Ok") throw new Error("No road route available");
  return obj;
}
export const ready = () => request("/nearest/v1/driving/77.2167,28.6316");
export async function match(trace: Point[]) {
  const result = await request(
    "/match/v1/driving/" +
      trace.map((p) => p.join(",")).join(";") +
      "?overview=false&radiuses=" +
      trace.map(() => 30).join(";"),
  );
  return result.tracepoints
    .filter(Boolean)
    .map((p: any) => p.location as Point) as Point[];
}
export async function routes(a: Point, b: Point) {
  const id = a.join(",") + ";" + b.join(",");
  if (cache.has(id)) return structuredClone(cache.get(id)!);
  const json = await request(
    "/route/v1/driving/" +
      id +
      "?steps=true&geometries=geojson&overview=full&annotations=duration,distance,nodes,speed&alternatives=2",
  );
  const options: Route[] = json.routes.map((route: any) => {
    const points: Point[] = route.geometry.coordinates,
      distances = [0],
      times = [0],
      steps: Route["steps"] = [];
    const leg = route.legs[0];
    for (let i = 1; i < points.length; i++) {
      const d = distance(points[i - 1], points[i]);
      distances.push(distances[i - 1] + d);
      times.push(
        times[i - 1] + Math.max(0.01, leg.annotation.duration[i - 1] ?? d / 10),
      );
    }
    let at = 0;
    for (const step of leg.steps) {
      steps.push({
        at,
        name: step.name || "Local road",
        turn: [step.maneuver.type, step.maneuver.modifier]
          .filter(Boolean)
          .join(" "),
      });
      at += step.distance;
    }
    return {
      source: "OSRM",
      points,
      distances,
      times,
      duration: times.at(-1),
      steps,
    };
  });
  if (!options.length || options[0].points.length < 2)
    throw Error("No connected roads");
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(id, structuredClone(options));
  return options;
}
export async function travelTimes(
  a: Point,
  targets: { id: string; point: Point }[],
) {
  const out: Record<string, number> = {};
  const chunkSize = 80;
  for (let i = 0; i < targets.length; i += chunkSize) {
    const slice = targets.slice(i, i + chunkSize);
    const path = [a, ...slice.map((h) => h.point)]
      .map((p) => p.join(","))
      .join(";");
    const result = await request("/table/v1/driving/" + path + "?sources=0");
    slice.forEach((h, idx) => {
      out[h.id] = result.durations[0][idx + 1] ?? Infinity;
    });
  }
  return out;
}
