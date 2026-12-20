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
  LockKeyhole,
  TriangleAlert,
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

export function Badge({ children = "LIVE" }: { children?: ReactNode }) {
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

export function DataSourcesPanel() {
  const [info, set] = useState<{
    LIVE: string[];
    SIMULATED: string[];
    STUBBED: string[];
  } | null>(null);
  const [err, fail] = useState("");
  useEffect(() => {
    request("/provenance")
      .then(set)
      .catch((e) => fail((e as Error).message));
  }, []);
  if (err) return <p className="warning note">{err}</p>;
  if (!info) return <p>Loading subsystem provenance…</p>;
  const total =
    info.LIVE.length + info.SIMULATED.length + info.STUBBED.length || 1;
  return (
    <div className="stack">
      <p className="note">
        <ShieldCheck />
        Advisory coordination platform. Every subsystem reports its live
        integration status honestly.
      </p>
      <div className="prov-bar" aria-label="Subsystem provenance breakdown">
        <i
          className="live"
          style={{ width: `${(100 * info.LIVE.length) / total}%` }}
        />
        <i
          className="sim"
          style={{ width: `${(100 * info.SIMULATED.length) / total}%` }}
        />
        <i
          className="stub"
          style={{ width: `${(100 * info.STUBBED.length) / total}%` }}
        />
      </div>
      <small>
        {info.LIVE.length} LIVE · {info.SIMULATED.length} SIMULATED ·{" "}
        {info.STUBBED.length} UNCONFIGURED
      </small>
      <h3>Live components</h3>
      <div className="chips">
        {info.LIVE.map((x) => (
          <span key={x}>{x}</span>
        ))}
      </div>
      {info.SIMULATED.length > 0 && (
        <>
          <h3>Simulated</h3>
          <div className="chips">
            {info.SIMULATED.map((x) => (
              <span key={x}>{x}</span>
            ))}
          </div>
        </>
      )}
      {info.STUBBED.length > 0 && (
        <>
          <h3>External integrations awaiting credentials</h3>
          <div className="chips">
            {info.STUBBED.map((x) => (
              <span key={x}>{x}</span>
            ))}
          </div>
        </>
      )}
      <small>
        Browser voice and geolocation operate in the foreground only. See{" "}
        <code>LIMITATIONS.md</code> and <code>DATA_SOURCES.md</code> for
        production requirements and open dataset sources.
      </small>
    </div>
  );
}

export function Intro({
  route,
  regionName,
  allowSimulation,
  openLogin,
  openDriver,
  openSim,
}: {
  route?: Route;
  regionName: string;
  allowSimulation: boolean;
  openLogin: () => void;
  openDriver: () => void;
  openSim: () => void;
}) {
  return (
    <section className="intro">
      <div className="eyebrow">
        <span className="pulse" /> {regionName.toUpperCase()} <b> / </b>{" "}
        EMERGENCY COORDINATION
      </div>
      <h1>
        Emergency
        <br />
        response<span>.</span>
      </h1>
      <p>
        Coordinate ambulances from dispatch to hospital handover with
        cryptographically signed advance alerts and privacy-preserving corridor
        presence.
      </p>
      <div className="card preview">
        <div className="row">
          <strong className="icontext">
            <span className="tile">
              <Ambulance />
            </span>{" "}
            Live corridor routing
          </strong>
          <Badge>OSRM</Badge>
        </div>
        {route ? (
          <RouteList route={route} from="Origin depot" to="Barakhamba Road" />
        ) : (
          <p>Loading road routing engine…</p>
        )}
        <button className="primary wide lg" onClick={openLogin}>
          <LockKeyhole size={18} />
          Staff sign in <ArrowRight className="push" />
        </button>
        <button className="subtle wide" onClick={openDriver}>
          <Volume2 />
          Open Driver Mode (Anonymous)
        </button>
      </div>
      <div className="grid2">
        <button className="choice" onClick={openLogin}>
          <Radio />
          Dispatch / Crew
          <ArrowUpRight className="push" />
        </button>
        <button className="choice" onClick={openLogin}>
          <Cross />
          Hospital Portal
          <ArrowUpRight className="push" />
        </button>
      </div>
      {allowSimulation && (
        <button className="subtle wide" onClick={openSim}>
          <Activity />
          Configure simulation lab
        </button>
      )}
      <p className="fine">
        <ShieldCheck />
        MFA-protected staff access · ES256 signed alerts · no durable civilian
        location storage.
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
  testAlerts,
  create,
  select,
  tools,
  allowSimulation,
}: {
  t?: Trip;
  state: State;
  act: Do;
  configure: () => void;
  testAlerts: () => void;
  create: () => void;
  select: (id: string) => void;
  tools: () => void;
  allowSimulation: boolean;
}) {
  const role = state.me.role;
  const can = simRoles.includes(role) && allowSimulation;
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
              ? "Operations & sim"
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
          {state.active} active ·{" "}
          {Math.max(0, state.fleet.length - state.active)} units available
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
      {can && (
        <button className="trial-entry" onClick={testAlerts}>
          <Car />Test vehicle alerts <ArrowRight />
        </button>
      )}
      <TripSelect state={state} trip={t} select={select} />
      {!t ? (
        <div className="empty">
          <Radio />
          <h3>Ready for dispatch</h3>
          <p>
            {can
              ? "Create an incident or start a scenario validation run."
              : "Assigned incidents and activation requests appear here."}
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
              <Badge>{t.auto ? "SIM" : t.provenance}</Badge>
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
                {t.ackMethod === "SMS" ? " (SMS)" : ""}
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
              <Badge>{t.provenance}</Badge>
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
              Open Driver Mode in a new tab <ArrowUpRight />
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
                OSRM · {t.posteriors.length} candidate route(s) · weights{" "}
                {t.posteriors.map((p) => Math.round(p * 100) + "%").join(" / ")}
              </small>
            </div>
          ) : (
            <div className="stack">
              <p>OpenStreetMap roads · self-hosted OSRM routing</p>
              <p>
                Provenance: <b>{t.provenance}</b> · Rules v{t.version} ·{" "}
                {t.mode}
              </p>
              {t.auto && (
                <p>
                  {scenarioNames[t.scenario - 1]} · Seed {t.seed} ·
                  model-conditional run
                </p>
              )}
              <p>Verified SMS frames received · {t.sms}</p>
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
          <strong>Inject fault</strong>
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
  testAlerts,
}: {
  start: (scenario: number, seed: number, mode: string) => void;
  testAlerts: () => void;
}) {
  const [which, choose] = useState(1);
  const [seed, change] = useState(42);
  const [mode, set] = useState("AMBUPATH");
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        start(which, seed, mode);
      }}
    >
      <button type="button" className="trial-entry" onClick={testAlerts}>
        <Car />Test vehicle alerts <ArrowRight />
      </button>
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
        Simulation results are model-conditional and depend on stated
        assumptions.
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
  create: (payload: {
    scene?: number;
    location?: [number, number];
    address?: string;
    ambulance: string;
  }) => void;
}) {
  const available = state.fleet.filter(
    (u) => !state.trips.some((t) => t.ambulance === u.id && !ended(t.phase)),
  );
  const [useCustom, toggleCustom] = useState(false);
  const [scene, choose] = useState(0);
  const [lat, setLat] = useState("28.6294");
  const [lon, setLon] = useState("77.2277");
  const [address, setAddress] = useState("");
  const [unit, pick] = useState(available[0]?.id ?? "");

  return (
    <div className="stack">
      <label className="check">
        <input
          type="checkbox"
          checked={useCustom}
          onChange={(e) => toggleCustom(e.target.checked)}
        />
        Enter custom coordinates / address
      </label>
      {useCustom ? (
        <>
          <div className="grid2">
            <label>
              Latitude
              <input
                type="number"
                step="0.00001"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </label>
            <label>
              Longitude
              <input
                type="number"
                step="0.00001"
                value={lon}
                onChange={(e) => setLon(e.target.value)}
              />
            </label>
          </div>
          <label>
            Address / landmark
            <input
              type="text"
              placeholder="e.g. Ring Road near AIIMS flyover"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
        </>
      ) : (
        <label>
          Corridor location
          <select value={scene} onChange={(e) => choose(+e.target.value)}>
            {scenes.map((s, i) => (
              <option value={i} key={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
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
        onClick={() =>
          create(
            useCustom
              ? {
                  location: [Number(lon), Number(lat)],
                  address: address.trim() || undefined,
                  ambulance: unit,
                }
              : { scene, ambulance: unit },
          )
        }
      >
        Create & assign
        <ArrowRight />
      </button>
    </div>
  );
}

export function PlaceDetails({ h }: { h: Hospital }) {
  const activeDiverts = Object.entries(h.diversionByComplaint ?? {})
    .filter(([, v]) => v)
    .map(([k]) => label(k));
  return (
    <div className="stack">
      <div className="row">
        <Badge>{h.provenance}</Badge>
        <span>
          {h.divert
            ? "On full diversion"
            : activeDiverts.length
              ? `Diverting: ${activeDiverts.join(", ")}`
              : "Receiving"}
        </span>
      </div>
      {h.address && <small>{h.address}</small>}
      {h.phone && <small>Emergency desk: {h.phone}</small>}
      <div className="metrics">
        <Metric title="ED bays" value={h.available + "/" + h.total} />
        <Metric title="ICU beds" value={h.icu} />
        <Metric title="Ventilators" value={h.vents} />
      </div>
      <div className="metrics">
        <Metric title="NICU" value={h.nicu ?? 0} />
        <Metric title="OT" value={h.ot ?? 0} />
      </div>
      <div className="chips">
        {h.caps.map((c) => (
          <span key={c}>{c.replaceAll("_", " ")}</span>
        ))}
      </div>
      <small>
        {h.updated > 0
          ? `Updated ${Math.max(0, Math.floor((Date.now() - h.updated) / 60000))} min ago`
          : "Capacity unverified — awaiting hospital update"}
        {h.sourceLicense ? ` · ${h.sourceLicense}` : ""}
      </small>
    </div>
  );
}

export function Management({ state, act }: { state: State; act: Do }) {
  const a = state.me.role === "ADMIN";
  const auditor = state.me.role === "AUDITOR";
  const authority = state.me.role === "AUTHORITY_SUPERVISOR";
  const [dev, set] = useState<any[]>([]);
  const [logs, log] = useState<any[]>([]);
  const [anomalies, setAnomalies] = useState<any[]>([]);
  const [result, verify] = useState("");
  const [params, update] = useState(state.config);
  const [perf, monitor] = useState<any>();

  async function load() {
    if (a || authority) set(await request("/devices"));
    if (a || auditor) log(await request("/audit"));
    if (a || auditor || authority) setAnomalies(await request("/anomalies"));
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
          {perf.connected} connections · {perf.degradedIncidents ?? 0} degraded
          ·{" "}
          {perf.samples
            ? Math.round(perf.tickP95ms) +
              " ms p95 tick (" +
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
                    ? "Re-enable emergency alerting?"
                    : "Stop all active alerts globally (falls back to siren-only)?",
                )
              )
                void act(() =>
                  request("/alerts/stop", { halted: !state.halted }),
                );
            }}
          >
            {state.halted ? "Enable alerts" : "Kill switch · stop all alerts"}
          </button>
          <h3>Device registry</h3>
          {dev.length ? (
            dev.map((d) => (
              <div key={d.id} className="card">
                <div className="row">
                  <b>
                    {state.fleet.find((f) => f.id === d.ambulance_id)?.call ??
                      d.ambulance_id.slice(0, 8)}
                  </b>
                  <small>
                    {d.status} · {d.attestation_state} ·{" "}
                    {d.key_thumbprint.slice(0, 8)}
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
      {(a || auditor || authority) && anomalies.length > 0 && (
        <>
          <h3>Security anomalies</h3>
          {anomalies.slice(0, 12).map((ev) => (
            <div className="row" key={ev.id}>
              <small>
                <TriangleAlert size={13} />{" "}
                {new Date(ev.ts).toLocaleTimeString()}
              </small>
              <span>{label(ev.action)}</span>
            </div>
          ))}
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
