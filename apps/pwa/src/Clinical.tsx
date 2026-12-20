import { useEffect, useState, useRef } from "react";
import {
  Ambulance,
  Check,
  ChevronRight,
  ShieldCheck,
  ArrowRight,
  Clock,
  Hospital as HospitalIcon,
  Navigation,
  RefreshCw,
  LocateFixed,
  Megaphone,
} from "lucide-react";
import {
  complaints,
  legType,
  running,
  ended,
  type State,
  type Trip,
  type Triage,
  type Hospital,
} from "../../../packages/protocol/src/index.ts";
import {
  label,
  km,
  seconds,
  keypair,
  request,
  signed,
  type Do,
  type Session,
} from "../../web/src/client";
import {
  Badge,
  Metric,
  TripSelect,
  PlaceDetails,
  Timeline,
} from "../../web/src/Console";

const declineReasons = [
  "Capacity full",
  "Equipment unavailable",
  "No specialist on call",
  "Department diversion",
  "Other",
];

function Duty({
  state,
  act,
  signIn,
  trip,
}: {
  state: State;
  act: Do;
  signIn: (s: Session) => void;
  trip?: Trip;
}) {
  const [unit, choose] = useState(
    trip?.ambulance ?? state.fleet[0]?.id ?? "",
  );
  const [device, set] = useState<any>();

  useEffect(() => {
    set(undefined);
  }, [unit]);

  const register = async () => {
    const pair = await keypair(unit);
    const d = await request("/devices/enroll", {
      key: await crypto.subtle.exportKey("jwk", pair.publicKey),
      ambulance: unit,
    });
    set(d);
    if (d.status === "ACTIVE") {
      const proof = await signed(unit, d.id, "duty", unit);
      signIn(await request("/auth/device/token", proof));
    }
  };

  return (
    <div className="stack card">
      <h3 className="icontext">
        <ShieldCheck />
        Start duty
      </h3>
      <label>
        Vehicle
        <select value={unit} onChange={(e) => choose(e.target.value)}>
          {state.fleet.map((v) => (
            <option value={v.id} key={v.id}>
              {v.call}
            </option>
          ))}
        </select>
      </label>
      <p>
        {device?.status === "PENDING"
          ? "Pending approval. Ask an administrator to approve this device in Settings → Device registry."
          : device?.status === "REVOKED"
            ? "This device key was revoked. Use a newly provisioned terminal to enrol."
            : "A non-exportable ES256 device key will be created in this browser. An administrator must approve first use."}
      </p>
      <button className="primary lg" disabled={!unit} onClick={() => act(register)}>
        <ShieldCheck />
        {device ? "Check approval & start duty" : "Enrol or start duty"}
      </button>
    </div>
  );
}

function Hold({ submit }: { submit: () => void }) {
  const [held, set] = useState(false);
  const timer = useRef<number>(0);
  const stop = () => {
    clearTimeout(timer.current);
    set(false);
  };
  const start = () => {
    stop();
    set(true);
    timer.current = window.setTimeout(() => {
      stop();
      submit();
    }, 700);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      className={"hold primary lg " + (held ? "holding" : "")}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start();
      }}
      onPointerCancel={stop}
      onPointerUp={stop}
      onBlur={stop}
      onKeyDown={(e) => {
        if (!e.repeat && [" ", "Enter"].includes(e.key)) start();
      }}
      onKeyUp={stop}
    >
      <ShieldCheck />
      Hold to request activation
    </button>
  );
}

