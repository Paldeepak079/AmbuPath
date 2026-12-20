import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Megaphone, Pause, Play, RotateCcw, X } from "lucide-react";
import { durationMs, movingFrame, type DriverId, type TrialFrame, type TrialRequest } from "../../sim/src/alert-ahead.ts";
import type { Hospital } from "../../../packages/protocol/src/index.ts";
import { message } from "../../pwa/src/voice";
import { CityMap } from "./CityMap";
import { outcome, trialTime } from "./TrialMarkers";
import { request } from "./client";
import "./alert-simulation.css";

const noHospitals: Hospital[] = [];
const preview: TrialRequest = {action:"preview", elapsedMs:0, inactive:[]};

export function AlertSimulation({light,exit,blocked,notify}:{
  light:boolean; exit:()=>void; blocked:boolean; notify:(text:string)=>void;
}) {
  const [snapshot,setSnapshot]=useState<TrialFrame>();
  const [selected,select]=useState<DriverId>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  const [playing,play]=useState(()=>!matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [time,setTime]=useState(0);
  const [rate,setRate]=useState(1);
  const version=useRef(0);
  const alerted=useRef(new Set<DriverId>());
  const stage=useRef<HTMLDivElement>(null);
  const frame=useMemo(()=>snapshot && movingFrame(snapshot,time),[snapshot,time]);
  const vehicle=frame?.drivers.find(d=>d.id===selected);
  const running=playing && ready && !blocked && time<durationMs;

  // One monotonic playback clock drives all eight trajectories. Do not accrue
  // time in background tabs or tie animation speed to network round trips.
  useEffect(()=>{
    if(!running) return;
    let previous=performance.now(), handle=0;
    const visibility=()=>{ previous=performance.now(); };
    const tick=(now:number)=>{
      if(!document.hidden && now-previous>=32){
        const ms=Math.round((now-previous)*rate);
        previous=now;
        setTime(t=>Math.min(durationMs,t+ms));
      }
      handle=requestAnimationFrame(tick);
    };
    handle=requestAnimationFrame(tick);
    document.addEventListener("visibilitychange",visibility);
    return ()=>{
      cancelAnimationFrame(handle);
      document.removeEventListener("visibilitychange",visibility);
    };
  },[running,rate]);

  async function load(input:TrialRequest) {
    const id=++version.current;
    setBusy(true);
    setError("");
    notify("");
    try {
      const next=await request<TrialFrame>("/sim/alert-ahead",input);
      if(id!==version.current) return;
      setSnapshot(next);
      if(next.tested){
        const recipients=next.drivers.filter(d=>d.alert).map(d=>d.id);
        for(const driver of recipients) alerted.current.add(driver);
        const summary=recipients.length ? `${recipients.length} received · ${recipients.join(", ")}` : "No new recipients";
        notify(`Simulation · ${trialTime(next.elapsedMs)} · ${summary}`);
      }
    }catch(e){
      if(id===version.current) setError((e as Error).message || "Simulation unavailable");
    }finally{
      if(id===version.current) setBusy(false);
    }
  }

  useEffect(()=>{
    void load(preview);
    return ()=>{version.current++;};
  },[]);

  function inspect(id?: DriverId) {
    select(id);
    if(id && matchMedia("(max-width: 900px)").matches)
      stage.current?.scrollIntoView({block:"nearest"});
  }

  function clearResults(enableAll=false, toggle?:DriverId){
    ++version.current;
    setBusy(false);
    setError("");
    notify("");
    setSnapshot(prev=>prev && ({...prev, tested:false,received:0,
      drivers:prev.drivers.map(d=>({...d,alert:null,reason:null,
        enabled:enableAll || (toggle===d.id ? !d.enabled : d.enabled)}))}));
  }

  function restart(replay:boolean){
    alerted.current.clear();
    select(undefined);
    play(replay);
    setTime(0);
    if(!replay) setRate(1);
    clearResults(!replay);
    if(!snapshot) void load(preview);
  }

  function seek(ms:number){
    play(false);
    if(ms<time) alerted.current.clear();
    setTime(ms);
    clearResults();
  }

  function send(){
    if(!frame || busy || blocked) return;
    // Capture the rendered frame. The clock keeps advancing during the request.
    void load({ action:"alert", elapsedMs:time,
      inactive: frame.drivers.filter(d=>!d.enabled).map(d=>d.id),
      alreadyAlerted:[...alerted.current],
    });
  }

  return (
    <main className="alert-trial">
      <aside className="glass stack">
        <div className="row trial-nav">
          <button onClick={exit}><ArrowLeft />Operations</button>
          <button onClick={()=>restart(false)}><RotateCcw />Reset</button>
        </div>
        <div className="trial-intro">
          <h2>Vehicle alert test</h2>
          <p>Simulated traffic only. No phones are contacted.</p>
        </div>
        {error && <div className="warning note" role="alert">{error}</div>}
        {!frame ? <p>{busy ? "Loading Sansad Marg…" : "Use Reset to reload the test."}</p> : <>
          <div className="trial-actions">
            <div className="trial-transport" role="group" aria-label="Traffic playback">
              <div className="row">
                <button className="primary icon" aria-label={running?"Pause traffic":"Play traffic"}
                  title={running?"Pause traffic":"Play traffic"} disabled={!ready || blocked}
                  onClick={()=>time===durationMs ? restart(true) : play(!playing)}>
                  {running?<Pause />:<Play />}
                </button>
                <div className="trial-time">
                  <strong>{trialTime(time)}</strong><span> / {trialTime(durationMs)}</span>
                  <small>{!ready ? "Loading map" : time===durationMs ? "Finished" : running ? "Moving" : "Paused"}</small>
                </div>
                <select aria-label="Playback speed" value={rate} onChange={e=>setRate(Number(e.target.value))}>
                  {[0.5,1,2].map(speed=><option key={speed} value={speed}>{speed}×</option>)}
                </select>
                <button className="icon" aria-label="Replay traffic" title="Replay traffic" disabled={!ready || blocked}
                  onClick={()=>restart(true)}><RotateCcw /></button>
              </div>
              <input type="range" aria-label="Simulation time" aria-valuetext={trialTime(time)}
                min={0} max={durationMs} step={100} value={time}
                onChange={e=>seek(Number(e.target.value))} />
            </div>
            <div className="crew-alert">
              <button className="alert-ahead wide lg" disabled={blocked || busy || !ready}
                aria-busy={busy} onClick={send}><Megaphone />Alert Vehicles Ahead</button>
            </div>
          </div>
          <div className="trial-summary row" role="status">
            <h3>{frame.tested ? `${frame.received} of ${frame.drivers.length} received` : "Test vehicles"}</h3>
            <small>{frame.tested ? "Last test · " + trialTime(frame.elapsedMs) : "Select to inspect"}</small>
          </div>
          <div className="trial-list">
            {frame.drivers.map(d=>(
              <button key={d.id} className="trial-row" data-result={outcome(d)}
                aria-pressed={selected===d.id} onClick={()=>inspect(selected===d.id?undefined:d.id)}>
                <span className="trial-id">{d.id}</span>
                <span><b>{d.name}</b><small>{d.subtitle}</small></span>
                <span className="trial-outcome">{d.alert ? <><Check />Received</> : d.reason ?? (d.enabled ? "Ready" : "Mode off")}</span>
                <ChevronRight />
              </button>
            ))}
          </div>
        </>}
      </aside>
      <div className="stage" ref={stage}>
        {frame && <CityMap route={frame.route} hospitals={noHospitals} light={light}
          unit="Simulated ambulance" trial={{frame,selected,select, setReady}} />}
        {frame && vehicle && (
          <section className="trial-detail glass" aria-label={`Vehicle ${vehicle.id} details`}>
            <div className="row">
              <b>{vehicle.id} · {vehicle.name}</b>
              <button className="icon" aria-label="Close vehicle details" onClick={()=>select(undefined)}><X /></button>
            </div>
            <p>{vehicle.detail} · {Math.round(vehicle.speed*3.6)} km/h · {Math.round(vehicle.heading)}° · {vehicle.language==="hi"?"Hindi":"English"}</p>
            {frame.tested && <p className="trial-reason">{trialTime(frame.elapsedMs)} · {vehicle.reason ?? "Received"}</p>}
            {vehicle.alert && <div className="trial-message" lang={vehicle.language}>{message(vehicle.alert,vehicle.language)}</div>}
            <button className="trial-switch" role="switch" aria-checked={vehicle.enabled}
              disabled={busy || blocked} onClick={()=>clearResults(false,vehicle.id)}>
              Driver Mode <span aria-hidden="true" />
            </button>
          </section>
        )}
      </div>
    </main>
  );
}
