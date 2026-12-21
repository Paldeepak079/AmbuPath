import { test, expect, type Page } from "@playwright/test";
import { call, signin, signinFull } from "./journey.ts";
import type { TrialFrame } from "../apps/sim/src/alert-ahead.ts";

const configured =
  !!process.env.TEST_STAFF_PASSWORD && !!process.env.TEST_STAFF_TOTP_SECRET;
const path = "/sim/alert-ahead";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const target = (page: Page, id: string) =>
  page.locator(".trial-pin").filter({ hasText: new RegExp("^" + id) });

test.describe("simulated vehicle alerts", () => {
  test.skip(!configured, "Needs nonproduction simulation credentials");
  test("only operators can test synthetic targets, without creating incidents", async () => {
    const sim = await signin("sim");
    const admin = await signin("admin");
    const body = { action: "alert", position: "approach", inactive: [] };
    const before = await call("/incidents", sim);
    await call(path, "", body, "POST", 401);
    await call(path, await signin("crew"), body, "POST", 403);
    await call(path, await signin("dispatch"), body, "POST", 403);
    await call(path, sim, { ...body, recipient: "a phone" }, "POST", 400);
    await call(path, sim, { ...body, inactive: ["unknown"] }, "POST", 400);
    const start: TrialFrame = await call(path, admin, body);
    expect(start.provenance).toBe("SIMULATED");
    expect(start.drivers.filter((d) => d.alert).map((d) => d.id)).toEqual([
      "A",
      "B",
    ]);
    expect(start.drivers.map((d) => d.reason)).toEqual([
      null,
      null,
      "Behind ambulance",
      "Opposite direction",
      "Off route",
      "Off route",
      "Out of range",
    ]);
    expect(
      start.drivers.every(
        (d) =>
          !d.alert ||
          (d.alert.provenance === "SIMULATED" && d.alert.priority === "high"),
      ),
    ).toBeTruthy();
    expect(
      (await call(path, sim, { ...body, inactive: ["A", "B"] })).received,
    ).toBe(0);
    const past: TrialFrame = await call(path, sim, {
      ...body,
      position: "past",
    });
    expect(past.drivers.filter((d) => d.alert).map((d) => d.id)).toEqual(["G"]);
    const ids = (trips: { id: string }[]) => trips.map((t) => t.id);
    expect(ids(await call("/incidents", sim))).toEqual(ids(before));
  });

  test("map markers, reasons, Driver Mode, replay, moving the ambulance and reset", async ({
    page,
  }) => {
    // Keep the clock at the start until we explicitly replay or seek.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST") calls.push(new URL(r.url()).pathname);
    });
    const session = await signinFull("sim");
    await page.addInitScript(
      (s) => sessionStorage.setItem("ap", JSON.stringify(s)),
      session,
    );
    await page.goto("/");
    await button(page, "Test vehicle alerts").click();
    await expect(page.locator(".trial-pin")).toHaveCount(7, { timeout: 25000 });
    await expect(page.locator(".trial-pin[data-result=Ready]")).toHaveCount(7);
    await button(page, "Alert Vehicles Ahead").click();
    await expect(
      page.getByText("2 of 7 received", { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".trial-pin[data-result=Received]")).toHaveCount(
      2,
    );
    await expect(page.locator(".trial-pin[data-result=Excluded]")).toHaveCount(
      5,
    );
    await expect(target(page, "A")).toHaveAttribute("data-result", "Received");
    await expect(target(page, "B")).toHaveAttribute("data-result", "Received");
    await page.screenshot({ path: "output/playwright/alert-simulation.png" });
    await target(page, "B").click();
    await expect(page.locator(".trial-detail")).toContainText("पीछे से एम्बुलेंस");
    await page.getByRole("switch", { name: "Driver Mode" }).click();
    await expect(target(page, "B")).toHaveAttribute("data-result", "Off");
    await button(page, "Alert Vehicles Ahead").click();
    await expect(page.getByText("0 of 7 received", { exact: true })).toBeVisible();
    await expect(target(page, "A")).toHaveAttribute("data-result", "Prior");
    await expect(page.locator(".trial-list")).toContainText("Driver Mode off");
    await button(page, "Replay traffic").click();
    await button(page, "Pause traffic").click();
    await expect(page.locator(".trial-detail")).toHaveCount(0);
    await button(page, "Alert Vehicles Ahead").click();
    await expect(
      page.getByText("1 of 7 received", { exact: true }),
    ).toBeVisible();
    await expect(target(page, "A")).toHaveAttribute("data-result", "Received");
    await expect(page.locator(".trial-list")).toContainText("Driver Mode off");
    await target(page, "D").click();
    await expect(page.locator(".trial-detail")).toContainText(
      "Opposite direction",
    );
    const clock = page.getByRole("slider", { name: "Simulation time" });
    await clock.press("End");
    await expect(clock).toHaveValue("40000");
    await button(page, "Alert Vehicles Ahead").click();
    await expect(target(page, "G")).toHaveAttribute("data-result", "Received");
    await expect(target(page, "A")).toHaveAttribute("data-result", "Excluded");
    await button(page, "Reset").click();
    await expect(page.locator(".trial-pin[data-result=Ready]")).toHaveCount(7);
    await expect(clock).toHaveValue("0");
    await button(page, "Operations").click();
    await expect(page.locator(".alert-trial")).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(calls.every((p) => p === "/api/v1/sim/alert-ahead")).toBeTruthy();
  });

  for (const fallback of [false, true])
    test(
      "mobile map and direct link" + (fallback ? " without WebGL" : ""),
      async ({ page }) => {
        const session = await signinFull("admin");
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript(
          ({ s, fallback }) => {
            sessionStorage.setItem("ap", JSON.stringify(s));
            localStorage.setItem("theme", "light");
            if (fallback) {
              const old = HTMLCanvasElement.prototype.getContext;
              Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
                value: function (
                  this: HTMLCanvasElement,
                  kind: string,
                  ...args: unknown[]
                ) {
                  return kind.startsWith("webgl")
                    ? null
                    : Reflect.apply(old, this, [kind, ...args]);
                },
              });
            }
          },
          { s: session, fallback },
        );
        await page.goto("/?view=alert-simulation");
        await expect(page.locator(".trial-pin")).toHaveCount(7, {
          timeout: 25000,
        });
        await expect(page.locator("canvas.map-host")).toHaveCount(
          fallback ? 1 : 0,
        );
        await button(page, "Alert Vehicles Ahead").click();
        await expect(
          page.locator(".trial-pin[data-result=Received]"),
        ).toHaveCount(2);
        await expect
          .poll(() =>
            page.locator(".trial-pin").evaluateAll((pins) =>
              pins.every((pin) => {
                const box = pin.getBoundingClientRect();
                return pin.contains(
                  document.elementFromPoint(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                  ),
                );
              }),
            ),
          )
          .toBeTruthy();
        await target(page, "E").click();
        await expect(page.locator(".trial-detail")).toContainText("Off route");
        await button(page, "Close vehicle details").click();
        await expect(
          page.evaluate(() => document.documentElement.scrollWidth),
        ).resolves.toBeLessThanOrEqual(390);
        await page.screenshot({
          path:
            "output/playwright/alert-simulation-" +
            (fallback ? "flat" : "mobile") +
            ".png",
          fullPage: true,
        });
      },
    );
});
