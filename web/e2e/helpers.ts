import { expect, test, type Page } from "@playwright/test";

/**
 * Shared helpers: a real account is created through the public API (the same
 * origin the app uses), then the UI is exercised against real backend state.
 */
export const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

export interface Account { email: string; password: string; orgName: string }

export async function registerViaApi(page: Page, label: string): Promise<Account> {
  const account: Account = { email: `e2e-${label}-${stamp}@e2e.test`, password: "TestPassword123!", orgName: `E2E ${label} ${stamp}` };
  const res = await page.request.post("/api/v1/auth/register", { data: { organizationName: account.orgName, fullName: `E2E ${label}`, email: account.email, password: account.password } });
  expect(res.status(), await res.text()).toBe(201);
  return account;
}

export async function loginViaUi(page: Page, account: Account): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(account.email);
  await page.getByLabel(/password/i).first().fill(account.password);
  await page.getByRole("button", { name: /sign in|log in|login/i }).first().click();
  await page.waitForURL(/\/(dashboard|inbox|onboarding)/, { timeout: 45_000 });
}

export async function registerAndLogin(page: Page, label: string): Promise<Account> {
  const account = await registerViaApi(page, label);
  await loginViaUi(page, account);
  return account;
}
