import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: [
    "appearance.spec.ts",
    "date-overwrite.spec.ts",
    "updates.spec.ts",
    "licensing.spec.ts",
    "production.spec.ts",
    "book-security.spec.ts",
    "daily-workflows.spec.ts",
    "deferred.spec.ts",
    "corrections.spec.ts",
    "setup.spec.ts",
  ],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  use: {
    browserName: "webkit",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node scripts/serve-production.mjs",
    url: "http://127.0.0.1:1422",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
