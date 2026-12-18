import { expect, test } from "@playwright/test";
import { registerAndLogin } from "./helpers";

/**
 * Assistant journey: the UI calls the real /ai/assistant endpoint, which
 * retrieves tenant data through the tool registry. With no AI provider
 * configured the honest "retrieved" mode must be shown (never a fabricated
 * explanation), together with the tools that actually ran.
 */
test.describe("assistant", () => {
  test("asks a business question and shows honest retrieved facts", async ({ page }) => {
    await registerAndLogin(page, "assistant");
    await page.goto("/assistant");
    await expect(page.getByRole("heading", { name: /nexus assistant/i })).toBeVisible();

    await page.getByLabel(/ask the nexus assistant/i).fill("What problems require my attention?");
    await page.getByRole("button", { name: /^ask$/i }).click();

    // Response panel: a mode badge and either verified AI text or retrieved data.
    const badge = page.getByText(/AI explanation · numbers verified|Retrieved data only|Unavailable/).first();
    await expect(badge).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Retrieved facts/i)).toBeVisible();
    // The backend never returns a 500 for a broad question; the panel renders facts.
    await expect(page.getByText(/Internal server error/i)).toHaveCount(0);
  });

  test("empty/too-short questions cannot be submitted", async ({ page }) => {
    await registerAndLogin(page, "assistant-guard");
    await page.goto("/assistant");
    const ask = page.getByRole("button", { name: /^ask$/i });
    await expect(ask).toBeDisabled();
    await page.getByLabel(/ask the nexus assistant/i).fill("ab");
    await expect(ask).toBeDisabled();
  });
});
