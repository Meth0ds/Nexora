import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/benchmarks",
  timeout: 90000,
  workers: 1,
  use: {
    launchOptions: { args: ["--enable-precise-memory-info"] },
    baseURL: "http://127.0.0.1:1420",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: {
    command: "node scripts/dev-server.mjs",
    url: "http://127.0.0.1:1420",
    reuseExistingServer: false,
    timeout: 60000,
  },
});