function TriageForm({ submit }: { submit: (t: Triage) => void }) {
  const [data, set] = useState<Triage>({
    category: "IMMEDIATE",
    complaint: "STROKE",
    age: "ADULT",
    sex: "U",
    flags: [],
  });
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        submit(data);
      }}
    >
      <h3>Patient triage</h3>
      {(
        [
          ["category", "Priority", ["IMMEDIATE", "URGENT", "DELAYED"]],
          ["complaint", "Complaint", complaints],
          [
            "age",
            "Age band",
            ["INFANT", "CHILD", "ADOLESCENT", "ADULT", "ELDERLY"],
          ],
          ["sex", "Sex", ["U", "F", "M"]],
        ] as const
      ).map(([k, title, values]) => (
        <label key={k}>
          {title}
          <select
            value={data[k]}
            onChange={(e) => set({ ...data, [k]: e.target.value })}
          >
            {values.map((s) => (
              <option key={s} value={s}>
                {s === "U" ? "Unknown" : label(s)}
              </option>
            ))}
          </select>
        </label>
      ))}
      <details>
        <summary>Resources, vitals & encrypted note</summary>
        <div className="stack mt">
          {(
            [
              "NEEDS_BLOOD",
              "TRAUMA_TEAM",
              "CATH_LAB",
              "STROKE_TEAM",
              "VENTILATOR",
              "ISOLATION",
            ] as const
          ).map((f) => (
            <label key={f} className="check">
              <input
                type="checkbox"
                checked={data.flags.includes(f)}
                onChange={(e) =>
                  set({
                    ...data,
                    flags: e.target.checked
                      ? [...data.flags, f]
                      : data.flags.filter((a) => a !== f),
                  })
                }
              />
              {label(f)}
            </label>
          ))}
          <div className="grid2">
            {(["hr", "spo2", "sbp", "rr", "gcs"] as const).map((k) => (
              <label key={k}>
                {k.toUpperCase()}
                <input
                  type="number"
                  value={data.vitals?.[k] ?? ""}
                  onChange={(e) =>
                    set({
                      ...data,
                      vitals: {
                        ...data.vitals,
                        [k]: e.target.value ? +e.target.value : undefined,
                      },
                    })
                  }
                />
              </label>
            ))}
          </div>
          <label>
            Clinical note (encrypted at rest, optional)
            <input
              type="text"
              maxLength={500}
              value={data.notes ?? ""}
              onChange={(e) =>
                set({
                  ...data,
                  notes: e.target.value || undefined,
                })
              }
            />
          </label>
        </div>
      </details>
      <button className="primary lg">
        Find hospitals
        <ArrowRight />
      </button>
    </form>
  );
}

