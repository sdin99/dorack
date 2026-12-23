import { defineConfig, devices } from "@playwright/test";

// Point at a running Dorack. There is deliberately no `webServer` block: the
// app needs a Postgres and a migration pass, and hiding that behind a config
// key makes the first failure ("connection refused") say nothing about which
// of the two is missing. CI starts them explicitly and so does the README.
const baseURL = process.env.DORACK_E2E_URL ?? "http://localhost:3001";

export default defineConfig({
  testDir: "./tests",
  // Serial. These flows share one database and one admin account; the
  // empty-map test in particular asserts on a *global* empty state, so a
  // parallel worker creating a node would make it fail for the wrong reason.
  workers: 1,
  fullyParallel: false,
  // Fail the run if a test is left focused or skipped on CI.
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  timeout: 30_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },

  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    // The reason this file exists. Two of the three UI faults found by hand
    // in v0.1.4 were reachable only on a touch viewport: a context menu is
    // the only way to do something, and there is no right-click. A desktop
    // run cannot see that class of bug at all.
    //
    // 05-git-adopt is excluded rather than skipped. It never touches the UI,
    // and adopting permanently turns the runbook directory into a repository
    // — so a second project running it would meet an already-adopted
    // directory and test something else under the same name. Excluding it
    // here means mobile simply has no such test; a runtime skip would print
    // beside the passes and read like coverage.
    { name: "mobile", use: { ...devices["Pixel 7"] }, testIgnore: /05-git-adopt/ },
    // Optional touch checks for WebKit's nested history and dialog behavior.
    // The regular Chromium-only installation needs no extra browser download.
    ...(process.env.DORACK_E2E_WEBKIT === "1" ? [{
      name: "mobile-webkit",
      use: { ...devices["iPhone 13"] },
      testMatch: /(?:29-interaction-regressions|30-tag-storage|31-monitoring|32-workspace-recovery|33-narrow-and-return|34-search-selection-map|42-add-node|43-two-factor)\.spec\.ts$/,
    }] : []),
  ],
});
