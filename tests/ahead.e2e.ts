import { test, expect, type Page } from "@playwright/test";
import { generateKeyPairSync, sign } from "node:crypto";
import { decodeJwt, exportJWK } from "jose";
import { call, signin } from "./journey.ts";
import { hash, position, project } from "../packages/core/src/geo.ts";
import {
  crewAheadKey,
  signText,
  type Fix,
  type Trip,
} from "../packages/protocol/src/index.ts";

// Synthetic telemetry only. Explicit opt-in on a disposable, loopback-only stack.
const host = process.env.BASE_URL || "";
const isolated =
  process.env.TEST_AHEAD_ISOLATED === "1" &&
  /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(host);

async function gps(page: Page, fix: Fix) {
  await page.addInitScript((sample) => {
    navigator.geolocation.watchPosition = (success) => {
      const tick = () =>
        success({
          timestamp: Date.now(),
          coords: {
            latitude: sample.point[1],
            longitude: sample.point[0],
            heading: sample.heading,
            speed: sample.speed,
            accuracy: sample.accuracy,
          },
        } as GeolocationPosition);
      tick(); // Also exercise fixes that arrive before socket authentication.
      return window.setInterval(tick, 1300);
    };
    navigator.geolocation.clearWatch = window.clearInterval.bind(window);
  }, fix);
}

