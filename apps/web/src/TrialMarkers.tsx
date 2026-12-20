import { useLayoutEffect, useRef } from "react";
import { Check, X, Minus } from "lucide-react";
import type { Map as GLMap } from "maplibre-gl";
import { position } from "../../../packages/core/src/geo.ts";
import type { Point, Route } from "../../../packages/protocol/src/index.ts";
import type { DriverId, TrialFrame, TrialDriver } from "../../sim/src/alert-ahead.ts";

export type TrialOverlay = {
  frame: TrialFrame;
  selected?: DriverId;
  select: (id?: DriverId) => void;
  setReady: (ready:boolean) => void;
};

export const trialTime=(ms:number)=>"00:"+String(Math.floor(ms/1000)).padStart(2,"0");

export function mapPoints(route:Route, trial?:TrialFrame){
  return trial ? [...route.points,...trial.opposite.points,...trial.jaiSingh.points,...trial.tolstoy.points] : route.points;
}

// Canvas fallback and its accessible HTML vehicle markers share one projection.
export function flatProjection(route: Route, width: number, height: number, zoom: number, trial?:TrialFrame) {
  const points=mapPoints(route,trial);
  const x = points.map(p => p[0]), y = points.map(p => p[1]);
  const minX = Math.min(...x), maxX = Math.max(...x);
  const minY = Math.min(...y), maxY = Math.max(...y);
  const scale = .76 * zoom * Math.min(width / (maxX - minX), height / (maxY - minY));
  return ([lng,lat]: Point): Point => [
    width/2 + (lng - (maxX + minX)/2) * scale * .88,
    height/2 - (lat - (maxY + minY)/2) * scale,
  ];
}

export const outcome = (driver: TrialDriver) =>
  driver.alert ? "Received" : driver.reason === "Already alerted" ? "Prior" :
    driver.reason ? "Excluded" : driver.enabled ? "Ready" : "Off";

// At overtakes the positions may be only a few pixels apart. Offset the
// labels perpendicular to the road and keep a leader on the exact GPS point.
function drawVehicles(root: HTMLDivElement, frame: TrialFrame, map: GLMap | undefined, zoom:number){
  const width=root.clientWidth;
  const flat = !map && flatProjection(frame.route,width,root.clientHeight,zoom,frame);
  function screen(point:Point):Point {
    if(flat) return flat(point);
    const {x,y}=map!.project(point);
    return [x,y];
  }
  const ambulance=screen(position(frame.route,frame.s));
  const next=screen(position(frame.route,frame.s+10));
  const theta=Math.atan2(next[1]-ambulance[1],next[0]-ambulance[0]);
  const nx=Math.sin(theta), ny=-Math.cos(theta);
  const anchors=frame.drivers.map(d=>screen(d.point));
  const separation=width<700?38:45;
  const bearing=map?.getBearing()??0;
  frame.drivers.forEach((d,i)=>{
    const [x,y]=anchors[i];
    const approaching=d.id==="D";
    const nearby=approaching ? [ambulance,...anchors.filter((_,j)=>i!==j)] : [ambulance];
    let shift=0;
    for(const [u,v] of nearby) {
      const forward=(x-u)*-ny+(y-v)*nx;
      const side=((x-u)*nx+(y-v)*ny)*(approaching?-1:1);
      if(Math.hypot(x-u,y-v)<separation)
        shift=Math.max(shift,Math.sqrt(Math.max(0,separation**2-forward**2))-side);
    }
    shift*=approaching?-1:1;
    const left=nx*shift, top=ny*shift;
    const el=root.children[i] as HTMLButtonElement;
    el.style.left=x+left+"px";
    el.style.top=y+top+"px";
    el.style.setProperty("--direction",d.heading-bearing+"deg");
    el.style.setProperty("--leader",Math.abs(shift)+"px");
    el.style.setProperty("--angle",Math.atan2(-top,-left)+"rad");
    el.classList.toggle("offset-pin",Math.abs(shift)>15);
    el.classList.toggle("label-left",x+left>width-148);
  });
}

export function TrialMarkers({ overlay, map, zoom=1 }:{
  overlay:TrialOverlay;map?:GLMap;zoom?:number;
}) {
  const group=useRef<HTMLDivElement>(null);
  const {frame,selected,select,setReady}=overlay;
  const latest=useRef(frame);
  useLayoutEffect(()=>{
    latest.current=frame;
    drawVehicles(group.current!,frame,map,zoom);
  },[frame,map,zoom]);
  useLayoutEffect(()=>{
    const root=group.current!;
    const redraw=()=>drawVehicles(root,latest.current,map,zoom);
    map?.on("move",redraw);
    const resize=new ResizeObserver(redraw);
    resize.observe(root);
    setReady(true);
    return ()=>{
      map?.off("move",redraw);
      resize.disconnect();
      setReady(false);
    };
  },[map,zoom,setReady]);
  return (
    <div className="trial-markers" ref={group} role="group" aria-label="Simulated vehicles">
      {frame.drivers.map(d=>(
        <button key={d.id} className="trial-pin" data-result={outcome(d)}
          title={`${d.id} · ${d.name} · ${d.reason ?? outcome(d)}`}
          aria-label={`Vehicle ${d.id}, ${d.name}, ${outcome(d)}`}
          aria-pressed={selected===d.id}
          onClick={()=>select(selected===d.id?undefined:d.id)}>
          <span className="pin-leader" aria-hidden="true"/>
          <span className="pin-face"><i aria-hidden="true"/>{d.id}</span>
          {frame.tested || !d.enabled ? (
            <span className="pin-verdict" aria-hidden="true">
              {d.alert || d.reason==="Already alerted" ? <Check/> : d.enabled ? <X/> : <Minus/>}
            </span>
          ):null}
          {d.alert && <span className="pin-label">Received</span>}
        </button>
      ))}
    </div>
  );
}
