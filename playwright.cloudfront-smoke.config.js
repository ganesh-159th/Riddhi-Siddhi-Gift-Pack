import { defineConfig } from "@playwright/test";

const baseURL = process.env.SITE_URL || process.env.ADMIN_E2E_URL || "https://dd4hzdnwrj3px.cloudfront.net";

export default defineConfig({
  testDir: "./tests/cloudfront",
  testMatch: "public-smoke.spec.js",
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  use: {
    baseURL,
    colorScheme: "dark",
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  reporter: [["line"]],
});
