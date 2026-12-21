import { describe, expect, test } from "vitest";
import { alertTrial, durationMs, movingFrame, paths, trialRequest, type TrialRequest, type TrialRoads } from "../apps/sim/src/alert-ahead.ts";
import { defaults, type Point, type Route } from "../packages/protocol/src/index.ts";
import { distance, position, project } from "../packages/core/src/geo.ts";
import { nearerStreet } from "../apps/server/src/road-index.ts";
import { simulateDeliveryCases } from "../apps/sim/src/delivery-cases.ts";

// Sampled vertices from the bundled New Delhi extract. No running OSRM needed.
function road(points:Point[]):Route{
  const distances=[0];
  for(const [i,p] of points.entries()) if(i) distances.push(distances[i-1]+distance(points[i-1],p));
  return {source:"OSRM",points, distances, times: distances.map(d=>d/10), duration: distances.at(-1)!/10,steps:[]};
}
const roads:TrialRoads={
  route:road([paths.route[0],[77.213811,28.62488],[77.213981,28.625114],[77.214215,28.625437],[77.214277,28.625522],[77.214641,28.626072],[77.214937,28.626518],[77.214955,28.626539],[77.215081,28.626687],[77.215251,28.626886],[77.215296,28.62694],[77.215359,28.627024],[77.215405,28.62708],[77.215576,28.627279],[77.215768,28.627518],[77.216396,28.628381],[77.216723,28.628826],paths.route[1]]),
  opposite:road([paths.opposite[0],[77.215048,28.626489],[77.215036,28.626474],[77.214934,28.62631],[77.214639,28.62584],[77.214546,28.625692],[77.214206,28.625202],paths.opposite[1]]),
  jaiSingh:road([paths.jaiSingh[0],[77.214444,28.627074],[77.214108,28.626926],[77.213748,28.62677],[77.213495,28.626657],[77.213052,28.626459],paths.jaiSingh[1]]),
  tolstoy:road([paths.tolstoy[0],[77.215955,28.62618],[77.216031,28.626109],[77.216212,28.626033],[77.216419,28.625981],[77.216604,28.625954],[77.21684,28.625961],[77.217063,28.626],[77.217296,28.62608],paths.tolstoy[1]]),
};
const initial:TrialRequest={action:"alert",elapsedMs:0,inactive:[]};
const run=(options:Partial<TrialRequest>={},action=defaults.action)=>
  alertTrial(roads,{...defaults,action},{...initial,...options},nearerStreet,123456);
const recipients=(options:Partial<TrialRequest>)=>run(options).drivers.filter(d=>d.alert).map(d=>d.id);
describe("isolated moving alert simulation",()=>{
  test("S-1 through S-4 exercise the actual targeting filters", () => {
    expect(simulateDeliveryCases(roads.route, defaults)).toEqual({
      "S-1": "dropped-heading",
      "S-2": "dropped-parallel-street",
      "S-3": "dropped-geometry",
      "S-4": "dropped-stale",
    });
  });
  test("a preview contains no alert decisions",()=>{
    const frame=run({action:"preview"});
    expect(frame.provenance).toBe("SIMULATED");
    expect(frame.drivers).toHaveLength(7);
    expect(frame.received).toBe(0);
    expect(frame.drivers.every(d=>!d.alert && !d.reason)).toBe(true);
  });
  test.each([15,25,40])("the corridor responds to the action window of %i seconds",action=>{
    const result=run({},action);
    expect(result.extent).toBe(Math.min(300,Math.max(200,10*action+6)));
    expect(result.drivers.filter(d=>d.alert).map(d=>d.id)).toEqual(["A","B"]);
    expect(result.drivers.map(d=>d.reason)).toEqual([null,null,"Behind ambulance","Opposite direction","Off route","Off route","Out of range"]);
    for(const d of result.drivers) if(d.alert) expect(d.alert).toMatchObject({
      provenance:"SIMULATED",priority:"high",leg:"simulation-only"
    });
  });
  test("all trajectories advance on their respective roads with the displayed heading",()=>{
    const before=run();
    const mid=movingFrame(before, 16492);
    const after=movingFrame(before,durationMs);
    const paths=[roads.route,roads.route,roads.route,roads.opposite,roads.jaiSingh,roads.tolstoy,roads.route];
    expect(after.s-before.s).toBe(400);
    expect(distance(position(roads.route,before.s),position(roads.route,after.s))).toBeGreaterThan(390);
    for(const [i,d] of mid.drivers.entries()){
      const path=paths[i];
      const match=project(path,d.point);
      expect(match.lateral).toBeLessThan(.01);
      expect(match.heading).toBeCloseTo(d.heading);
      expect(distance(d.point,before.drivers[i].point)).toBeGreaterThan(45);
      expect(distance(d.point,after.drivers[i].point)).toBeGreaterThan(60);
      expect(d.point).toEqual(run({elapsedMs:16492}).drivers[i].point);
    }
    // Verdicts and timestamp belong to the click, even after an overtake.
    expect(mid.elapsedMs).toBe(0);
    expect(mid.drivers[0].name).toBe("Behind");
    expect(mid.drivers[0].alert).toEqual(before.drivers[0].alert);
    expect(run({elapsedMs:16492}).drivers[0].alert).toBeNull();
  });
  test("eligibility follows overtakes and entry into the corridor at arbitrary timestamps",()=>{
    expect(recipients({elapsedMs:0})).toEqual(["A","B"]);
    expect(recipients({elapsedMs:12123})).toEqual(["B"]);
    expect(recipients({elapsedMs:20457})).toEqual(["B","G"]);
    expect(recipients({elapsedMs:36000})).toEqual(["G"]);
    expect(recipients({elapsedMs:40000})).toEqual(["G"]);
    for(let elapsedMs=0;elapsedMs<=durationMs;elapsedMs+=250){
      const result=run({elapsedMs});
      expect(result.drivers.filter(d=>["C","D","E","F"].includes(d.id)).every(d=>d.alert===null)).toBe(true);
    }
  });
  test("mode changes, click history and replays",()=>{
    expect(recipients({inactive:["B"]})).toEqual(["A"]);
    expect(recipients({inactive:["A","B"]})).toEqual([]);
    expect(recipients({elapsedMs:500,alreadyAlerted:["A","B"]})).toEqual([]);
    const second=run({elapsedMs:20000,alreadyAlerted:["A","B"]});
    expect(second.received).toBe(1);
    expect(second.drivers[0].reason).toBe("Behind ambulance");
    expect(second.drivers[1].reason).toBe("Already alerted");
    expect(second.drivers[6].alert).toBeTruthy();
    expect(recipients({elapsedMs:20000})).toEqual(["B","G"]);
    expect(recipients({elapsedMs:undefined,position:"past"})).toEqual(["G"]);
  });
  test("rejects invalid clocks, injected targets and unexpected geometry",()=>{
    for(const bad of [
      {recipient:"device"},{inactive:["H"]},{alreadyAlerted:["B","B"]},{point:paths.route[0]},
      {leg:"live"},{action:"send"},{elapsedMs:undefined},{position:"past"},
      {elapsedMs:-1},{elapsedMs:durationMs+1},{elapsedMs:0.5},
    ]) expect(trialRequest.safeParse({...initial,...bad}).success).toBe(false);
    expect(()=>alertTrial({...roads,opposite:roads.route},defaults,initial,nearerStreet,123456)).toThrow("Unexpected Sansad Marg");
  });
});
