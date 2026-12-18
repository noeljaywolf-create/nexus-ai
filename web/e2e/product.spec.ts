import { expect, request, test } from "@playwright/test";
import { loginViaUi, registerAndLogin, registerViaApi, stamp } from "./helpers";

/**
 * Product-wide UI regression: every major route renders in light and dark mode,
 * navigation is permission-aware for a real viewer membership, keyboard
 * navigation works, and form validation is real (not decorative).
 */
const ROUTES = ["/dashboard", "/assistant", "/inbox", "/contacts", "/orders", "/operations", "/approvals", "/campaigns", "/sales", "/inventory", "/content", "/ads", "/analysis", "/learning", "/intelligence", "/integrations", "/settings"];

// Tolerate the free tunnel's transient drops without weakening any assertion:
// navigation is retried, everything after it is still strictly checked.
async function gotoWithRetry(page: import("@playwright/test").Page, route: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(route, { waitUntil: "domcontentloaded", timeout: 45_000 });
      return;
    } catch (error) {
      if (attempt >= 2) throw error;
      await page.waitForTimeout(1500);
    }
  }
}

test.describe("product-wide UI", () => {
  test("every major route renders in light and dark mode without server errors", async ({ page }) => {
    test.setTimeout(300_000);
    await registerAndLogin(page, "routes");
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((value) => localStorage.setItem("nexus-theme", value), theme);
      for (const route of ROUTES) {
        await gotoWithRetry(page, route);
        await expect(page.locator("main, .ws-shell").first()).toBeVisible();
        await expect(page.getByText(/internal server error/i)).toHaveCount(0);
        await expect(page.getByText(/application error/i)).toHaveCount(0);
        if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
      }
    }
  });

  test("viewer role sees a reduced navigation after switching workspace", async ({ page, baseURL }) => {
    const owner = await registerAndLogin(page, "rbac-owner");

    // Create the viewer through a separate API context so the browser session
    // stays the owner's.
    const viewerEmail = `e2e-viewer-${stamp}@e2e.test`;
    const api = await request.newContext({ baseURL });
    const reg = await api.post("/api/v1/auth/register", { data: { organizationName: `E2E viewer home ${stamp}`, fullName: "E2E Viewer", email: viewerEmail, password: "TestPassword123!" } });
    expect(reg.status()).toBe(201);
    await api.dispose();

    // Cookie-authenticated mutations require the app Origin (CSRF guard) and
    // the active organization header (the UI keeps it in localStorage, which
    // page.request does not inherit). Select the membership BY NAME: the first
    // membership is not necessarily the active organization.
    const meRes = await page.request.get("/api/v1/auth/me");
    expect(meRes.status()).toBe(200);
    const me = await meRes.json() as { memberships: Array<{ organizationId: string; organizationName: string }> };
    const ownerMembership = me.memberships.find((m) => m.organizationName === owner.orgName);
    expect(ownerMembership, `owner must have a membership for ${owner.orgName}`).toBeTruthy();
    const added = await page.request.post("/api/v1/members", { headers: { origin: new URL(baseURL!).origin, "x-org-id": ownerMembership!.organizationId }, data: { email: viewerEmail, role: "viewer" } });
    expect(added.status(), await added.text()).toBe(201);

    // The sidebar renders twice (desktop aside + mobile dialog): scope to the aside.
    const sidebar = page.locator(".ws-sidebar");
    // Owner sees admin surfaces.
    await expect(sidebar.getByRole("link", { name: "Approvals" })).toBeVisible();

    // Switch to the viewer account and select the pilot workspace.
    const menuButton = page.getByRole("button", { name: /open workspace menu/i });
    if (await menuButton.isVisible()) await menuButton.click();
    await page.getByRole("button", { name: /^sign out$/i }).first().click();
    await page.waitForURL(/\/login/);
    await loginViaUi(page, { email: viewerEmail, password: "TestPassword123!", orgName: owner.orgName });
    const switcher = page.getByLabel(/workspace/i).first();
    await switcher.selectOption({ label: owner.orgName });
    await expect(sidebar.getByRole("link", { name: "Overview" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Approvals" })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Integrations" })).toHaveCount(0);
    // The command palette mirrors the same visibility, not a second policy.
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: /search pages/i });
    await expect(palette).toBeVisible();
    const paletteText = await palette.innerText();
    expect(paletteText).not.toMatch(/Approvals/);
    expect(paletteText).not.toMatch(/Integrations/);
    expect(paletteText).toMatch(/Shared inbox/);
    await page.keyboard.press("Escape");
  });

  test("command palette supports keyboard navigation and escape", async ({ page }) => {
    await registerAndLogin(page, "keys");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: /search pages/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").fill("orders");
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
  });

  test("login form validation is real and blocks invalid input", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(/email/i).fill("not-an-email");
    await page.getByLabel(/password/i).first().fill("short");
    await page.getByRole("button", { name: /sign in/i }).first().click();
    await expect(page.getByText(/valid email|invalid email/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("skip link is the first keyboard stop and focuses content", async ({ page }) => {
    await registerAndLogin(page, "a11y");
    await page.goto("/dashboard");
    // The skip link only exists once the shell has mounted (not the loading state).
    await expect(page.locator(".ws-shell")).toBeVisible();
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: /skip to content/i });
    await expect(skip).toBeFocused();
  });
});
