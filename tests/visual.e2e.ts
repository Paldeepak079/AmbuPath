import { test, expect } from "@playwright/test";

test("desktop, phone, map, app shell and themes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => {
    if (e.type() === "error")
      console.log("Browser error", e.text().slice(0, 140));
  });
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Staff sign in" }),
  ).toBeEnabled();
  await expect(page.locator(".van")).toBeVisible({ timeout: 25000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: "output/playwright/desktop.png" });
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByTitle("Toggle 3D").click();
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator(".van")).toBeVisible({ timeout: 25000 });
  await page.waitForTimeout(1000);
  await page.screenshot({
    path: "output/playwright/mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(() => document.body.scrollWidth),
  ).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
  expect(
    await page.evaluate(async () => !!(await navigator.serviceWorker.ready)),
  ).toBeTruthy();
});