export function Crew({
  state,
  t,
  act,
  signIn,
  select,
  streamGps,
  onToggleGps,
  online,
  notify,
}: {
  state: State;
  t?: Trip;
  act: Do;
  signIn: (s: Session) => void;
  select: (id: string) => void;
  streamGps: boolean;
  onToggleGps: (enabled: boolean) => void;
  online: boolean;
  notify: (text: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const vehicle = state.fleet.find((u) => u.id === state.me.sub);
  const cmd = (path: string, data = {}, method = "POST") =>
    request("/incidents/" + t!.id + "/" + path, data, method);
  const next = t?.route.steps.find((k) => k.at > t.s + 10);
  const manual = !!t && !t.auto && vehicle?.id === t.ambulance;
  const blocked = !online || state.halted || t?.paused || t?.degraded;
  function alertAhead() {
    if (!t?.canAlertAhead || blocked || !streamGps || sending) return;
    setSending(true);
    void act(async () => {
      const { notified, unconfirmed } = await request<{
        notified: number;
        unconfirmed: number;
      }>("/incidents/" + t.id + "/alert-ahead", { leg: t.leg });
      notify(
        `${notified} vehicle${notified === 1 ? "" : "s"} notified ahead` +
          (unconfirmed ? ` · ${unconfirmed} unconfirmed` : ""),
      );
    }).finally(() => setSending(false));
  }
  return (
    <div className="stack crew">
      <div className="row">
        <h2>Ambulance</h2>
        <Badge>{vehicle?.call ?? "Off duty"}</Badge>
      </div>
      <TripSelect state={state} trip={t} select={select} />
      {!vehicle && <Duty state={state} act={act} signIn={signIn} trip={t} />}
      {t ? (
        <>
          <div className="card stack">
            <div className="row">
              <b>
                {t.ref} · {state.fleet.find((v) => v.id === t.ambulance)?.call}
              </b>
              <Badge>{t.auto ? "SIM" : t.provenance}</Badge>
            </div>
            <h3>{label(t.phase)}</h3>
            <p>
              {t.destination
                ? state.hospitals.find((h) => h.id === t.destination)?.name
                : t.scene}
            </p>
            {running(t.phase) && (
              <>
                <div className="metrics">
                  <Metric title="ETA" value={seconds(t.eta)} />
                  <Metric title="km/h" value={Math.round(t.v * 3.6)} />
                  <Metric
                    title="Corridor"
                    value={t.degraded ? "Off" : km(t.L)}
                  />
                </div>
                {next && (
                  <div className="note">
                    <Navigation />
                    {label(next.turn)} · {next.name} in {km(next.at - t.s)}
                  </div>
                )}
                {manual && (
                  <button
                    className={streamGps ? "chosen" : ""}
                    onClick={() => onToggleGps(!streamGps)}
                  >
                    <LocateFixed />
                    {streamGps ? "Streaming live GPS" : "Stream device GPS"}
                  </button>
                )}
                {manual && (
                  <div className="crew-alert">
                    <button
                      className="alert-ahead lg wide"
                      disabled={
                        sending || blocked || !streamGps || !t.canAlertAhead
                      }
                      aria-busy={sending}
                      aria-describedby="ahead-hint"
                      onClick={alertAhead}
                    >
                      <Megaphone aria-hidden="true" />
                      Alert Vehicles Ahead
                    </button>
                    <small id="ahead-hint">
                      {sending
                        ? "Waiting for driver confirmations…"
                        : blocked
                          ? "Alerts suspended until tracking resumes."
                          : !streamGps
                            ? "Stream device GPS to enable alerts."
                            : !t.canAlertAhead
                              ? "Waiting for accurate GPS and a forward heading."
                              : "Only drivers ahead on this route · once per encounter"}
                    </small>
                  </div>
                )}
              </>
            )}
            {t.auto && (
              <p>
                Automated simulation run · controls are on the Simulation tab.
              </p>
            )}
            {vehicle && !t.auto && !manual && (
              <p>Assigned to another vehicle.</p>
            )}
            {manual && t.request && (
              <div className="note">
                <Clock />
                Signed request sent. Waiting for dispatch.
              </div>
            )}
            {manual &&
              !t.request &&
              (t.phase === "ASSIGNED" ||
                (t.phase === "ON_SCENE" && t.ack === "ACCEPTED")) && (
                <Hold
                  submit={() =>
                    act(async () =>
                      cmd(
                        "activate",
                        await signed(
                          t.ambulance,
                          state.me.device!,
                          t.id,
                          legType(t),
                        ),
                      ),
                    )
                  }
                />
              )}
            {manual && running(t.phase) && (
              <button
                className="primary lg"
                onClick={() => act(() => cmd("arrive"))}
              >
                Confirm arrival
                <Check />
              </button>
            )}
            {manual && t.phase === "AT_HOSPITAL" && (
              <button
                className="primary lg"
                onClick={() => act(() => cmd("close"))}
              >
                Complete handover
                <Check />
              </button>
            )}
          </div>
          {manual &&
            t.phase === "ON_SCENE" &&
            (!t.triage ? (
              <TriageForm submit={(d) => act(() => cmd("triage", d, "PUT"))} />
            ) : !t.destination ? (
              <div className="stack">
                <h3>Hospital recommendations</h3>
                <button
                  onClick={() =>
                    act(
                      () => cmd("triage", t.triage, "PUT"),
                      "Recommendations refreshed",
                    )
                  }
                >
                  <RefreshCw />
                  Refresh recommendations
                </button>
                <small>Decision support only — crew/medical control decides.</small>
                {t.rank.map((r) => {
                  const hosp = state.hospitals.find((h) => h.id === r.id);
                  return (
                    <div key={r.id} className="card stack">
                      <div className="row">
                        <b>{hosp?.name}</b>
                        <Badge>{hosp?.provenance ?? "LIVE"}</Badge>
                      </div>
                      {r.excluded.length ? (
                        <small>Excluded · {r.excluded.join(", ")}</small>
                      ) : (
                        <>
                          <p>
                            {Math.ceil(r.eta / 60)} min · Score{" "}
                            {r.score.toFixed(2)}
                          </p>
                          <small>{r.reasons.join(" · ")}</small>
                          <button
                            onClick={() =>
                              act(() =>
                                cmd("destination", { hospital_id: r.id }),
                              )
                            }
                          >
                            Confirm & pre-alert
                            <ChevronRight />
                          </button>
                        </>
                      )}
                      {r.warnings.map((w) => (
                        <small className="warning" key={w}>
                          {w}
                        </small>
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="note">
                <HospitalIcon />
                Pre-alert · {label(t.ack!)}
              </p>
            ))}
          <Timeline t={t} />
        </>
      ) : (
        <div className="empty">
          <Ambulance />
          <h3>Waiting for assignment</h3>
        </div>
      )}
    </div>
  );
}

export function HospitalPortal({
  state,
  act,
}: {
  state: State;
  act: Do;
}) {
  const h = state.hospitals[0];
  const [edit, set] = useState(false);
  const [form, change] = useState<Hospital>(h);
  const [divertReason, setReason] = useState<Record<string, string>>({});
  const incoming = state.trips.filter((t) => !ended(t.phase));

  if (!h) {
    return (
      <div className="wide-page">
        <div className="card empty">
          <HospitalIcon />
          <h3>No hospital profile linked to this account</h3>
          <p>Contact an administrator to assign your organisation.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="wide-page">
      <div className="row">
        <div>
          <small>EMERGENCY DEPARTMENT</small>
          <h2>{h.name}</h2>
        </div>
        <Badge>{h.provenance}</Badge>
      </div>
      <div className="clinical-cols">
        <div className="stack">
          <h3>Incoming patients · {incoming.length}</h3>
          {incoming.length === 0 && (
            <div className="card empty">
              <HospitalIcon />
              <h3>No incoming patients</h3>
              <p>Pre-alerts appear here as crews confirm a destination.</p>
            </div>
          )}
          {incoming.map((t) => {
            const targetId = t.notificationId ?? t.id;
            const reason = divertReason[t.id] || declineReasons[0];
            return (
              <div className="glass stack sheet" key={t.id}>
                <div className="row">
                  <b>
                    {t.ref} ·{" "}
                    {state.fleet.find((v) => v.id === t.ambulance)?.call}
                  </b>
                  <Badge>{t.auto ? "SIM" : t.provenance}</Badge>
                </div>
                <div className="metrics">
                  <Metric title="Arrival in" value={seconds(t.eta)} />
                  <Metric
                    title="Status"
                    value={
                      label(t.ack!) + (t.ackMethod === "SMS" ? " (SMS)" : "")
                    }
                  />
                </div>
                {t.triage && (
                  <>
                    <h3>
                      {label(t.triage.complaint)} · {label(t.triage.category)}
                    </h3>
                    <p>
                      {label(t.triage.age)} · {t.triage.sex} ·{" "}
                      {t.triage.flags.join(", ")}{" "}
                      {Object.entries(t.triage.vitals ?? {})
                        .map(([k, v]) => k.toUpperCase() + " " + v)
                        .join(" · ")}
                    </p>
                  </>
                )}
                {t.ack === "PENDING" && !t.auto && (
                  <div className="stack">
                    <div className="chips">
                      {declineReasons.map((r) => (
                        <button
                          key={r}
                          type="button"
                          className={reason === r ? "selected" : ""}
                          onClick={() =>
                            setReason({ ...divertReason, [t.id]: r })
                          }
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                    <div className="row">
                      <button
                        className="primary flex"
                        onClick={() =>
                          act(() =>
                            request(
                              "/hospital-notifications/" + targetId + "/ack",
                              { status: "ACCEPTED", reason: "" },
                            ),
                          )
                        }
                      >
                        Accept
                      </button>
                      <button
                        className="danger flex"
                        onClick={() =>
                          act(() =>
                            request(
                              "/hospital-notifications/" + targetId + "/ack",
                              { status: "DECLINED", reason },
                            ),
                          )
                        }
                      >
                        Divert ({reason})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="glass sheet stack">
          <h3>Resource availability</h3>
          <PlaceDetails h={h} />
          {!edit ? (
            <button
              onClick={() => {
                change(h);
                set(true);
              }}
            >
              <RefreshCw />
              Update capacity
            </button>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  const {
                    available,
                    total,
                    icu,
                    vents,
                    nicu,
                    ot,
                    divert,
                    diversionByComplaint,
                  } = form;
                  await request(
                    "/hospitals/" + h.id + "/resources",
                    {
                      available,
                      total,
                      icu,
                      vents,
                      nicu: nicu ?? 0,
                      ot: ot ?? 0,
                      divert,
                      diversionByComplaint: diversionByComplaint ?? {},
                    },
                    "PUT",
                  );
                  set(false);
                }, "Availability saved");
              }}
            >
              {(["available", "total", "icu", "vents", "nicu", "ot"] as const).map(
                (key, i) => (
                  <label key={key}>
                    {
                      [
                        "Available ED bays",
                        "Total ED bays",
                        "Available ICU beds",
                        "Available ventilators",
                        "Available NICU beds",
                        "Available OTs",
                      ][i]
                    }
                    <input
                      type="number"
                      max={200}
                      min={key === "total" ? 1 : 0}
                      required
                      value={form[key] ?? 0}
                      onChange={(e) =>
                        change({ ...form, [key]: +e.target.value })
                      }
                    />
                  </label>
                ),
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.divert}
                  onChange={(e) =>
                    change({ ...form, divert: e.target.checked })
                  }
                />
                Divert all incoming cases
              </label>
              <details>
                <summary>Per-specialty diversion</summary>
                <div className="stack mt">
                  {complaints.map((c) => (
                    <label className="check" key={c}>
                      <input
                        type="checkbox"
                        checked={!!form.diversionByComplaint?.[c]}
                        onChange={(e) =>
                          change({
                            ...form,
                            diversionByComplaint: {
                              ...(form.diversionByComplaint ?? {}),
                              [c]: e.target.checked,
                            },
                          })
                        }
                      />
                      Divert {label(c)}
                    </label>
                  ))}
                </div>
              </details>
              <button className="primary">Save availability</button>
              <button type="button" onClick={() => set(false)}>
                Cancel
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
