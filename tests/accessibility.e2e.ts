import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test("accessible controls in high contrast and reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
  await page.goto("/");
  await expect(page.locator(".van")).toBeVisible({ timeout: 20000 });
  for (const view of ["desktop", "phone"]) {
    if (view === "phone") {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByLabel("Toggle theme").click();
    }
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    const issues = results.violations.map((v) => [
      v.id,
      v.impact,
      v.nodes.slice(0, 2).map((n) => n.target),
    ]);
    console.log(view, JSON.stringify(issues));
    expect.soft(issues).toEqual([]);
  }
});
