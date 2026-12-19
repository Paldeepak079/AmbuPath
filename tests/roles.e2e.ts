import { test, expect, type Page } from "@playwright/test";
const btn = (p: Page, n: string) =>
  p.getByRole("button", { name: n, exact: true });
async function hold(p: Page) {
  const a = btn(p, "Hold to request activation");
  await a.scrollIntoViewIfNeeded();
  await a.focus();
  await p.keyboard.down("Space");
  await p.waitForTimeout(900);
  await p.keyboard.up("Space");
  await expect(p.getByText(/Signed request sent/)).toBeVisible();
}
test("manual two-leg duty, dispatcher approval, diversion, hospital acceptance and closure", async ({
  browser,
  baseURL,
}) => {
  const c = await browser.newContext({
    baseURL,
    viewport: { width: 1100, height: 850 },
  });
  const [admin, disp, crew, hosp] = await Promise.all(
    Array.from({ length: 4 }, () => c.newPage()),
  );
  await Promise.all([
    admin.goto("/?view=admin"),
    disp.goto("/?view=dispatch"),
    crew.goto("/?view=crew"),
    hosp.goto("/?view=hospital1"),
  ]);
  await btn(disp, "+ New incident").click();
  await btn(disp, "Create & assign").click();
  await expect(disp.getByText("Assigned", { exact: true })).toBeVisible();
  await btn(crew, "Enrol or start duty").click();
  await expect(crew.getByText(/Pending approval/)).toBeVisible();
  await btn(admin, "Workspace settings").click();
  await admin
    .getByRole("button", { name: "Approve", exact: true })
    .first()
    .click();
  await expect(admin.getByText(/ACTIVE ·/).first()).toBeVisible();
  await btn(crew, "Check approval & start duty").click();
  await hold(crew);
  await btn(disp, "Approve activation").click();
  await btn(crew, "Confirm arrival").click();
  await btn(crew, "Find hospitals").click();
  await crew.screenshot({ path: "output/playwright/crew.png" });
  await btn(crew, "Confirm & pre-alert").first().click();
  await expect(btn(hosp, "Divert")).toBeVisible();
  await hosp.screenshot({ path: "output/playwright/hospital.png" });
  await btn(hosp, "Divert").click();
  await expect(crew.getByText(/Excluded · Declined/)).toBeVisible();
  const card = crew
    .locator(".card")
    .filter({ has: btn(crew, "Confirm & pre-alert") })
    .first();
  const name = await card.locator("b").first().innerText();
  await btn(crew, "Confirm & pre-alert").first().click();
  const preview = await (await hosp.request.get("/api/v1/preview")).json();
  const no = preview.hospitals.findIndex((h: any) => h.name === name) + 1;
  expect(no).toBeGreaterThan(0);
  await hosp.getByRole("combobox").selectOption(String(no));
  await btn(hosp, "Accept").click();
  await hold(crew);
  await btn(disp, "Approve activation").click();
  await btn(crew, "Confirm arrival").click();
  await btn(crew, "Complete handover").click();
  await expect(crew.getByText("Closed", { exact: true })).toBeVisible();
  await c.close();
});
test("guided demo delivers verified driver alerts, pauses, recovers, replays and resets", async ({
  browser,
  baseURL,
}) => {
  const c = await browser.newContext({ baseURL });
  const sim = await c.newPage(),
    driver = await c.newPage();
  await driver.setViewportSize({ width: 390, height: 844 });
  await driver.goto("/?view=driver");
  await btn(driver, "Agree & start demo driver").click();
  await expect(driver.getByText("Listening for signed alerts")).toBeVisible();
  await sim.goto("/");
  await btn(sim, "Start demo").click();
  await expect(sim.getByTitle("Pause")).toBeVisible();
  await expect(driver.locator(".driver-screen.A1")).toBeVisible({
    timeout: 25000,
  });
  await sim.getByTitle("Pause").click();
  await expect(sim.getByTitle("Resume")).toBeVisible();
  await sim.getByTitle("Resume").click();
  await sim.getByTitle("Inject faults").click();
  await sim.getByRole("button", { name: /GPS noise/ }).click();
  await expect(sim.getByText(/A2 & A3 suspended/)).toBeVisible();
  await sim.getByRole("button", { name: /GPS noise/ }).click();
  await sim.getByTitle("Inject faults").click();
  await expect(sim.getByText(/A2 & A3 suspended/)).toHaveCount(0);
  await sim.screenshot({ path: "output/playwright/control.png" });
  await expect(driver.locator(".driver-screen.A2")).toBeVisible({
    timeout: 38000,
  });
  await driver.screenshot({ path: "output/playwright/driver.png" });
  await expect(driver.locator(".driver-screen.A3")).toBeVisible({
    timeout: 6000,
  });
  await expect(driver.locator(".driver-screen.CLEAR")).toBeVisible();
  await sim.getByTitle("Replay", { exact: true }).click();
  await expect(sim.getByText("Assigned", { exact: true })).toBeVisible();
  await sim.getByTitle("Reset", { exact: true }).click();
  await expect(sim.getByTitle("Pause")).toHaveCount(0);
  driver.on("dialog", (d) => d.accept());
  await btn(driver, "Erase my data").click();
  await expect(btn(driver, "Start demo")).toBeVisible();
  await c.close();
});
