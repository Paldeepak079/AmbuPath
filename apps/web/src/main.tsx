import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Moon,
  Sun,
  X,
  ChevronDown,
  ShieldCheck,
  Radio,
  Ambulance,
  Hospital,
  Car,
  WifiOff,
  SlidersHorizontal,
  LogOut,
  Users,
  Activity,
  LockKeyhole,
} from "lucide-react";
import { CityMap } from "./CityMap";
import {
  Intro,
  Setup,
  IncidentForm,
  Playback,
  PlaceDetails,
  Control,
  Management,
  Badge,
  Timeline,
  DataSourcesPanel,
} from "./Console";
import { Crew, HospitalPortal } from "../../pwa/src/Clinical";
import {
  Driver,
  defaultPref,
  type Preference,
  type Mode,
} from "../../pwa/src/Driver";
import { speak, message } from "../../pwa/src/voice";
import { verifier } from "../../pwa/src/verify";
import { hash } from "../../../packages/core/src/geo.ts";
import {
  ended,
  simRoles,
  type Alert,
  type State,
  type Hospital as Facility,
  type Route,
} from "../../../packages/protocol/src/index.ts";
import {
  remember,
  request,
  staffLogin,
  stored,
  type Session,
  type Do,
} from "./client";
import "./style.css";

function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="glass modal"
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="stack sheet">
        <div className="row">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

type PublicConfig = {
  appEnv: string;
  allowSimulation: boolean;
  regionName: string;
  vapidPublicKey: string | null;
};

