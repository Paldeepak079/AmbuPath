import { useState, useEffect, type ReactNode } from "react";
import {
  Ambulance,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Clock3,
  MapPin,
  Radio,
  RefreshCcw,
  Settings2,
  ShieldCheck,
  Activity,
  Play,
  Pause,
  RotateCcw,
  Square,
  Volume2,
  WifiOff,
  CloudFog,
  Car,
  Hospital as Cross,
  Maximize2,
  SlidersHorizontal,
} from "lucide-react";
import {
  scenes,
  scenarioNames,
  simRoles,
  running,
  ended,
  type Trip,
  type State,
  type Route,
  type Fault,
  type Hospital,
} from "../../../packages/protocol/src/index.ts";
import { length } from "../../../packages/core/src/geo.ts";
import { km, seconds, label, request, type Do } from "./client";
export function Badge({ children = "Simulation" }: { children?: ReactNode }) {
  return (
    <span className="badge">
      <span className="dot" />
      {children}
    </span>
  );
}
export function Metric({
  title,
  value,
  sub,
}: {
  title: string;
  value: ReactNode;
  sub?: string;
}) {
  return (
    <div className="metric">
      <small>{title}</small>
      <strong>{value}</strong>
      {sub && <span>{sub}</span>}
    </div>
  );
}
export function Timeline({ t }: { t: Trip }) {
  return (
    <div className="timeline">
      {t.timeline.map((e, i) => (
        <div className="event" key={i}>
          <time>{seconds(e.at)}</time>
          <i />
          {e.text}
        </div>
      ))}
    </div>
  );
}
export function RouteList({
  route,
  from,
  to,
}: {
  route: Route;
  from: string;
  to: string;
}) {
  return (
    <div className="points">
      <div>
        <i />
        {from}
      </div>
      <div>
        <MapPin />
        {to}
      </div>
      <span>{km(length(route))}</span>
    </div>
  );
}
export function Intro({
  route,
  run,
  login,
  settings,
}: {
  route?: Route;
  run: () => void;
  login: (a: string) => void;
  settings: () => void;
}) {
  return (
    <section className="intro">
      <div className="eyebrow">
        <span className="pulse" /> NEW DELHI <b> / </b> SIMULATION LAB
      </div>
      <h1>
        Emergency
        <br />
        response<span>.</span>
      </h1>
      <p>
        Follow an ambulance from dispatch to handover. See how drivers get
        advance notice and hospitals prepare for arrival.
      </p>
      <div className="card preview">
        <div className="row">
          <strong className="icontext">
            <span className="tile">
              <Ambulance />
            </span>{" "}
            Guided response
          </strong>
          <Badge>SIM</Badge>
        </div>
        {route ? (
          <RouteList route={route} from="Safdarjung" to="Barakhamba Road" />
        ) : (
          <p>Preparing local road route…</p>
        )}
        <button className="primary wide lg" onClick={run} disabled={!route}>
          <Play size={18} fill="currentColor" />
          Start demo <ArrowRight className="push" />
        </button>
        <button className="subtle wide" onClick={settings}>
          <Settings2 />
          Configure simulation
        </button>
      </div>
      <div className="divider">OR OPEN A WORKSPACE</div>
      <div className="grid2">
        {(
          [
            ["dispatch", Radio, "Dispatcher"],
            ["crew", Ambulance, "Ambulance"],
            ["driver", Volume2, "Driver"],
            ["hospital1", Cross, "Hospital"],
          ] as const
        ).map(([name, Icon, title]) => (
          <button key={name} className="choice" onClick={() => login(name)}>
            <Icon />
            {title}
            <ArrowUpRight className="push" />
          </button>
        ))}
      </div>
      <p className="fine">
        <ShieldCheck />
        Local demo accounts only. No emergency service is contacted.
      </p>
    </section>
  );
}
export function TripSelect({
  state,
  trip,
  select,
}: {
  state: State;
  trip?: Trip;
  select: (id: string) => void;
}) {
  const list = state.trips.filter(
    (t) => t.phase !== "CANCELLED" || t.id === trip?.id,
  );
  if (list.length < 2) return null;
  return (
    <select
      aria-label="Selected incident"
      className="tripSelect"
      value={trip?.id || ""}
      onChange={(e) => select(e.target.value)}
    >
      {list.map((t) => (
        <option value={t.id} key={t.id}>
          {t.ref} · {t.scene} · {label(t.phase)}
        </option>
      ))}
    </select>
  );
}
export function Control({
  t,
  state,
  act,
  configure,
  create,
  select,
  tools,
}: {
  t?: Trip;
  state: State;
  act: Do;
  configure: () => void;
  create: () => void;
  select: (id: string) => void;
  tools: () => void;
}) {
  const role = state.me.role,
    can = simRoles.includes(role);
  const [detail, tab] = useState("Activity");
  const cmd = (action: string) =>
    act(() => request("/incidents/" + t!.id + "/" + action, {}));
  const unit = state.fleet.find((f) => f.id === t?.ambulance);
  const destination = state.hospitals.find((h) => h.id === t?.destination);
  return (
    <>
      <div className="row">
        <h2>
          {role === "DISPATCHER"
            ? "Dispatch desk"
            : can
              ? "Simulation"
              : "Command centre"}
        </h2>
        <button
          className="icon"
          aria-label="Workspace settings"
          onClick={tools}
        >
          <SlidersHorizontal />
        </button>
      </div>
      <div className="row">
        <span className="muted">
          {state.active} active · {state.fleet.length - state.active} units
          available
        </span>
        {role === "DISPATCHER" && (
          <button className="primary" onClick={create}>
            + New incident
          </button>
        )}
        {can && (
          <button className="primary" onClick={configure}>
            + New run
          </button>
        )}
      </div>
      <TripSelect state={state} trip={t} select={select} />
      {!t ? (
        <div className="empty">
          <Radio />
          <h3>Ready for dispatch</h3>
          <p>
            {can
              ? "Choose a scenario to start an automated response."
              : "Assigned incidents and requests appear here."}
          </p>
        </div>
      ) : (
        <>
          <div className="card">
            <div className="row">
              <span className="icontext">
                <span className="tile">
                  <Ambulance />
                </span>
                <b>{unit?.call}</b>
              </span>
              <Badge>{t.auto ? "AUTO SIM" : "MANUAL SIM"}</Badge>
            </div>
            <div className="row mt">
              <small>{t.ref}</small>
              <span className={"status " + (ended(t.phase) ? "done" : "")}>
                <i />
                {t.request ? "Approval pending" : label(t.phase)}
              </span>
            </div>
            <h3 className="destination">
              {t.phase === "TRANSPORTING" ||
              t.phase === "AT_HOSPITAL" ||
              t.phase === "CLOSED"
                ? destination?.name
                : t.scene}
            </h3>
            {t.convoy && (
              <p className="mt">Two-unit convoy · combined warning</p>
            )}
            {t.load && (
              <p className="mt">
                Engine sample · {t.load.p95ms} ms p95 across {t.load.ticks}{" "}
                ticks · no delivery
              </p>
            )}
            {t.paused &&
              !t.auto &&
              role === "DISPATCHER" &&
              running(t.phase) && (
                <button onClick={() => cmd("resume")}>Resume tracking</button>
              )}
            {t.request && !t.auto && role === "DISPATCHER" && (
              <div className="stack">
                <div className="note">
                  <ShieldCheck />
                  Crew signature verified. Approve this leg to start alerts.
                </div>
                <div className="row">
                  <button
                    className="primary flex"
                    onClick={() => cmd("approve")}
                  >
                    Approve activation
                  </button>
                  <button onClick={() => cmd("deny")}>Decline</button>
                </div>
              </div>
            )}
            {t.ack && (
              <p className="icontext">
                <Cross />
                {destination?.name || "Hospital"} · {label(t.ack)}
              </p>
            )}
            <div className="metrics">
              <Metric
                title="ETA"
                value={ended(t.phase) ? "—" : seconds(t.eta)}
              />
              <Metric title="Speed" value={Math.round(t.v * 3.6)} sub="km/h" />
              <Metric
                title="Corridor"
                value={running(t.phase) && !t.degraded ? Math.round(t.L) : "—"}
                sub="m"
              />
            </div>
          </div>
          <div className="card alerts">
            <div className="row">
              <h3>Driver alerts</h3>
              <Badge>SIM</Badge>
            </div>
            <div className="metrics">
              {(["A1", "A2", "A3", "CLEAR"] as const).map((a, i) => (
                <Metric
                  key={a}
                  title={["Advance", "Corridor", "Imminent", "Clear"][i]}
                  value={t.counts[a]}
                />
              ))}
            </div>
          </div>
          {t.auto && (
            <a
              className="open-driver"
              target="_blank"
              rel="noopener noreferrer"
              href="/?view=driver"
            >
              Open demo driver in a new tab <ArrowUpRight />
            </a>
          )}
          <div className="tabs">
            {["Activity", "Route", "Sources"].map((k) => (
              <button
                key={k}
                className={detail === k ? "selected" : ""}
                onClick={() => tab(k)}
              >
                {k}
              </button>
            ))}
          </div>
          {detail === "Activity" ? (
            <Timeline t={t} />
          ) : detail === "Route" ? (
            <div className="stack">
              {t.route.steps
                .filter((k) => k.at >= t.s)
                .map((s, i) => (
                  <div className="row" key={i}>
                    <span>
                      {label(s.turn)} · {s.name}
                    </span>
                    <small>{km(s.at - t.s)}</small>
                  </div>
                ))}
              <small>
                OSRM · {t.posteriors.length} candidate route(s) · model weights{" "}
                {t.posteriors.map((p) => Math.round(p * 100) + "%").join(" / ")}
              </small>
            </div>
          ) : (
            <div className="stack">
              <p>OpenStreetMap roads · local OSRM routing</p>
              <p>
                Traffic, GPS, alerts, facilities and SMS delivery are simulated.
                Results depend on the selected assumptions.
              </p>
              <p>
                {scenarioNames[t.scenario - 1]} · Seed {t.seed} · Rules v
                {t.version} · {t.mode}
              </p>
              <p>Signed SMS frames received · {t.sms}</p>
            </div>
          )}
          {role === "DISPATCHER" && !t.auto && !ended(t.phase) && (
            <button
              className="danger wide"
              onClick={() => {
                if (confirm("Cancel this response and clear its alerts?"))
                  void cmd("cancel");
              }}
            >
              Cancel incident
            </button>
          )}
        </>
      )}
    </>
  );
}
export function Playback({
  t,
  act,
  onSelect,
  expand,
}: {
  t: Trip;
  act: Do;
  onSelect: (s: string) => void;
  expand: () => void;
}) {
  const [faults, toggle] = useState(false);
  const action = (a: string, speed?: number) =>
    act(async () => {
      const r = await request("/sim/runs/" + t.id + "/control", {
        action: a,
        speed,
      });
      if (a === "reset" || a === "replay") onSelect(r.id || "");
    });
  const inject = (fault: Fault) =>
    act(() => request("/sim/runs/" + t.id + "/inject", { fault }));
  return (
    <div className="playback glass">
      {faults && (
        <div className="faults glass">
          <strong>Simulate a fault</strong>
          {(
            [
              ["link", "Data link down", WifiOff],
              ["noise", "GPS noise", CloudFog],
              ["congestion", "Heavy traffic", Car],
              ["dropout", "Driver offline", Radio],
              ["delay", "SMS loss", Clock3],
            ] as const
          ).map(([k, text, Icon]) => (
            <button
              key={k}
              className={t.faults[k] ? "warning" : ""}
              aria-pressed={t.faults[k]}
              onClick={() => inject(k)}
            >
              <Icon />
              {text}
              <span className="push">{t.faults[k] ? "On" : "Off"}</span>
            </button>
          ))}
        </div>
      )}
      <div className="row compact">
        {!ended(t.phase) && (
          <button
            className="primary icon"
            title={t.paused ? "Resume" : "Pause"}
            onClick={() => action(t.paused ? "resume" : "pause")}
          >
            {t.paused ? <Play /> : <Pause />}
          </button>
        )}
        <div className="play-title">
          <b>
            {ended(t.phase)
              ? label(t.phase)
              : t.paused
                ? "Paused"
                : "Scenario " + String(t.scenario).padStart(2, "0")}
          </b>
          <small>{seconds(t.elapsed)} sim time</small>
        </div>
        <div className="progress">
          <i style={{ width: (100 * t.s) / length(t.route) + "%" }} />
        </div>
        {!ended(t.phase) && (
          <>
            <select
              aria-label="Simulation speed"
              value={t.speed}
              onChange={(e) => action("speed", Number(e.target.value))}
            >
              {[1, 2, 5, 10, 15].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
            <button
              title="Inject faults"
              onClick={() => toggle(!faults)}
              className={Object.values(t.faults).some(Boolean) ? "warning" : ""}
            >
              <Activity />
              <span className="optional">Faults</span>
            </button>
          </>
        )}
        <button title="Replay" onClick={() => action("replay")}>
          <RotateCcw />
          <span className="optional">Replay</span>
        </button>
        <button title="Reset" onClick={() => action("reset")}>
          <Square />
          <span className="optional">Reset</span>
        </button>
        <button className="optional" title="Playback details" onClick={expand}>
          <Maximize2 />
        </button>
      </div>
    </div>
  );
}
export function Setup({
  start,
}: {
  start: (scenario: number, seed: number, mode: string) => void;
}) {
  const [which, choose] = useState(1),
    [seed, change] = useState(42),
    [mode, set] = useState("AMBUPATH");
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        start(which, seed, mode);
      }}
    >
      <label>
        Scenario
        <select value={which} onChange={(e) => choose(+e.target.value)}>
          {scenarioNames.map((n, i) => (
            <option key={n} value={i + 1}>
              S{String(i + 1).padStart(2, "0")} · {n}
            </option>
          ))}
        </select>
      </label>
      <label>
        Random seed
        <input
          required
          type="number"
          value={seed}
          min="1"
          max="2147483647"
          onChange={(e) => change(+e.target.value)}
        />
      </label>
      <label>
        Mode
        <select value={mode} onChange={(e) => set(e.target.value)}>
          <option value="AMBUPATH">AmbuPath · adaptive alerts</option>
          <option value="BASELINE">Baseline · siren only</option>
        </select>
      </label>
      <p className="note">
        <Activity />
        Model-conditional results. Driver participation and yielding are
        assumptions. No public alerts are sent.
      </p>
      <button className="primary lg">
        <Play />
        Start simulation
      </button>
    </form>
  );
}
export function IncidentForm({
  state,
  create,
}: {
  state: State;
  create: (scene: number, unit: string) => void;
}) {
  const available = state.fleet.filter(
    (u) => !state.trips.some((t) => t.ambulance === u.id && !ended(t.phase)),
  );
  const [scene, choose] = useState(0),
    [unit, pick] = useState(available[0]?.id);
  return (
    <div className="stack">
      <label>
        Incident location
        <select value={scene} onChange={(e) => choose(+e.target.value)}>
          {scenes.map((s, i) => (
            <option value={i} key={s.name}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Available ambulance
        <select value={unit} onChange={(e) => pick(e.target.value)}>
          {available.map((a) => (
            <option value={a.id} key={a.id}>
              {a.call}
            </option>
          ))}
        </select>
      </label>
      <p className="note">
        <ShieldCheck />
        The assigned crew must sign a request before you can approve activation.
      </p>
      <button
        className="primary"
        disabled={!unit}
        onClick={() => create(scene, unit)}
      >
        Create & assign
        <ArrowRight />
      </button>
    </div>
  );
}
export function PlaceDetails({ h }: { h: Hospital }) {
  return (
    <div className="stack">
      <div className="row">
        <Badge>SIM</Badge>
        <span>{h.divert ? "On diversion" : "Receiving"}</span>
      </div>
      <div className="metrics">
        <Metric title="ED bays" value={h.available + "/" + h.total} />
        <Metric title="ICU beds" value={h.icu} />
        <Metric title="Ventilators" value={h.vents} />
      </div>
      <div className="chips">
        {h.caps.map((c) => (
          <span key={c}>{c.replaceAll("_", " ")}</span>
        ))}
      </div>
      <small>
        Updated {Math.max(0, Math.floor((Date.now() - h.updated) / 60000))}{" "}
        minutes ago · Fictional facility
      </small>
    </div>
  );
}
export function Management({ state, act }: { state: State; act: Do }) {
  const a = state.me.role === "ADMIN",
    auditor = state.me.role === "AUDITOR",
    authority = state.me.role === "AUTHORITY_SUPERVISOR";
  const [dev, set] = useState<any[]>([]),
    [logs, log] = useState<any[]>([]),
    [result, verify] = useState(""),
    [params, update] = useState(state.config),
    [perf, monitor] = useState<any>();
  async function load() {
    if (a || authority) set(await request("/devices"));
    if (a || auditor) log(await request("/audit"));
    if (a || authority || state.me.role === "SIM_OPERATOR")
      monitor(await request("/dashboard/health"));
  }
  useEffect(() => {
    void act(load);
  }, []);
  return (
    <div className="stack">
      <div className="row">
        <span>{state.me.name}</span>
        <button onClick={() => act(load)}>
          <RefreshCcw />
          Refresh
        </button>
      </div>
      {perf && (
        <p className="note">
          <Activity />
          {perf.connected} connections ·{" "}
          {perf.samples
            ? Math.round(perf.tickP95ms) +
              " ms p95 per simulation update (" +
              perf.samples +
              " samples)"
            : "No timing samples yet"}
        </p>
      )}
      {(a || authority) && (
        <>
          <button
            className="danger"
            onClick={() => {
              if (
                confirm(
                  state.halted
                    ? "Allow new responses?"
                    : "Stop all active drills and clear alerts?",
                )
              )
                void act(() =>
                  request("/alerts/stop", { halted: !state.halted }),
                );
            }}
          >
            {state.halted ? "Enable new responses" : "Stop all responses"}
          </button>
          <h3>Device registry</h3>
          {dev.length ? (
            dev.map((d) => (
              <div key={d.id} className="card">
                <div className="row">
                  <b>
                    {state.fleet.find((f) => f.id === d.ambulance_id)?.call}
                  </b>
                  <small>
                    {d.status} · {d.key_thumbprint.slice(0, 8)}
                  </small>
                </div>
                {a && d.status !== "REVOKED" && (
                  <div className="row mt">
                    {[
                      d.status === "ACTIVE" ? "suspend" : "approve",
                      "revoke",
                    ].map((action) => (
                      <button
                        key={action}
                        onClick={() => {
                          if (
                            action === "revoke" &&
                            !confirm("Permanently revoke this terminal?")
                          )
                            return;
                          void act(async () => {
                            await request(
                              "/devices/" + d.id + "/" + action,
                              {},
                            );
                            await load();
                          });
                        }}
                      >
                        {label(action)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))
          ) : (
            <p>No terminal requests yet.</p>
          )}
        </>
      )}
      {a && (
        <>
          <h3>Corridor parameters</h3>
          {(["lead", "action", "extent"] as const).map((k, i) => (
            <label key={k}>
              {
                [
                  "Advance lead · 180–300 s",
                  "Action time · 15–40 s",
                  "Extended limit · 300–600 m",
                ][i]
              }
              <input
                type="number"
                value={params[k]}
                onChange={(e) =>
                  update({ ...params, [k]: Number(e.target.value) })
                }
              />
            </label>
          ))}
          <button
            onClick={() =>
              act(
                async () =>
                  update(await request("/config/corridor", params, "PUT")),
                "Parameters saved",
              )
            }
          >
            Save rules
          </button>
          <button
            onClick={() =>
              act(() => request("/keys/rotate", {}), "New signing key active")
            }
          >
            Rotate alert key
          </button>
        </>
      )}
      {(a || auditor) && (
        <>
          <h3>Audit history</h3>
          <button
            onClick={() =>
              act(async () => {
                const r = await request("/audit/verify");
                verify(
                  r.valid
                    ? r.count + " entries verified"
                    : "Chain mismatch at " + r.at,
                );
              })
            }
          >
            <BadgeCheck />
            Verify audit chain
          </button>
          <p>{result}</p>
          {logs.map((l) => (
            <div className="row" key={l.id}>
              <small>{new Date(l.ts).toLocaleTimeString()}</small>
              {label(l.action)}
              <code>{l.digest.slice(0, 7)}</code>
            </div>
          ))}
        </>
      )}
      {state.me.role === "DISPATCHER" && (
        <p className="note">
          Create an incident, wait for the signed crew request, then approve
          each leg from the dispatch desk.
        </p>
      )}
    </div>
  );
}
