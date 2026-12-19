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
  ArrowLeft,
  LogOut,
  Play,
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
  demoLogin,
  remember,
  request,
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
const nav = [
  ["dispatch", Radio, "Dispatch"],
  ["crew", Ambulance, "Ambulance"],
  ["driver", Car, "Driver"],
  ["hospital1", Hospital, "Hospital"],
] as const;
const profiles = [
  ...nav,
  ["sim", Play, "Simulator"],
  ["supervisor", Users, "Supervisor"],
  ["admin", SlidersHorizontal, "Admin"],
  ["audit", ShieldCheck, "Auditor"],
] as const;
function App() {
  const [session, setSession] = useState<Session | null>(stored),
    [state, setState] = useState<State>(),
    [online, connect] = useState(false),
    [driver, setDriver] = useState(false);
  const [busy, working] = useState(false),
    [notice, tell] = useState(""),
    [error, warn] = useState(""),
    [modal, open] = useState(""),
    [facility, show] = useState<Facility>(),
    [focus, select] = useState("");
  const [light, theme] = useState(localStorage.getItem("theme") === "light"),
    [solid, opacity] = useState(localStorage.getItem("solid") === "yes");
  const [preview, setPreview] = useState<{
    route: Route;
    hospitals: Facility[];
  }>();
  const [prefs, pref] = useState<Preference>(
      () => JSON.parse(sessionStorage.getItem("pref") || "null") ?? defaultPref,
    ),
    [mode, setMode] = useState<Mode>("off");
  const [alert, setAlert] = useState<Alert | null>(null),
    [issue, problem] = useState(""),
    [sharing, shared] = useState(false);
  const socket = useRef<WebSocket | null>(null),
    current = useRef(mode),
    opts = useRef(prefs),
    last = useRef(""),
    sessionId = useRef("");
  const role = session?.me.role,
    isDriver = role === "CIVILIAN_DEVICE" || driver,
    clinic = role === "HOSPITAL_STAFF",
    crew = role === "AMBULANCE_CREW",
    auditor = role === "AUDITOR";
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
    sessionId.current = s?.me.session || "";
    setDriver(false);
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
  function change(alias: string) {
    if (alias === "driver" && role === "CIVILIAN_DEVICE") {
      open("");
      return;
    }
    void act(async () => {
      if (alias === "driver") {
        await logout();
        setDriver(true);
        return;
      }
      const login = await demoLogin(alias);
      if (stored()) await request("/auth/logout", {}).catch(() => {});
      enter(login);
    });
  }
  const start = (scenario = 1, seed = 42, mode = "AMBUPATH") =>
    act(async () => {
      if (!role || !simRoles.includes(role)) enter(await demoLogin("sim"));
      const result = await request("/sim/runs", { scenario, seed, mode });
      select(result.id);
      open("");
    });
  useEffect(() => {
    const target = new URLSearchParams(location.search).get("view");
    if (target && profiles.some(([p]) => p === target)) {
      history.replaceState(null, "", "/");
      change(target);
    }
    function load() {
      request("/preview")
        .then(setPreview)
        .catch(() => {
          warn("Waiting for local routing and map services…");
          timer = window.setTimeout(load, 4000);
        });
    }
    let timer = 0;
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
    if (preview && error.startsWith("Waiting for local")) warn("");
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
    let disposed = false,
      retry = 0,
      watch: number | undefined,
      lastPong = Date.now(),
      dismiss = 0;
    const refresh = setTimeout(
      () => {
        void act(async () => {
          const s = await request<Session>("/auth/refresh", {});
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
      let processing = Promise.resolve(),
        initialMode = false;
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
              (t: any) => t.leg === last.current && (t.degraded || t.paused),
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
            clearTimeout(dismiss);
            if (a.stage === "CLEAR") {
              window.speechSynthesis?.cancel();
              dismiss = window.setTimeout(() => setAlert(null), 3500);
            } else {
              if (opts.current.voice)
                speak(
                  message(a, opts.current.language),
                  opts.current.language,
                  () => problem("Voice unavailable · check language support"),
                );
              if (a.stage !== "A1")
                navigator.vibrate?.(a.stage === "A2" ? [150] : [120, 80, 120]);
              if (
                a.stage === "A1" &&
                "Notification" in window &&
                Notification.permission === "granted"
              )
                void navigator.serviceWorker?.ready.then((r) =>
                  r.showNotification("AmbuPath · SIMULATION", {
                    body: message(a, opts.current.language),
                    tag: a.leg,
                  }),
                );
              dismiss = window.setTimeout(
                () => setAlert(null),
                a.stage === "A1" ? 20000 : 12000,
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
        let gh = "",
          sent = 0;
        watch = navigator.geolocation.watchPosition(
          (pos) => {
            if (
              ws.readyState !== 1 ||
              !initialMode ||
              current.current !== "gps"
            )
              return;
            const p = pos.coords,
              point: [number, number] = [p.longitude, p.latitude],
              cell = hash(point);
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
    }
    attach();
    return () => {
      disposed = true;
      clearTimeout(retry);
      clearTimeout(refresh);
      clearTimeout(dismiss);
      socket.current?.close();
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    };
  }, [session, mode]);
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
  const profile = role
    ? {
        DISPATCHER: "dispatch",
        AMBULANCE_CREW: "crew",
        CIVILIAN_DEVICE: "driver",
        HOSPITAL_STAFF: "hospital1",
        SIM_OPERATOR: "sim",
        AUTHORITY_SUPERVISOR: "supervisor",
        ADMIN: "admin",
        AUDITOR: "audit",
      }[role]
    : undefined;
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
              : (t.fixAge ?? 0) + " s stale · simulated SMS")
          : "";
  return (
    <>
      <header>
        <button
          className="brand"
          aria-label="AmbuPath home"
          onClick={() => {
            if (session || driver) void act(logout);
            else open("Sources & safety");
          }}
        >
          <img src="/icon.svg" alt="" />
          Ambu<span>Path</span>
        </button>
        <nav>
          {nav.map(([key, Icon, name]) => (
            <button
              key={key}
              onClick={() => change(key)}
              className={
                profile === key || (key === "driver" && isDriver)
                  ? "selected"
                  : ""
              }
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
        <div className="top-actions">
          <button
            className="demo-badge"
            onClick={() => open("Sources & safety")}
          >
            <Badge>Demo</Badge>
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
            aria-label="Workspaces"
            onClick={() => open("Workspaces")}
          >
            <span className="avatar">
              {session ? session.me.name.slice(0, 1) : <Users />}
            </span>
            <span>
              {profile
                ? profiles.find((p) => p[0] === profile)?.[2]
                : "Sign in"}
            </span>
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
        <HospitalPortal
          key={state.me.id}
          state={state}
          act={act}
          switchTo={change}
        />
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
                run={() => start()}
                login={change}
                settings={() => open("Configure simulation")}
              />
            ) : state ? (
              crew ? (
                <Crew
                  state={state}
                  t={t}
                  act={act}
                  signIn={enter}
                  select={select}
                />
              ) : (
                <Control
                  t={t}
                  state={state}
                  act={act}
                  select={select}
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
              <div className="empty">Loading the New Delhi road network…</div>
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
                Route preview · simulated vehicle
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
          {modal === "Workspaces" ? (
            <>
              <p>
                Open a local demo workspace. Each tab can run as a different
                role.
              </p>
              <div className="grid2">
                {profiles.map(([key, Icon, name]) => (
                  <button
                    key={key}
                    onClick={() => change(key)}
                    className={"choice " + (profile === key ? "selected" : "")}
                  >
                    <Icon />
                    {name}
                  </button>
                ))}
              </div>
              <button onClick={() => open("Staff sign in")}>
                <LockKeyhole />
                Use credentials
              </button>
              <label className="check">
                <input
                  type="checkbox"
                  checked={solid}
                  onChange={(e) => opacity(e.target.checked)}
                />
                Solid panels
              </label>
              {(session || driver) && (
                <button onClick={() => act(logout)}>
                  <LogOut />
                  Sign out
                </button>
              )}
            </>
          ) : modal === "Staff sign in" ? (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const body = Object.fromEntries(new FormData(e.currentTarget));
                void act(async () =>
                  enter(await request("/auth/staff/login", body)),
                );
              }}
            >
              <label>
                Email
                <input name="email" type="email" required />
              </label>
              <label>
                Password
                <input name="password" type="password" required />
              </label>
              <label>
                Authenticator code
                <input
                  name="otp"
                  inputMode="numeric"
                  required
                  pattern="[0-9]{6}"
                />
              </label>
              <button className="primary">Sign in</button>
              <button type="button" onClick={() => open("Workspaces")}>
                <ArrowLeft />
                Demo accounts
              </button>
            </form>
          ) : modal === "New incident" && state ? (
            <IncidentForm
              state={state}
              create={(scene, ambulance) =>
                act(async () => {
                  const r = await request("/incidents", { scene, ambulance });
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
                Simulated time · {t.mode} · seed {t.seed} · results depend on
                the model assumptions.
              </p>
              {t.comparison && (
                <div className="card stack">
                  <h3>Primary road route · model comparison</h3>
                  <p>
                    With alerts {t.comparison.withAlerts} s · Siren only{" "}
                    {t.comparison.baseline} s
                  </p>
                  <small>
                    One simulated leg. Assumed 80% participation, 72% yielding
                    and four seconds of response delay. Excludes manual faults
                    and diversions. This is not a field estimate.
                  </small>
                </div>
              )}
              <Timeline t={t} />
            </>
          ) : modal === "Sources & safety" ? (
            <>
              <p className="note">
                <ShieldCheck />
                Training environment only. No public emergency service, hospital
                or carrier is contacted.
              </p>
              <h3>Live components</h3>
              <p>
                OpenStreetMap geometry · local OSRM routing · signed messages ·
                browser speech when supported.
              </p>
              <h3>Simulated</h3>
              <p>
                Units, cases, driver agents, traffic, hospital capacity and SMS
                delivery. Results depend on the simulation assumptions.
              </p>
              <h3>Integration placeholders</h3>
              <p>
                External dispatch, government identity and hospital systems.
                Foreground alerts only. Do not use for real emergencies or while
                driving.
              </p>
            </>
          ) : facility ? (
            <PlaceDetails h={facility} />
          ) : null}
        </Modal>
      )}
      <footer>
        <span className="icontext">
          <Activity />
          AmbuPath <b>·</b> Training environment
        </span>
        <span className="icontext">
          <span className={"dot " + (session && !online ? "" : "good")} />
          {session ? (online ? "Connected" : "Offline") : "Local simulation"}
        </span>
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
if ("serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
