import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 90000,
  expect: { timeout: 15000 },
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:1420",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node scripts/serve-production.mjs",
      url: "http://127.0.0.1:1422",
      reuseExistingServer: !process.env.CI,
      timeout: 30000,
    },
    {
      command: "node scripts/start-bridge.mjs",
      url: "http://127.0.0.1:1431",
      reuseExistingServer: !process.env.CI,
      timeout: 180000,
    },
    {
      command: "node scripts/npm.mjs run dev",
      url: "http://127.0.0.1:1420",
      env: { VITE_DEV_BRIDGE: "http://127.0.0.1:1431" },
      reuseExistingServer: !process.env.CI,
      timeout: 60000,
    },
  ],
});
