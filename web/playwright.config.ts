import { defineConfig, devices } from "@playwright/test";

/**
 * Browser E2E against the running NEXUS web app (default 127.0.0.1:3001).
 * Uses the locally installed browser channel (no download): set
 * PW_CHANNEL=chrome|msedge to override the default.
 *
 * Run: npm --prefix web run test:e2e
 * The web app must be running (npm run dev/start); it is reused if present.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  // The free ngrok tunnel occasionally drops connections under browser load;
  // PW_RETRIES=1 reruns a failed test once (app assertions still must pass).
  retries: Number(process.env.PW_RETRIES ?? 0),
  reporter: [["list"]],
  use: {
    baseURL: process.env.PW_BASE_URL ?? "http://127.0.0.1:3001",
    channel: process.env.PW_CHANNEL ?? "msedge",
    // Harmless locally; bypasses the ngrok free interstitial when PW_BASE_URL
    // is the public URL (needed because the API's Origin check accepts only
    // APP_PUBLIC_URL for cookie-authenticated mutations).
    extraHTTPHeaders: { "ngrok-skip-browser-warning": "true" },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  webServer: {
    command: "npm run dev",
    url: process.env.PW_BASE_URL ?? "http://127.0.0.1:3001",
    reuseExistingServer: true,
    timeout: 120_000,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "tablet", use: { ...devices["Desktop Chrome"], viewport: { width: 820, height: 1180 } } },
    { name: "mobile", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, isMobile: false } },
  ],
});
