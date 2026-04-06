const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  timeout: 90_000,
  expect: {
    timeout: 10_000
  },
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  outputDir: "artifacts/playwright-output",
  reporter: [
    ["list"],
    ["html", { outputFolder: "artifacts/report/html", open: "never" }],
    ["junit", { outputFile: "artifacts/report/junit.xml" }]
  ],
  use: {
    baseURL: process.env.BASE_URL || "https://example.com",
    headless: process.env.HEADLESS !== "false",
    screenshot: "only-on-failure",
    video: "on-first-retry",
    trace: "retain-on-failure"
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" }
    }
  ]
});