test("crew targets only forward GPS drivers and counts display receipts", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.skip(
    !isolated,
    "Requires TEST_AHEAD_ISOLATED=1 and a disposable loopback BASE_URL",
  );
  expect(baseURL).toBe(host);
  const config = await call("/config/public");
  expect(config.allowSimulation).toBe(true);
  expect(config.vapidPublicKey).toBeFalsy();
  const admin = await signin("admin"),
    dispatcher = await signin("dispatch"),
    crew = await signin("crew");
  const vehicle = (await call("/ambulances", dispatcher)).find(
    (v: { status: string }) => v.status === "AVAILABLE",
  );
  const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const device = await call("/devices/enroll", crew, {
    ambulance: vehicle.id,
    key: await exportJWK(kp.publicKey),
  });
  await call("/devices/" + device.id + "/approve", admin, {});
  async function proof(token: string, id: string, leg: string) {
    const { nonce, ts } = await call("/auth/device/challenge", token, {
      device_id: device.id,
    });
    const signature = sign(
      "sha256",
      Buffer.from(signText(id, leg, nonce, ts, device.id)),
      {
        key: kp.privateKey,
        dsaEncoding: "ieee-p1363",
      },
    ).toString("base64url");
    return { device_id: device.id, nonce, ts, signature };
  }
  const duty = await call(
    "/auth/device/token",
    crew,
    await proof(crew, "duty", vehicle.id),
  );
  const incident = await call("/incidents", dispatcher, {
    ambulance: vehicle.id,
    location: [77.22772, 28.62937],
    address: "Isolated GPS fixture",
  });
  const path = "/incidents/" + incident.id;
  const endpoint = path + "/alert-ahead";
  const sockets: WebSocket[] = [];
  const pages: Page[] = [];
  const tokens: string[] = [];
  const ping = setInterval(() => {
    for (const s of sockets)
      if (s.readyState === 1) s.send(JSON.stringify({ type: "ping" }));
  }, 3000);
  try {
    await call(
      path + "/activate",
      duty.token,
      await proof(duty.token, incident.id, "TO_SCENE"),
    );
    await call(endpoint, duty.token, { leg: crypto.randomUUID() }, "POST", 409);
    await call(path + "/approve", dispatcher, {});
    const t: Trip = await call(path, dispatcher);
    const { leg, route } = t;
    const fix = (at: number, overrides: Partial<Fix> = {}): Fix => {
      const point = position(route, at);
      return {
        point,
        heading: project(route, point).heading,
        speed: 6,
        ts: Date.now(),
        accuracy: 3,
        ...overrides,
      };
    };
    await call(endpoint, dispatcher, { leg }, "POST", 403);
    await call(endpoint, duty.token, { leg }, "POST", 409);
    const terminal = await browser.newPage({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    pages.push(terminal);
    await terminal.addInitScript(
      (s) => sessionStorage.setItem("ap", JSON.stringify(s)),
      duty,
    );
    await gps(terminal, fix(100, { speed: 10 }));
    await terminal.goto("/");
    const button = terminal.getByRole("button", {
      name: "Alert Vehicles Ahead",
      exact: true,
    });
    await expect(button).toHaveCount(1);
    await expect(button).toBeDisabled();
    await terminal.getByRole("button", { name: "Stream device GPS" }).click();
    await expect(button).toBeEnabled();
    await call(endpoint, duty.token, { leg: crypto.randomUUID() }, "POST", 409);
    await call(
      endpoint,
      duty.token,
      { leg, recipients: ["arbitrary"] },
      "POST",
      400,
    );
    await button.click();
    await expect(terminal.getByText("0 vehicles notified ahead")).toBeVisible();
    await button.scrollIntoViewIfNeeded();
    await terminal.screenshot({ path: testInfo.outputPath("crew.png") });

    const mobile = async (language: "en" | "hi", at: number) => {
      const page = await browser.newPage({
        baseURL,
        viewport: { width: 390, height: 844 },
      });
      pages.push(page);
      await gps(page, fix(at));
      // Stub the OS notification surface so the test cannot notify a real phone.
      if (language === "hi")
        await page.addInitScript(() => {
          Object.defineProperty(Notification, "permission", {
            get: () => "granted",
          });
          ServiceWorkerRegistration.prototype.showNotification = async (
            _title,
            options,
          ) => {
            if (options?.requireInteraction)
              sessionStorage.setItem("urgent-notification", options.body ?? "");
          };
        });
      await page.goto("/?view=driver");
      await page.getByLabel("Speak alerts in foreground").uncheck();
      await page.getByLabel("Voice language").selectOption(language);
      await page
        .getByRole("button", { name: "Agree & enable Drive Mode" })
        .click();
      await expect(
        page.getByRole("button", { name: "Pause Drive Mode" }),
      ).toBeVisible();
      return page;
    };
    const [english, hindi] = await Promise.all([
      mobile("en", 245),
      mobile("hi", 260),
    ]);
    const received: string[] = [];
    async function socket(
      name: string,
      sample: Fix,
      mode = "gps",
    ): Promise<WebSocket> {
      const session = await call("/civilians/register", "", {
        alerts: true,
        voice: false,
        location: true,
        language: "en",
      });
      tokens.push(session.token);
      const ws = new WebSocket(host.replace(/^http/, "ws") + "/ws/v1");
      sockets.push(ws);
      const send = (obj: object) => ws.send(JSON.stringify(obj));
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => {
          send({ type: "auth", token: session.token });
          send({ type: "drive", mode });
          send({ type: "civ.subscribe", gh5: hash(sample.point, 5) });
          send({ type: "presence.update", payload: sample });
          if (name === "paused") send({ type: "drive", mode: "off" });
          send({ type: "ping" });
        };
        ws.onerror = reject;
        ws.onmessage = ({ data }) => {
          const packet = JSON.parse(data);
          if (packet.type === "pong") resolve();
          if (!packet.type.startsWith("alert.")) return;
          const a = decodeJwt(packet.payload.jws);
          if (a.msgKey !== crewAheadKey) return;
          received.push(name);
          if (name === "silent") {
            // A different socket cannot acknowledge this driver's message.
            impersonator.send(
              JSON.stringify({
                type: "civ.receipt",
                payload: {
                  leg,
                  alert_jti: a.jti,
                  displayed_at: new Date().toISOString(),
                },
              }),
            );
          }
        };
      });
      if (name === "withdrawn")
        await call(
          "/civilians/me/consent",
          session.token,
          {
            alerts: false,
            location: true,
            voice: false,
            language: "en",
          },
          "PUT",
        );
      return ws;
    }
    const impersonator = await socket("behind", fix(40));
    const ahead = fix(235);
    const [silent] = await Promise.all([
      socket("silent", fix(230)),
      socket("opposite", fix(235, { heading: (ahead.heading! + 180) % 360 })),
      socket("side street", fix(235, { heading: (ahead.heading! + 90) % 360 })),
      socket("far", fix(650)),
      socket("stale", fix(230, { ts: Date.now() - 10500 })),
      socket("paused", fix(230)),
      socket("virtual", fix(230), "virtual"),
      socket("withdrawn", fix(230)),
    ]);
    const sent = terminal.waitForResponse((r) =>
      r.url().endsWith("/alert-ahead"),
    );
    await button.click();
    const delivery = await sent;
    expect(await delivery.json()).toEqual({ notified: 2, unconfirmed: 1 });
    expect(received).toEqual(["silent"]);
    await expect(
      terminal.getByText("2 vehicles notified ahead · 1 unconfirmed"),
    ).toBeVisible();
    await expect(english.getByRole("alert")).toContainText(
      "Ambulance approaching behind you — please clear the lane",
    );
    await expect(hindi.getByRole("alert")).toContainText(
      "पीछे से एम्बुलेंस आ रही है — कृपया रास्ता खाली करें।",
    );
    await expect
      .poll(() =>
        hindi.evaluate(() => sessionStorage.getItem("urgent-notification")),
      )
      .toBe("पीछे से एम्बुलेंस आ रही है — कृपया रास्ता खाली करें।");
    await hindi.screenshot({ path: testInfo.outputPath("driver-hi.png") });
    await button.click();
    await expect(terminal.getByText("0 vehicles notified ahead")).toBeVisible();
    expect(received).toEqual(["silent"]);
    await english.getByRole("button", { name: "Pause Drive Mode" }).click();
    await expect(english.getByRole("alert")).toHaveCount(0);
    // An actual exit observed in two fresh samples allows a new alert on re-entry.
    const update = (at: number) => {
      const payload = fix(at);
      silent.send(
        JSON.stringify({ type: "civ.subscribe", gh5: hash(payload.point, 5) }),
      );
      silent.send(JSON.stringify({ type: "presence.update", payload }));
    };
    update(640);
    await terminal.waitForTimeout(3400);
    update(640);
    await terminal.waitForTimeout(1100);
    update(230);
    await terminal.waitForTimeout(300);
    await button.click();
    await expect(
      terminal.getByText("0 vehicles notified ahead · 1 unconfirmed"),
    ).toBeVisible();
    expect(received).toEqual(["silent", "silent"]);
    await call(path + "/arrive", duty.token, {});
    await expect(button).toHaveCount(0);
    await expect(hindi.getByRole("alert")).toHaveCount(0);
    await call(endpoint, duty.token, { leg }, "POST", 409);
  } finally {
    clearInterval(ping);
    for (const ws of sockets) ws.close();
    await Promise.all(pages.map((p) => p.close()));
    await call(path + "/cancel", dispatcher, {});
    for (const token of tokens)
      await call("/civilians/me", token, undefined, "DELETE", 204);
    await call("/devices/" + device.id + "/revoke", admin, {});
  }
});
