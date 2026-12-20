import { z } from "zod";
import { aheadAlert, evaluateAhead, forwardMatch } from "../../../packages/core/src/ahead.ts";
import { corridor } from "../../../packages/core/src/engine.ts";
import { distance, length, position, project } from "../../../packages/core/src/geo.ts";
import type { Config, Fix, Point, Route } from "../../../packages/protocol/src/index.ts";

// Four directed road paths from the bundled New Delhi OpenStreetMap extract.
// OSRM supplies every intermediate vertex, including the bends at the junction.
export const paths = {
  route: [[77.213741,28.624783],[77.217123,28.629369]],
  opposite: [[77.21517,28.626648],[77.213841,28.624721]],
  jaiSingh: [[77.214702,28.627188],[77.212541,28.626241]],
  tolstoy: [[77.215915,28.626322],[77.217578,28.626205]],
} satisfies Record<string,[Point,Point]>;
export type TrialRoads = Record<keyof typeof paths, Route>;
export const durationMs = 40_000;
const identifier = z.enum(["A","B","C","D","E","F","G"]);
export type DriverId = z.infer<typeof identifier>;
const identifiers = z.array(identifier).max(7).refine(ids=>new Set(ids).size===ids.length);
export const trialRequest = z.strictObject({
  action: z.enum(["preview","alert"]),
  elapsedMs: z.int().min(0).max(durationMs).optional(),
  // Retain the two original API presets as start/end bookmarks.
  position: z.enum(["approach","past"]).optional(),
  inactive: identifiers,
  alreadyAlerted: identifiers.optional(),
}).refine(input => (input.position === undefined) !== (input.elapsedMs === undefined),
  "Supply either elapsedMs or position");
export type TrialRequest = z.infer<typeof trialRequest>;

type Vehicle = {id: DriverId; road: keyof TrialRoads; start: number; speed:number;
  label?: string; language: "en"|"hi" };
const traffic: Vehicle[] = [
  {id:"A",road:"route",start:175,speed:3.3,language:"en"},
  {id:"B",road:"route",start:294,speed:3.6,language:"hi"},
  {id:"C",road:"route",start:25,speed:4.5,language:"en"},
  {id:"D",road:"opposite",start:0,speed:5.2,label:"Opposite lane",language:"hi"},
  {id:"E",road:"jaiSingh",start:0,speed:4.4,label:"Jai Singh Road",language:"en"},
  {id:"F",road:"tolstoy",start:0,speed:3.9,label:"Tolstoy Marg",language:"hi"},
  {id:"G",road:"route",start:452,speed:3.6,language:"en"},
];
const speed = 10;
const ambulanceAt = (ms:number) => 102 + speed * ms / 1000;

export function validateRoads(roads: TrialRoads) {
  for(const key of Object.keys(paths) as (keyof TrialRoads)[]) {
    const road=roads[key];
    const [start,end]=paths[key];
    const required = Math.max(...traffic.filter(v=>v.road===key)
      .map(v=>v.start + v.speed * durationMs/1000));
    if(length(road) < required || length(road) > distance(start,end)*1.4 ||
      distance(road.points[0],start)>8 || distance(road.points.at(-1)!,end)>8)
      throw Error("Unexpected Sansad Marg test route");
  }
}

// The browser and the server both interpolate by metres travelled on each
// polyline. A delayed response adds verdicts without rewinding the animation.
export function trafficAt(roads: TrialRoads, ms: number) {
  const s=ambulanceAt(ms);
  const cars = traffic.map(({id, road, start, speed, label, language})=>{
    const path=roads[road];
    const at=start + speed * ms/1000;
    const point=position(path, at);
    const heading=project(path,point).heading;
    const gap = Math.round(at - s);
    const name = label ?? (gap>0 ? "Ahead" : gap<0 ? "Behind" : "Alongside");
    const subtitle = label ? id==="D" ? "Oncoming" : "Side street" : Math.abs(gap) + " m";
    const detail = label ? subtitle : subtitle + " " + name.toLowerCase();
    return {id, name, language, point, heading, speed, detail, subtitle};
  });
  return {s,cars};
}

// This synthetic model has no sockets, real incident IDs or delivery adapters.
export function alertTrial(
  roads: TrialRoads, config: Config, input: TrialRequest,
  nearerStreet: (p:Point,offset:number)=>boolean, now:number,
) {
  validateRoads(roads);
  const elapsedMs = input.elapsedMs ?? (input.position === "past" ? durationMs : 0);
  const {s,cars} = trafficAt(roads, elapsedMs);
  const {route}=roads;
  const point = position(route,s);
  const ambulance: Fix = {point,heading:project(route,point).heading,speed,accuracy:3,ts:now};
  const origin = forwardMatch(route,ambulance,now);
  if(!origin || nearerStreet(point,origin.lateral))
    throw Error("Test ambulance could not be matched to Sansad Marg");
  const extent = corridor(speed,30,ambulance.accuracy,false,config);
  const drivers=cars.map(car=>{
    const enabled=!input.inactive.includes(car.id);
    const fix: Fix = { point:car.point, heading:car.heading, speed:car.speed, accuracy:3, ts:now };
    const result=input.action==="preview" ? null : !enabled ? {reason:"Driver Mode off",gap:null}
      : evaluateAhead(route,origin,fix,extent,now,nearerStreet);
    // Every same-direction car is slower than the ambulance and traverses
    // the corridor once. A replay starts a fresh encounter for every car.
    const duplicate=!!result?.gap && input.alreadyAlerted?.includes(car.id);
    const alert=result?.gap && !duplicate ? aheadAlert(result.gap,speed,{
      leg:"simulation-only",L:extent,encounter:0,cfg:config.version,provenance:"SIMULATED"
    }) : null;
    return {...car,enabled,alert,reason:duplicate ? "Already alerted" : result?.reason ?? null};
  });
  return {
    provenance:"SIMULATED" as const, ...roads, s, extent, elapsedMs, durationMs,
    position:s<290?"approach":"past", drivers, tested:input.action==="alert",
    received:drivers.filter(d=>d.alert).length,
  };
}
export type TrialFrame=ReturnType<typeof alertTrial>;
export type TrialDriver=TrialFrame["drivers"][number];

export function movingFrame(snapshot:TrialFrame, ms:number): TrialFrame {
  const {s,cars}=trafficAt(snapshot,ms);
  return {...snapshot,s,drivers:snapshot.drivers.map((d,i)=>({...d,...cars[i]}))};
}
