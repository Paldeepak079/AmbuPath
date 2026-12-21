import Fastify from "fastify";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Journeys } from "../apps/server/src/journeys.ts";
import { realtime } from "../apps/server/src/realtime.ts";
import { encrypt } from "../apps/server/src/trust.ts";
import {
  defaults,
  type Alert,
  type Trip,
} from "../packages/protocol/src/index.ts";

const { query, push } = vi.hoisted(() => ({ query: vi.fn(), push: vi.fn() }));
vi.mock("../apps/server/src/storage.ts", () => ({ db: { query }, redis: {} }));
vi.mock("../apps/server/src/push.ts", () => ({ sendWebPush: push }));

const trip = { leg: "test-leg", provenance: "LIVE" } as Trip;
const alert: Alert = {
  stage: "A1",
  leg: trip.leg,
  dir: "SAME",
  gap: 350,
  ttr: 35,
  L: 256,
  encounter: 0,
  degraded: false,
  cfg: 1,
  provenance: "LIVE",
};
const subscription = {
  endpoint: "https://push.example.invalid/test",
  expirationTime: null,
  keys: { p256dh: "synthetic-public-key", auth: "synthetic-auth" },
};

function setup() {
  const app = Fastify();
  const journeys = new Journeys({
    config: defaults,
    trips: [],
    fleet: [],
    hospitals: [],
    halted: false,
  });
  const { peers } = realtime(app, journeys);
  return { app, journeys, peers };
}

let server: ReturnType<typeof setup>;
beforeEach(() => {
  vi.stubEnv("REDIS_PUBSUB", "false");
  vi.stubEnv("DRIVER_WEB_PUSH_ENABLED", "true");
  vi.stubEnv("VAPID_PUBLIC_KEY", "public-test-value");
  vi.stubEnv("VAPID_PRIVATE_KEY", "private-test-value");
  server = setup();
  query.mockResolvedValue({
    rows: [
      {
        push_endpoint_enc: encrypt(JSON.stringify(subscription)),
        locale: "en",
      },
    ],
  });
  push.mockResolvedValue({ sent: true });
});
afterEach(async () => {
  await server.app.close();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

test.each([undefined, "false", "1", "TRUE"])(
  "flag %s keeps push off",
  async (flag) => {
    vi.stubEnv("DRIVER_WEB_PUSH_ENABLED", flag);
    await server.journeys.emit(trip, alert, "driver");
    expect(query).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  },
);

test("no dispatch without both keys, an eligible subscription and an A1 recipient", async () => {
  const { journeys } = server;
  for (const stage of ["A2", "A3", "CLEAR"] as const)
    await journeys.emit(trip, { ...alert, stage }, "driver");
  await journeys.emit(trip, alert);
  vi.stubEnv("VAPID_PRIVATE_KEY", "");
  await journeys.emit(trip, alert, "driver");
  expect(query).not.toHaveBeenCalled();
  vi.stubEnv("VAPID_PRIVATE_KEY", "private-test-value");
  query.mockResolvedValueOnce({ rows: [] });
  await journeys.emit(trip, alert, "driver");
  expect(query).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
});

test("a writable socket wins, then backpressure falls back to the encrypted device subscription", async () => {
  const { journeys, peers } = server;
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
  };
  peers.add({
    ws,
    me: {
      id: "driver",
      role: "CIVILIAN_DEVICE",
      name: "Driver",
      session: "test",
    },
    keys: new Set([trip.leg]),
    states: new Map(),
    mode: "gps",
    last: 0,
    seen: Date.now(),
    seq: 0,
  });
  await journeys.emit(trip, alert, "driver");
  expect(ws.send).toHaveBeenCalledOnce();
  expect(query).not.toHaveBeenCalled();
  ws.bufferedAmount = 2_000_000;
  await journeys.emit(trip, alert, "driver");
  expect(query).toHaveBeenCalledWith(
    expect.stringMatching(
      /SELECT push_endpoint_enc, locale FROM civilian_devices/,
    ),
    ["driver"],
  );
  expect(push).toHaveBeenCalledExactlyOnceWith(
    subscription,
    expect.objectContaining({ stage: "A1", tag: trip.leg }),
  );
  expect(ws.send).toHaveBeenCalledOnce();
});
