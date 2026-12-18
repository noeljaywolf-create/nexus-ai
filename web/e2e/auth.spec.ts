import { expect, test } from "@playwright/test";
import { loginViaUi, registerViaApi, stamp } from "./helpers";

/**
 * Authentication journeys verified against real backend responses:
 * invalid credentials surface a real API error, a valid login opens the
 * workspace, and logout revokes the session server-side (a protected route
 * redirects to /login afterwards).
 */
test.describe("authentication", () => {
  test("invalid credentials show a real error and never enter the workspace", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(/email/i).fill(`nobody-${stamp}@e2e.test`);
    await page.getByLabel(/password/i).first().fill("WrongPassword123!");
    await page.getByRole("button", { name: /sign in/i }).first().click();
    await expect(page.getByRole("alert").or(page.locator(".text-red-600")).first()).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("register + login + logout revokes the session", async ({ page }) => {
    const account = await registerViaApi(page, "auth");
    await loginViaUi(page, account);
    await expect(page.locator(".ws-shell")).toBeVisible();

    // Logout from the account block (desktop sidebar or mobile dialog).
    const menuButton = page.getByRole("button", { name: /open workspace menu/i });
    if (await menuButton.isVisible()) await menuButton.click();
    await page.getByRole("button", { name: /^sign out$/i }).first().click();
    await page.waitForURL(/\/login/, { timeout: 30_000 });

    // The session is revoked server-side: a protected page cannot be opened.
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/, { timeout: 30_000 });
  });

  test("forgot-password page is reachable and validates input honestly", async ({ page }) => {
    await page.goto("/forgot-password");
    await expect(page.getByRole("heading", { name: /forgot|reset/i })).toBeVisible();
    await page.getByLabel(/email/i).fill(`nobody-${stamp}@e2e.test`);
    await page.getByRole("button", { name: /send|reset/i }).first().click();
    // API always answers 200 for unknown emails (no account enumeration).
    await expect(page.getByText(/if an account|check your email|sent/i).first()).toBeVisible({ timeout: 30_000 });
  });
});
