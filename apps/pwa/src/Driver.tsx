import { useState } from "react";
import {
  ShieldCheck,
  Volume2,
  Radio,
  Waves,
  ArrowLeft,
  Check,
  TriangleAlert,
} from "lucide-react";
import {
  isCrewAhead,
  type Alert,
} from "../../../packages/protocol/src/index.ts";
import { Badge } from "../../web/src/Console";
import { request, type Do } from "../../web/src/client";
import { packs, speak, message, type Language } from "./voice";

export type Preference = {
  alerts: boolean;
  voice: boolean;
  location: boolean;
  language: Language;
};

export type Mode = "virtual" | "gps" | "off";

export const defaultPref: Preference = {
  alerts: true,
  voice: true,
  location: true,
  language: "en",
};

export function Driver({
  registered,
  pref,
  save,
  mode,
  drive,
  erase,
  alert: a,
  online,
  act,
  error,
  sharing,
  allowSimulation,
  vapidKey,
}: {
  registered: boolean;
  pref: Preference;
  save: (x: Preference) => void;
  mode: Mode;
  drive: (x: Mode) => void;
  erase: () => void;
  alert: Alert | null;
  online: boolean;
  act: Do;
  error: string;
  sharing: boolean;
  allowSimulation: boolean;
  vapidKey: string | null;
}) {
  const [data, set] = useState<Preference>(
    allowSimulation ? pref : { ...pref, location: true },
  );
  const [info, inspect] = useState<any>();
  const [voiceFail, fail] = useState(false);
  const [permission, notify] = useState(
    "Notification" in window ? Notification.permission : "unavailable",
  );
  const [pushSaved, setPushSaved] = useState(false);
  const canSubscribe =
    registered && pref.alerts && vapidKey && "serviceWorker" in navigator && "PushManager" in window;
  const hi = pref.language === "hi";
  const urgent = a && (a.stage === "A2" || a.stage === "A3");
  const crewAhead = a && isCrewAhead(a);

  async function enablePush() {
    const p = permission === "granted" ? permission : await Notification.requestPermission();
    notify(p);
    if (p === "granted" && canSubscribe && vapidKey) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKey,
      });
      await request("/civilians/me/push-subscription", sub.toJSON());
      setPushSaved(true);
    }
  }

  return (
    <div className="driver stack">
      <div className="row">
        <h2>Driver mode</h2>
        <Badge>{a ? a.provenance : mode === "gps" ? "LIVE GPS" : "STANDBY"}</Badge>
      </div>
      {registered && (
        <div
          className={
            "driver-screen " +
            (a?.stage || "") +
            (crewAhead ? " crew-urgent" : "")
          }
          role={crewAhead ? "alert" : undefined}
          aria-live={urgent ? "assertive" : "polite"}
        >
          {a && crewAhead ? (
            <>
              <small>
                {a.provenance} · {hi ? "तत्काल चेतावनी" : "Urgent crew alert"}
              </small>
              <TriangleAlert aria-hidden="true" />
              <h2 lang={packs[pref.language].lang}>
                {message(a, pref.language)}
              </h2>
              <small>
                {hi
                  ? "यातायात नियमों का पालन करें।"
                  : "Follow traffic rules. Do not run signals."}
              </small>
            </>
          ) : a ? (
            <>
              <small>
                {a.provenance} · {a.stage}
              </small>
              {urgent && a.dir === "SAME" ? (
                <ArrowLeft />
              ) : a.stage === "CLEAR" ? (
                <Check />
              ) : (
                <Waves />
              )}
              <h2>
                {a.stage === "CLEAR"
                  ? hi
                    ? "रास्ता साफ़"
                    : "All clear"
                  : a.stage === "A1"
                    ? a.ttr < 60
                      ? "< 1 min"
                      : "~ " + Math.round(a.ttr / 60) + " min"
                    : a.stage === "A2" && a.dir === "SAME"
                      ? hi
                        ? "बाएँ रहें"
                        : "Keep left"
                      : hi
                        ? "रास्ता दें"
                        : "Give way safely"}
              </h2>
              <b>
                {urgent
                  ? a.dir === "SAME"
                    ? hi
                      ? "पीछे एम्बुलेंस"
                      : "Ambulance behind you"
                    : hi
                      ? "एम्बुलेंस पास है"
                      : "Ambulance nearby"
                  : message(a, pref.language)}
              </b>
              {urgent && (
                <small>
                  {hi
                    ? "यातायात नियमों का पालन करें।"
                    : "Follow traffic rules. Do not run signals."}
                </small>
              )}
            </>
          ) : (
            <>
              <Radio />
              <h3>
                {mode === "off"
                  ? "Drive mode paused"
                  : online
                    ? "Listening for signed alerts"
                    : "Connection lost"}
              </h3>
              <small>
                {mode === "gps"
                  ? sharing
                    ? "Sharing inside an active corridor cell"
                    : "Outside active corridor cells · nothing sent"
                  : mode === "virtual"
                    ? "Subscribed to simulation corridor · no GPS sent"
                    : "Location off"}
              </small>
            </>
          )}
        </div>
      )}
      {(voiceFail || error) && (
        <div className="warning note">
          <TriangleAlert />
          {error || "Voice unavailable. Check installed speech languages."}
        </div>
      )}
      {registered && (
        <button
          className="primary lg"
          disabled={!pref.alerts || !online}
          onClick={() =>
            drive(mode === "off" ? (pref.location ? "gps" : "virtual") : "off")
          }
        >
          {mode === "off" ? "Enable Drive Mode" : "Pause Drive Mode"}
        </button>
      )}
      <div className="glass sheet stack">
        <h3 className="icontext">
          <ShieldCheck />
          Privacy & voice
        </h3>
        <p>
          No account or phone number is required. Keep this page open for
          foreground voice alerts. Browser background location and speech are
          limited by your OS — interact only while stationary.
        </p>
        {(["alerts", "voice", "location"] as const).map((k, i) => (
          <label className="check" key={k}>
            <input
              type="checkbox"
              checked={data[k]}
              disabled={k === "location" && !allowSimulation}
              onChange={(e) => set({ ...data, [k]: e.target.checked })}
            />
            {
              [
                "Receive cryptographically signed alerts",
                "Speak alerts in foreground",
                allowSimulation
                  ? "Use device GPS (uncheck for simulation feed)"
                  : "Share location inside active corridor cells",
              ][i]
            }
          </label>
        ))}
        <small>
          GPS mode subscribes only to a coarse ~5 km geohash cell. Precise fixes
          are sent only inside an active corridor, expire from memory within 20
          seconds, and are never stored permanently or shown on staff maps.
        </small>
        <label>
          Voice language
          <select
            value={data.language}
            onChange={(e) =>
              set({ ...data, language: e.target.value as Language })
            }
          >
            {Object.entries(packs).map(([k, v]) => (
              <option key={v.lang} value={k}>
                {k === "en" ? "English · India" : "हिन्दी · भारत"}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => {
            fail(false);
            speak(packs[data.language].strings.A1, data.language, () =>
              fail(true),
            );
          }}
        >
          <Volume2 />
          Test voice
        </button>
        {registered && pref.alerts && permission === "default" && (
          <button onClick={() => act(enablePush)}>
            Enable driver notifications
          </button>
        )}
        {permission === "granted" && (
          <small>
            {canSubscribe && pushSaved
              ? "A1 Web Push subscription saved."
              : "Local notifications enabled while Drive Mode is active."}
          </small>
        )}
        {permission === "granted" && canSubscribe && !pushSaved && (
          <button onClick={() => act(enablePush)}>Enable or refresh A1 Web Push</button>
        )}
        <button
          className="primary"
          disabled={!registered && !data.alerts}
          onClick={() => save(data)}
        >
          {registered ? "Save preferences" : "Agree & enable Drive Mode"}
        </button>
        {registered && (
          <>
            <button
              onClick={() =>
                act(async () => inspect(await request("/civilians/me/data")))
              }
            >
              View stored data
            </button>
            {info && (
              <p>
                {info.platform} · {info.locale} · {info.scopes.join(", ")} ·
                Push {info.push_enabled ? "registered" : "off"} · Registered{" "}
                {new Date(info.created_at).toLocaleString()}
              </p>
            )}
            <button
              className="danger"
              onClick={() => {
                if (
                  confirm(
                    "Erase this registration, consent and temporary presence?",
                  )
                )
                  erase();
              }}
            >
              Erase my data
            </button>
          </>
        )}
      </div>
    </div>
  );
}
