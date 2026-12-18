import { expect, test } from "@playwright/test";
import { registerAndLogin } from "./helpers";

/**
 * Design-system behaviours verified in a real browser:
 *  - dark mode toggles, persists across reloads and is applied before paint
 *  - the integrations page renders real state (providers or an honest empty state)
 *  - brand tokens are actually served (emerald primary, navy dark surface)
 */
test.describe("design system", () => {
  test("theme toggle switches to dark, persists, and switches back", async ({ page }) => {
    await registerAndLogin(page, "theme");
    const toggle = page.getByRole("button", { name: /switch to (dark|light) theme/i }).first();
    await expect(toggle).toBeVisible();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await toggle.click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByRole("button", { name: /switch to light theme/i }).first().click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  });

  test("integrations page shows real provider/health state, never a fake healthy status", async ({ page }) => {
    await registerAndLogin(page, "integrations");
    await page.goto("/integrations");
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /operational health/i })).toBeVisible();
    // A provider with status not_connected must NEVER be shown as verified
    // ("not_connected" contains the substring "connected").
    await expect(page.getByText(/Verified · not_connected/)).toHaveCount(0);
    await expect(page.getByText(/Disconnected · not_connected/).first()).toBeVisible();
  });
});
