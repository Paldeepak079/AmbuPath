import { test, expect, type Page } from "@playwright/test";
import { TOTP } from "otpauth";

const btn = (p: Page, n: string) =>
  p.getByRole("button", { name: n, exact: true });

const emailDomain = process.env.TEST_EMAIL_DOMAIN || "ambupath.local";
const staffPassword = process.env.TEST_STAFF_PASSWORD;
const staffTotp = process.env.TEST_STAFF_TOTP_SECRET;

async function loginPage(p: Page, alias: string) {
  await p.goto("/");
  await btn(p, "Staff sign in").click();
  await p.getByLabel("Email").fill(`${alias}@${emailDomain}`);
  await p.getByLabel("Password").fill(staffPassword!);
  await p
    .getByLabel(/Authenticator code/)
    .fill(new TOTP({ secret: staffTotp! }).generate());
  await p.getByRole("dialog").getByRole("button", { name: "Sign in" }).click();
}

async function hold(p: Page) {
  const a = btn(p, "Hold to request activation");
  await a.scrollIntoViewIfNeeded();
  await a.focus();
  await p.keyboard.down("Space");
  await p.waitForTimeout(900);
  await p.keyboard.up("Space");
  await expect(p.getByText(/Signed request sent/)).toBeVisible();
}

test("data sources popover displays live provenance breakdown", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator(".sources-badge").click();
  await expect(page.getByText("Live components")).toBeVisible();
  await expect(page.getByText(/LIVE ·/)).toBeVisible();
});

test("manual two-leg duty, dispatcher approval, diversion, acceptance and closure", async ({
  browser,
  baseURL,
}) => {
  test.skip(
    !staffPassword || !staffTotp,
    "Set TEST_STAFF_PASSWORD and TEST_STAFF_TOTP_SECRET to run authenticated role E2E.",
  );
  const c = await browser.newContext({
    baseURL,
    viewport: { width: 1100, height: 850 },
  });
  const [admin, disp, crew, hosp] = await Promise.all(
    Array.from({ length: 4 }, () => c.newPage()),
  );
  await Promise.all([
    loginPage(admin, "admin"),
    loginPage(disp, "dispatch"),
    loginPage(crew, "crew"),
    loginPage(hosp, "hospital1"),
  ]);
  await btn(disp, "+ New incident").click();
  await btn(disp, "Create & assign").click();
  await expect(disp.getByText("Assigned", { exact: true })).toBeVisible();
  const unitCall = (
    await disp.locator(".card .icontext b").first().innerText()
  ).trim();
  await crew.getByRole("combobox", { name: /^Vehicle/ }).selectOption({ label: unitCall });
  await btn(crew, "Enrol or start duty").click();
  await expect(crew.getByText(/Pending approval/)).toBeVisible();
  await btn(admin, "Workspace settings").click();
  const devCard = admin
    .getByRole("dialog")
    .locator(".card")
    .filter({ hasText: unitCall })
    .filter({ hasText: "PENDING" })
    .first();
  await devCard.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    admin
      .getByRole("dialog")
      .locator(".card")
      .filter({ hasText: unitCall })
      .filter({ hasText: /ACTIVE ·/ })
      .first(),
  ).toBeVisible();
  await btn(crew, "Check approval & start duty").click();
  await hold(crew);
  await btn(disp, "Approve activation").click();
  await btn(crew, "Confirm arrival").click();
  // Real imported OSM hospitals start unverified; update live ED capacity in the Hospital Portal first.
  await btn(hosp, "Update capacity").click();
  await hosp.getByLabel("Total ED bays").fill("10");
  await hosp.getByLabel("Available ED bays").fill("5");
  await hosp.getByLabel("Available ICU beds").fill("3");
  await btn(hosp, "Save availability").click();
  await expect(hosp.getByText("5/10")).toBeVisible();
  await crew.getByLabel("Complaint").selectOption("GENERAL_MEDICAL");
  await btn(crew, "Find hospitals").click();
  // Routing and capacity can rank another hospital above the signed-in facility.
  const hospitalName = await hosp.locator(".wide-page h2").innerText();
  await crew
    .locator(".card.stack")
    .filter({ has: crew.getByText(hospitalName, { exact: true }) })
    .getByRole("button", { name: "Confirm & pre-alert" })
    .click();
  await expect(hosp.getByRole("button", { name: /Divert/ })).toBeVisible();
  await hosp.getByRole("button", { name: /Divert/ }).click();
  await expect(crew.getByText(/Excluded · Declined/)).toBeVisible();
  // Clean up test incident so repeated runs stay idempotent.
  disp.on("dialog", (d) => d.accept());
  await btn(disp, "Cancel incident").click();
  await expect(disp.getByText("Cancelled", { exact: true })).toBeVisible();
  await c.close();
});

test("anonymous driver registration, consent, erase flow", async ({
  browser,
  baseURL,
}) => {
  const c = await browser.newContext({ baseURL });
  const driver = await c.newPage();
  await driver.setViewportSize({ width: 390, height: 844 });
  await driver.goto("/?view=driver");
  await btn(driver, "Agree & enable Drive Mode").click();
  await expect(driver.getByText("Listening for signed alerts")).toBeVisible();
  driver.on("dialog", (d) => d.accept());
  await btn(driver, "Erase my data").click();
  await expect(btn(driver, "Staff sign in")).toBeVisible();
  await c.close();
});
