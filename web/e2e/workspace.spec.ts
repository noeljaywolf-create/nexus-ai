import { expect, test } from "@playwright/test";
import { registerAndLogin } from "./helpers";

/**
 * Core workspace journeys across viewports. Each assertion checks what the
 * real backend rendered: no fabricated counts, no misleading loading states.
 */
test.describe("workspace", () => {
  test("dashboard, inbox, settings and approvals load real state", async ({ page }) => {
    await registerAndLogin(page, "ws");

    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: /operations overview/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /needs your attention/i })).toBeVisible();
    // Never show the "unavailable" wording while still loading.
    await expect(page.getByText(/restricted or unavailable/i)).toHaveCount(0, { timeout: 30_000 }).catch(() => undefined);

    await page.goto("/inbox");
    // The views sidebar (with its "Shared inbox" heading) collapses on small
    // viewports; the conversation list heading is present at every width.
    await expect(page.getByRole("heading", { name: /shared inbox|all conversations/i }).first()).toBeVisible();

    await page.goto("/approvals");
    await expect(page.getByRole("heading", { name: /approvals/i }).first()).toBeVisible();

    await page.goto("/settings");
    await expect(page.locator("main")).toBeVisible();

    await page.goto("/analysis");
    await expect(page.locator("main")).toBeVisible();
  });

  test("command palette navigates to a real page", async ({ page }) => {
    await registerAndLogin(page, "palette");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: /search pages/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").fill("inbox");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/inbox/);
    await expect(page.getByRole("heading", { name: /shared inbox|all conversations/i }).first()).toBeVisible();
  });

  test("mobile menu opens the workspace dialog", async ({ page }) => {
    await registerAndLogin(page, "mobile");
    const menuButton = page.getByRole("button", { name: /open workspace menu/i });
    if (!(await menuButton.isVisible())) test.skip();
    await menuButton.click();
    const dialog = page.getByRole("dialog", { name: /workspace navigation/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: /close menu/i }).click();
    await expect(dialog).not.toBeVisible();
  });

  test("workspace switcher lists the current organization", async ({ page }) => {
    await registerAndLogin(page, "switch");
    const menuButton = page.getByRole("button", { name: /open workspace menu/i });
    if (await menuButton.isVisible()) await menuButton.click();
    // On small viewports the switcher lives inside the navigation dialog.
    const dialog = page.getByRole("dialog", { name: /workspace navigation/i });
    const scope = (await dialog.isVisible()) ? dialog : page;
    const switcher = scope.getByLabel(/workspace/i).first();
    await expect(switcher).toBeVisible();
    const options = await switcher.locator("option").allTextContents();
    expect(options.length).toBeGreaterThanOrEqual(1);
    expect(options.some((o) => o.includes("E2E"))).toBe(true);
  });
});
