import { defineConfig } from "@playwright/test";

const baseURL = process.env.ASSISTANT_TEST_URL || "http://127.0.0.1:3111";
if (new URL(baseURL).hostname !== "127.0.0.1") throw new Error("Assistant tests require a local demo server.");

export default defineConfig({
  testDir: "./tests/browser",
  fullyParallel: true,
  workers: 2,
  retries: 0,
  timeout: 50_000,
  expect: { timeout: 10_000 },
  use: { baseURL, browserName: "chromium", timezoneId: "America/Louisville", trace: "retain-on-failure" },
  webServer: process.env.ASSISTANT_TEST_URL ? undefined : {
    command: `${process.env.CI ? "npm run start" : "npm run dev"} -- --hostname 127.0.0.1 --port 3111`,
    url: `${baseURL}/dashboard`,
    env: { NEXT_PUBLIC_DEMO_MODE: "true" },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
