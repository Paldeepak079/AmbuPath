import { decodeJwt } from "jose";
import {
  aheadAlert,
  evaluateAhead,
  AheadEncounters,
  forwardMatch,
  freshAhead,
  type RouteMatch,
} from "../../../packages/core/src/ahead.ts";
import { hash } from "../../../packages/core/src/geo.ts";
import {
  running,
  type Fix,
  type Trip,
  type Viewer,
} from "../../../packages/protocol/src/index.ts";
import { sessionKey } from "./auth.ts";
import { check, type Journeys } from "./journeys.ts";
import { nearerStreet } from "./road-index.ts";
import type { Peer } from "./realtime.ts";
import { db, redis } from "./storage.ts";
import { broadcast, mac } from "./trust.ts";

type Origin = RouteMatch & {
  peer: Peer;
  leg: string;
  route: Trip["route"];
  received?: number;
};
type Pending = { peer: Peer; leg: string; finish: (shown: boolean) => void };
const connected = (p: Peer) =>
  p.ws.readyState === 1 &&
  p.ws.bufferedAmount < 2_000_000 &&
  Date.now() - p.seen < 11000;
const driving = (p: Peer) =>
  p.mode === "gps" &&
  p.me.role === "CIVILIAN_DEVICE" &&
  !!p.presence &&
  !!p.gh5 &&
  connected(p);

export class AheadChannel {
  private origins = new WeakMap<Trip, Origin>();
  private encounters = new WeakMap<
    Trip,
    { leg: string; entries: AheadEncounters }
  >();
  private pending = new Map<string, Pending>();

  constructor(
    private journeys: Journeys,
    private peers: Set<Peer>,
    private deliver: (peer: Peer, jws: string) => void,
  ) {}

  invalidate(t: Trip) {
    this.origins.delete(t);
  }

  private forLeg(t: Trip) {
    const previous = this.encounters.get(t);
    if (previous?.leg === t.leg) return previous.entries;
    const entries = new AheadEncounters();
    this.encounters.set(t, { leg: t.leg, entries });
    return entries;
  }

  track(t: Trip, peer: Peer, data: Fix) {
    this.invalidate(t);
    const q = forwardMatch(t.route, data, Date.now());
    if (q && q.at === t.s && !nearerStreet(data.point, q.lateral))
      this.origins.set(t, {
        ...q,
        peer,
        leg: t.leg,
        route: t.route,
        received: t.lastFixTs,
      });
  }

  private origin(t: Trip) {
    const o = this.origins.get(t);
    if (
      !o ||
      t.auto ||
      t.provenance !== "LIVE" ||
      !running(t.phase) ||
      !t.L ||
      t.degraded ||
      t.paused ||
      this.journeys.halted ||
      o.leg !== t.leg ||
      o.route !== t.route ||
      o.at !== t.s ||
      o.received !== t.lastFixTs ||
      o.peer.me.device !== t.activationDevice ||
      !connected(o.peer) ||
      !freshAhead(o.ts, Date.now())
    )
      return null;
    return o;
  }

  ready(t: Trip, peer: Peer) {
    return this.origin(t)?.peer === peer;
  }

  observe(t: Trip, peer: Peer, fix: Fix, q: { at: number; lateral: number }) {
    const encounters = this.encounters.get(t);
    if (
      encounters?.leg !== t.leg ||
      !this.origin(t) ||
      fix.accuracy > 10 ||
      !freshAhead(fix.ts, Date.now())
    )
      return;
    const gap = q.at - t.s;
    encounters.entries.observe(
      mac(t.leg + "|" + peer.me.id),
      fix.ts,
      gap < -50 || gap > 1.2 * t.L || q.lateral > 25,
    );
  }

  receipt(
    peer: Peer,
    r: {
      alert_jti: string;
      leg?: string;
      rejected: boolean;
      displayed_at?: string;
    },
  ) {
    const pending = this.pending.get(r.alert_jti);
    if (!pending) return true;
    if (pending.peer !== peer || r.leg !== pending.leg) return false;
    pending.finish(
      !r.rejected &&
        driving(peer) &&
        !!r.displayed_at &&
        Number.isFinite(Date.parse(r.displayed_at)),
    );
    return true;
  }

  private dispatch(p: Peer, leg: string, jws: string) {
    // This JWS was just signed locally. Bind its receipt to this exact socket.
    const id = decodeJwt(jws).jti!;
    return new Promise<boolean>((resolve) => {
      const finish = (shown: boolean) => {
        clearTimeout(timeout);
        this.pending.delete(id);
        resolve(shown);
      };
      const timeout = setTimeout(() => finish(false), 2000);
      this.pending.set(id, { peer: p, leg, finish });
      try {
        this.deliver(p, jws);
      } catch {
        finish(false);
      }
    });
  }

  async notify(t: Trip, leg: string, me: Viewer) {
    const origin = this.origin(t);
    check(
      origin && leg === t.leg && origin.peer.me.session === me.session,
      "An active leg and fresh GPS aligned with the route are required",
    );
    const candidates = [...this.peers].filter(
      (p) => driving(p) && p.keys.has(leg),
    );
    if (!candidates.length) return { notified: 0, unconfirmed: 0 };
    const snapshots = candidates.map((p) => ({ p, presence: p.presence! }));
    const [consents, records] = await Promise.all([
      db.query(
        "SELECT civilian_device_id FROM consents WHERE civilian_device_id = ANY($1::uuid[]) AND withdrawn_at IS NULL AND 'location' = ANY(scopes) AND 'alerts' = ANY(scopes)",
        [candidates.map((p) => p.me.id)],
      ),
      redis.mGet(
        snapshots.flatMap(({ p, presence }) => [
          "presence:" + presence.pid,
          sessionKey(p.me.session),
        ]),
      ),
    ]);
    const allowed = new Set(consents.rows.map((r) => r.civilian_device_id));
    const encounters = this.forLeg(t);
    const results = await Promise.all(
      snapshots.map(async ({ p, presence }, i) => {
        const raw = records[2 * i];
        if (!raw || !records[2 * i + 1] || !allowed.has(p.me.id)) return;
        const data: Fix & { source: string } = JSON.parse(raw);
        if (
          data.source !== presence.source ||
          !hash(data.point).startsWith(p.gh5!)
        )
          return;
        const { gap } = evaluateAhead(
          origin.route,
          origin,
          data,
          t.L,
          Date.now(),
          nearerStreet,
        );
        if (!gap) return;
        const alert = aheadAlert(gap, t.v, {
          leg,
          L: t.L,
          encounter: p.states.get(leg)?.entry ?? 0,
          cfg: this.journeys.config.version,
          provenance: t.provenance,
        });
        const jws = await broadcast(alert);
        // Never queue these in the simulation feed, push gateway or reconnect replay.
        if (
          this.origin(t) !== origin ||
          !driving(p) ||
          presence !== p.presence ||
          !freshAhead(data.ts, Date.now()) ||
          !encounters.claim(mac(leg + "|" + p.me.id))
        )
          return;
        return this.dispatch(p, leg, jws);
      }),
    );
    return {
      notified: results.filter((x) => x === true).length,
      unconfirmed: results.filter((x) => x === false).length,
    };
  }
}