function App() {
  const [session, setSession] = useState<Session | null>(stored);
  const [state, setState] = useState<State>();
  const [online, connect] = useState(false);
  const [driver, setDriver] = useState(false);
  const [streamGps, setStreamGps] = useState(false);
  const [publicCfg, setPublicCfg] = useState<PublicConfig>({
    appEnv: "development",
    allowSimulation: false,
    regionName: "New Delhi",
    vapidPublicKey: null,
  });
  const [busy, working] = useState(false);
  const [notice, tell] = useState("");
  const [error, warn] = useState("");
  const [modal, open] = useState("");
  const [facility, show] = useState<Facility>();
  const [focus, select] = useState("");
  const [light, theme] = useState(localStorage.getItem("theme") === "light");
  const [solid, opacity] = useState(localStorage.getItem("solid") === "yes");
  const [preview, setPreview] = useState<{
    route: Route;
    hospitals: Facility[];
  }>();
  const [prefs, pref] = useState<Preference>(
    () => JSON.parse(sessionStorage.getItem("pref") || "null") ?? defaultPref,
  );
  const [mode, setMode] = useState<Mode>("off");
  const [alert, setAlert] = useState<Alert | null>(null);
  const [issue, problem] = useState("");
  const [sharing, shared] = useState(false);

  const socket = useRef<WebSocket | null>(null);
  const current = useRef(mode);
  const opts = useRef(prefs);
  const last = useRef("");

  const role = session?.me.role;
  const isDriver = role === "CIVILIAN_DEVICE" || driver;
  const clinic = role === "HOSPITAL_STAFF";
  const crew = role === "AMBULANCE_CREW";
  const auditor = role === "AUDITOR";
  const trips = state?.trips ?? [];
  const t =
    trips.find((x) => x.id === focus) ??
    trips.find((x) => !ended(x.phase)) ??
    trips[0];

  function stopAudio() {
    window.speechSynthesis?.cancel();
    setAlert(null);
  }

  function drive(next: Mode) {
    current.current = next;
    setMode(next);
    stopAudio();
    shared(false);
    problem("");
    if (socket.current?.readyState === 1)
      socket.current.send(JSON.stringify({ type: "drive", mode: next }));
  }

  function enter(s: Session | null) {
    remember(s);
    setSession(s);
    setDriver(false);
    setStreamGps(false);
    connect(false);
    setState(undefined);
    select("");
    drive("off");
    open("");
    warn("");
  }

  const act: Do = async (fn, ok) => {
    working(true);
    warn("");
    tell("");
    try {
      await fn();
      if (ok) tell(ok);
    } catch (e) {
      warn((e as Error).message || "Action failed");
    } finally {
      working(false);
    }
  };

  async function logout() {
    if (stored()) await request("/auth/logout", {}).catch(() => {});
    enter(null);
  }

  const start = (scenario = 1, seed = 42, mode = "AMBUPATH") =>
    act(async () => {
      const result = await request("/sim/runs", { scenario, seed, mode });
      select(result.id);
      open("");
    });

  useEffect(() => {
    const view = new URLSearchParams(location.search).get("view");
    if (view === "driver") {
      history.replaceState(null, "", "/");
      setDriver(true);
    } else if (view && ["dispatch", "crew", "hospital"].includes(view)) {
      history.replaceState(null, "", "/");
      if (!stored()) open("Staff sign in");
    }
    request<PublicConfig>("/config/public")
      .then(setPublicCfg)
      .catch(() => {});

    let timer = 0;
    function load() {
      request("/preview")
        .then(setPreview)
        .catch(() => {
          warn("Waiting for routing and database services…");
          timer = window.setTimeout(load, 4000);
        });
    }
    load();
    const expire = () => {
      enter(null);
      warn("Your session ended. Sign in again.");
    };
    window.addEventListener("session-expired", expire);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("session-expired", expire);
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const handle = setTimeout(() => tell(""), 4000);
    return () => clearTimeout(handle);
  }, [notice]);

  useEffect(() => {
    if (preview && error.startsWith("Waiting for routing")) warn("");
  }, [preview]);

  useEffect(() => {
    document.documentElement.dataset.theme = light ? "light" : "dark";
    localStorage.setItem("theme", light ? "light" : "dark");
  }, [light]);

  useEffect(() => {
    document.documentElement.classList.toggle("solid", solid);
    localStorage.setItem("solid", solid ? "yes" : "no");
  }, [solid]);

  useEffect(() => {
    if (!session) return;
    let disposed = false;
    let retry = 0;
    let watch: number | undefined;
    let ambWatch: number | undefined;
    let lastPong = Date.now();
    let dismiss = 0;

    const refresh = setTimeout(
      () => {
        void act(async () => {
          const s = await request<Session>("/auth/refresh", {
            refresh_token: session.refresh_token,
          });
          remember(s);
          setSession(s);
        });
      },
      Math.max(0, session.expires - Date.now() - 60000),
    );

    function attach() {
      if (disposed) return;
      const ws = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/ws/v1",
      );
      socket.current = ws;
      lastPong = Date.now();
      let verify: Awaited<ReturnType<typeof verifier>> | null = null;
      let processing = Promise.resolve();
      let initialMode = false;

      ws.onopen = () =>
        ws.send(JSON.stringify({ type: "auth", token: session!.token }));

      ws.onmessage = (msg) => {
        if (disposed) return;
        lastPong = Date.now();
        const { type, payload } = JSON.parse(msg.data);
        if (type === "snapshot") {
          if (
            !verify &&
            current.current !== "off" &&
            !ws.protocol &&
            ws.readyState === 1 &&
            !initialMode
          ) {
            initialMode = true;
            ws.send(JSON.stringify({ type: "drive", mode: current.current }));
          }
          connect(true);
          setState(payload);
          if (
            payload.halted ||
            payload.trips.some(
              (x: any) => x.leg === last.current && (x.degraded || x.paused),
            )
          )
            stopAudio();
          return;
        }
        if (
          current.current === "off" ||
          !(type === "hotcells.update" || type.startsWith("alert."))
        )
          return;
        processing = processing
          .then(async () => {
            verify ??= await verifier();
            const a = await verify.check(
              payload.jws,
              type === "hotcells.update",
            );
            if (!a || disposed || current.current === "off") return;
            last.current = a.leg;
            setAlert(a);
            let spoken = false;
            clearTimeout(dismiss);
            if (a.stage === "CLEAR") {
              window.speechSynthesis?.cancel();
              dismiss = window.setTimeout(() => setAlert(null), 3500);
            } else {
              if (opts.current.voice) {
                spoken = true;
                speak(
                  message(a, opts.current.language),
                  opts.current.language,
                  () => problem("Voice unavailable · check language support"),
                );
              }
              if (a.stage !== "A1")
                navigator.vibrate?.(a.stage === "A2" ? [150] : [120, 80, 120]);
              if (
                a.stage === "A1" &&
                "Notification" in window &&
                Notification.permission === "granted"
              )
                void navigator.serviceWorker?.ready.then((r) =>
                  r.showNotification("AmbuPath Alert", {
                    body: message(a, opts.current.language),
                    tag: a.leg,
                  }),
                );
              dismiss = window.setTimeout(
                () => setAlert(null),
                a.stage === "A1" ? 20000 : 12000,
              );
            }
            if (ws.readyState === 1 && a.jti) {
              ws.send(
                JSON.stringify({
                  type: "civ.receipt",
                  payload: {
                    alert_jti: a.jti,
                    leg: a.leg,
                    displayed_at: new Date().toISOString(),
                    spoken,
                    rejected: false,
                  },
                }),
              );
            }
          })
          .catch(() =>
            problem("Message could not be verified. Alert suppressed."),
          );
      };

      ws.onclose = () => {
        if (disposed) return;
        connect(false);
        stopAudio();
        shared(false);
        if (Date.now() > session!.expires) {
          enter(null);
          return;
        }
        retry = window.setTimeout(attach, 2000);
      };

      const heartbeat = setInterval(() => {
        if (ws.readyState === 1) {
          if (Date.now() - lastPong > 10000) {
            ws.close();
            return;
          }
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 3500);
      ws.addEventListener("close", () => clearInterval(heartbeat));

      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      if (
        current.current === "gps" &&
        opts.current.location &&
        navigator.geolocation
      ) {
        let gh = "";
        let sent = 0;
        watch = navigator.geolocation.watchPosition(
          (pos) => {
            if (
              ws.readyState !== 1 ||
              !initialMode ||
              current.current !== "gps"
            )
              return;
            const p = pos.coords;
            const point: [number, number] = [p.longitude, p.latitude];
            const cell = hash(point);
            if (cell.slice(0, 5) !== gh) {
              gh = cell.slice(0, 5);
              ws.send(JSON.stringify({ type: "civ.subscribe", gh5: gh }));
            }
            const interval = verify?.cadence(cell) ?? Infinity;
            shared(isFinite(interval));
            if (Date.now() - sent >= interval * 1000) {
              ws.send(
                JSON.stringify({
                  type: "presence.update",
                  payload: {
                    point,
                    speed: p.speed ?? 0,
                    heading: p.heading,
                    accuracy: p.accuracy,
                    ts: Math.round(pos.timestamp),
                  },
                }),
              );
              sent = Date.now();
            }
          },
          () => problem("Location unavailable · permission or GPS required"),
          { enableHighAccuracy: true, maximumAge: 2000 },
        );
      }

      if (ambWatch !== undefined) navigator.geolocation.clearWatch(ambWatch);
      if (
        session!.me.role === "AMBULANCE_CREW" &&
        session!.me.device &&
        streamGps &&
        navigator.geolocation
      ) {
        ambWatch = navigator.geolocation.watchPosition(
          (pos) => {
            if (ws.readyState !== 1) return;
            const p = pos.coords;
            ws.send(
              JSON.stringify({
                type: "amb.position",
                payload: {
                  point: [p.longitude, p.latitude],
                  speed: p.speed ?? 0,
                  heading: p.heading,
                  accuracy: p.accuracy,
                  ts: Math.round(pos.timestamp),
                },
              }),
            );
          },
          () => warn("Ambulance GPS unavailable · check location permissions"),
          { enableHighAccuracy: true, maximumAge: 1000 },
        );
      }
    }

    attach();
    return () => {
      disposed = true;
      clearTimeout(retry);
      clearTimeout(refresh);
      clearTimeout(dismiss);
      socket.current?.close();
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      if (ambWatch !== undefined) navigator.geolocation.clearWatch(ambWatch);
    };
  }, [session, mode, streamGps]);

  function saveDriver(p: Preference) {
    void act(async () => {
      if (role !== "CIVILIAN_DEVICE")
        enter(await request("/civilians/register", p));
      else await request("/civilians/me/consent", p, "PUT");
      pref(p);
      opts.current = p;
      sessionStorage.setItem("pref", JSON.stringify(p));
      drive(!p.alerts ? "off" : p.location ? "gps" : "virtual");
    }, "Preferences saved");
  }

  const route = t?.route ?? preview?.route;
  const inspector = state && t?.auto && role && simRoles.includes(role);
  const advisory =
    !online && session
      ? "Reconnecting · alerts suspended"
      : state?.halted
        ? "Responses stopped by supervisor"
        : t?.degraded
          ? "Location unreliable · A2 & A3 suspended · " +
            (t.noise > 50
              ? "GPS ±" + t.noise + " m"
              : (t.fixAge ?? 0) + " s stale · SMS fallback")
          : "";

  return (
    <>
      <header>
        <button
          className="brand"
          aria-label="AmbuPath home"
          onClick={() => {
            if (session || driver) void act(logout);
            else open("Data sources");
          }}
        >
          <img src="/icon.svg" alt="" />
          Ambu<span>Path</span>
        </button>
        <nav>
          <button
            className={isDriver ? "selected" : ""}
            onClick={() => {
              if (role !== "CIVILIAN_DEVICE") {
                void act(async () => {
                  if (stored()) await logout();
                  setDriver(true);
                });
              }
            }}
          >
            <Car />
            Driver
          </button>
          <button
            className={role === "DISPATCHER" ? "selected" : ""}
            onClick={() => open(session ? "Account" : "Staff sign in")}
          >
            <Radio />
            Dispatch
          </button>
          <button
            className={crew ? "selected" : ""}
            onClick={() => open(session ? "Account" : "Staff sign in")}
          >
            <Ambulance />
            Ambulance
          </button>
          <button
            className={clinic ? "selected" : ""}
            onClick={() => open(session ? "Account" : "Staff sign in")}
          >
            <Hospital />
            Hospital
          </button>
        </nav>
        <div className="top-actions">
          <button
            className="sources-badge"
            onClick={() => open("Data sources")}
          >
            <Badge>{state?.provenance ?? "Sources"}</Badge>
          </button>
          <button
            className="icon"
            title="Toggle theme"
            aria-label="Toggle theme"
            onClick={() => theme(!light)}
          >
            {light ? <Moon /> : <Sun />}
          </button>
          <button
            className="profile"
            aria-label={session ? "Account" : "Sign in"}
            onClick={() => open(session ? "Account" : "Staff sign in")}
          >
            <span className="avatar">
              {session ? session.me.name.slice(0, 1) : <Users />}
            </span>
            <span>{session ? session.me.name : "Sign in"}</span>
            <ChevronDown />
          </button>
        </div>
      </header>
      <div id="messages" aria-live="polite">
        {advisory && (
          <div className="banner">
            <WifiOff />
            {advisory}
          </div>
        )}
        {(error || notice) && !modal && (
          <button
            className={"toast " + (error ? "warning" : "")}
            onClick={() => {
              warn("");
              tell("");
            }}
          >
            {error || notice}
            <X />
          </button>
        )}
      </div>
      {busy && <div className="loading" />}
      {isDriver ? (
        <Driver
          key={session?.me.id || "new"}
          registered={role === "CIVILIAN_DEVICE"}
          pref={prefs}
          save={saveDriver}
          drive={drive}
          mode={mode}
          allowSimulation={publicCfg.allowSimulation}
          vapidKey={publicCfg.vapidPublicKey}
          erase={() =>
            act(async () => {
              await request("/civilians/me", undefined, "DELETE");
              sessionStorage.removeItem("pref");
              pref(defaultPref);
              enter(null);
            }, "Registration erased")
          }
          alert={alert}
          online={online}
          act={act}
          error={issue}
          sharing={sharing}
        />
      ) : clinic && state ? (
        <HospitalPortal key={state.me.id} state={state} act={act} />
      ) : auditor && state ? (
        <div className="wide-page">
          <h2>Audit log</h2>
          <Management state={state} act={act} />
        </div>
      ) : (
        <main className={session ? "workspace" : "landing"}>
          <aside className="glass stack">
            {!session ? (
              <Intro
                route={preview?.route}
                regionName={publicCfg.regionName}
                allowSimulation={publicCfg.allowSimulation}
                openLogin={() => open("Staff sign in")}
                openDriver={() => setDriver(true)}
                openSim={() => open("Staff sign in")}
              />
            ) : state ? (
              crew ? (
                <Crew
                  state={state}
                  t={t}
                  act={act}
                  signIn={enter}
                  select={select}
                  streamGps={streamGps}
                  onToggleGps={setStreamGps}
                />
              ) : (
                <Control
                  t={t}
                  state={state}
                  act={act}
                  select={select}
                  allowSimulation={publicCfg.allowSimulation}
                  configure={() => open("Configure simulation")}
                  create={() => open("New incident")}
                  tools={() => open("Workspace settings")}
                />
              )
            ) : (
              <p>Connecting to the response desk…</p>
            )}
          </aside>
          <div className="stage">
            {route ? (
              <CityMap
                route={route}
                trip={t}
                hospitals={state?.hospitals ?? preview?.hospitals ?? []}
                light={light}
                unit={state?.fleet.find((v) => v.id === t?.ambulance)?.call}
                selectHospital={(h) => {
                  show(h);
                  open(h.name);
                }}
              />
            ) : (
              <div className="empty">Loading the road network…</div>
            )}
            {inspector && (
              <Playback
                key={t.id}
                t={t}
                act={act}
                onSelect={select}
                expand={() => open("Playback details")}
              />
            )}
            {!session && (
              <div className="preview-label glass">
                <span className="dot" />
                OSRM routing preview
              </div>
            )}
          </div>
        </main>
      )}
      {modal && (
        <Modal
          title={modal}
          close={() => {
            open("");
            warn("");
          }}
        >
          {error && <div className="warning note">{error}</div>}
          {modal === "Staff sign in" ? (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const body = new FormData(e.currentTarget);
                void act(async () =>
                  enter(
                    await staffLogin(
                      String(body.get("email") || ""),
                      String(body.get("password") || ""),
                      String(body.get("otp") || ""),
                    ),
                  ),
                );
              }}
            >
              <p>
                Sign in with your provisioned staff email, password and TOTP
                authenticator code.
              </p>
              <label>
                Email
                <input
                  name="email"
                  type="email"
                  autoComplete="username"
                  required
                />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              <label>
                Authenticator code (6 digits)
                <input
                  name="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  pattern="[0-9]{6}"
                />
              </label>
              <button className="primary">
                <LockKeyhole />
                Sign in
              </button>
              <button
                type="button"
                onClick={() => {
                  open("");
                  setDriver(true);
                }}
              >
                <Car />
                Continue to Driver Mode (No account)
              </button>
            </form>
          ) : modal === "Account" ? (
            <div className="stack">
              <p>
                Signed in as <b>{session?.me.name}</b> ({session?.me.role})
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={solid}
                  onChange={(e) => opacity(e.target.checked)}
                />
                Solid high-opacity panels
              </label>
              <button onClick={() => open("Data sources")}>
                <ShieldCheck />
                Data sources & status
              </button>
              {session && (
                <button onClick={() => open("Workspace settings")}>
                  <SlidersHorizontal />
                  Workspace settings
                </button>
              )}
              <button className="danger" onClick={() => act(logout)}>
                <LogOut />
                Sign out
              </button>
            </div>
          ) : modal === "New incident" && state ? (
            <IncidentForm
              state={state}
              create={(payload) =>
                act(async () => {
                  const r = await request("/incidents", payload);
                  select(r.id);
                  open("");
                })
              }
            />
          ) : modal === "Configure simulation" ? (
            <Setup start={start} />
          ) : modal === "Workspace settings" && state ? (
            <Management state={state} act={act} />
          ) : modal === "Playback details" && t ? (
            <>
              <p>
                Elapsed · {t.mode} · seed {t.seed} · results depend on the model
                assumptions.
              </p>
              {t.comparison && (
                <div className="card stack">
                  <h3>Primary road route · model comparison</h3>
                  <p>
                    With alerts {t.comparison.withAlerts} s · Siren only{" "}
                    {t.comparison.baseline} s
                  </p>
                  <small>
                    One simulated leg. Model-conditional — not a field estimate.
                  </small>
                </div>
              )}
              <Timeline t={t} />
            </>
          ) : modal === "Data sources" ? (
            <DataSourcesPanel />
          ) : facility ? (
            <PlaceDetails h={facility} />
          ) : null}
        </Modal>
      )}
      <footer>
        <span className="icontext">
          <Activity />
          AmbuPath <b>·</b> {publicCfg.regionName}
        </span>
        <span className="icontext">
          <span className={"dot " + (session && !online ? "" : "good")} />
          {session ? (online ? "Connected" : "Offline") : "Ready"}
        </span>
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
if ("serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
