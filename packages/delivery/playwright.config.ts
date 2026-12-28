import { defineConfig, devices } from "@playwright/test";
import { deliveryServers, reportPath } from "./scripts/run-playwright.ts";

const ci = Bun.env["CI"] === "true";
const harness = Bun.env["_DELIVERY_PLAYWRIGHT_HARNESS"];
if (harness !== undefined && harness !== "release" && harness !== "model") {
  throw new Error(`Invalid Delivery browser harness: ${harness}`);
}

function selected<T>(release: T[], model: T[]) {
  if (harness === "release") return release;
  if (harness === "model") return model;
  return [...release, ...model];
}

const { mainServer, modelServer } = deliveryServers();
const baseURL = `http://127.0.0.1:${String(mainServer.port)}`;
const MODEL_SPECS = /model\.spec\.ts$/u;
const MODEL_ORIGIN = `http://127.0.0.1:${String(modelServer.port)}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: 1,
  ...(harness === undefined ? {} : { outputDir: `test-results/${harness}` }),
  reporter: ci
    ? [
        ["list"],
        [
          "junit",
          {
            outputFile: reportPath(harness),
          },
        ],
      ]
    : "list",
  // CI only needs a trace for the retry of a failed test; passing runs write none.
  use: { baseURL, trace: ci ? "on-first-retry" : "retain-on-failure" },
  projects: selected(
    [
      {
        name: "desktop",
        testIgnore: MODEL_SPECS,
        use: { ...devices["Desktop Chrome"] },
      },
      {
        name: "mobile",
        testIgnore: MODEL_SPECS,
        use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
      },
    ],
    [
      // The model specs read their own harness: a catalog-owned database seeded
      // through Delivery's own APIs by e2e/model-server.ts.
      {
        name: "model-desktop",
        testMatch: MODEL_SPECS,
        use: { ...devices["Desktop Chrome"], baseURL: MODEL_ORIGIN },
      },
      {
        name: "model-mobile",
        testMatch: MODEL_SPECS,
        use: {
          ...devices["iPhone 13"],
          defaultBrowserType: "chromium",
          baseURL: MODEL_ORIGIN,
        },
      },
    ],
  ),
  webServer: selected(
    [
      {
        command: `bun e2e/server.ts ${String(mainServer.port)}`,
        url: `${baseURL}/readyz`,
        timeout: 120_000,
        reuseExistingServer: mainServer.reuseExistingServer,
        gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
      },
    ],
    [
      {
        command: `bun e2e/model-server.ts ${String(modelServer.port)}`,
        url: `${MODEL_ORIGIN}/readyz`,
        timeout: 120_000,
        reuseExistingServer: modelServer.reuseExistingServer,
        gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
      },
    ],
  ),
});
