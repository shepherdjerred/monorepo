import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const ci = Bun.env["CI"] === "true";

// Each spec resets the entire in-memory service. Parallelize projects only,
// with a private listener and content origin for every concurrent project.
function projectServer(variable: string, excluded: number[]) {
  const probe = Bun.spawnSync(
    [
      process.execPath,
      fileURLToPath(
        new URL("../../scripts/lib/e2e/e2e-port.ts", import.meta.url),
      ),
      fileURLToPath(new URL("../..", import.meta.url)),
      variable,
      ...excluded.map(String),
    ],
    { env: Bun.env, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (probe.exitCode !== 0) {
    throw new Error(probe.stderr.toString() || `${variable} probe failed`);
  }
  const [portText = "", reuse] = probe.stdout.toString().split(":");
  const port = Number(portText);
  if (excluded.includes(port))
    throw new Error(`${variable} collides with another project`);
  Bun.env[`_PLAYWRIGHT_RESOLVED_${variable}`] = portText;
  const baseURL = `http://127.0.0.1:${portText}`;
  return {
    port,
    baseURL,
    server: {
      command: `bun e2e/server.ts ${portText}`,
      url: `${baseURL}/readyz`,
      timeout: 60_000,
      reuseExistingServer: reuse === "1",
      gracefulShutdown: { signal: "SIGTERM" as const, timeout: 15_000 },
    },
  };
}

const desktop = projectServer("ARTIFACTS_E2E_PORT", []);
const mobile = ci
  ? projectServer("ARTIFACTS_MOBILE_E2E_PORT", [desktop.port])
  : desktop;
const webkit = ci
  ? projectServer("ARTIFACTS_WEBKIT_E2E_PORT", [desktop.port, mobile.port])
  : desktop;
const desktopViewport = { width: 1440, height: 900 };

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 2 : 1,
  reporter: ci
    ? [
        ["list"],
        [
          "junit",
          {
            outputFile:
              "../../.ci-reports/junit/shepherdjerred__artifacts/playwright.xml",
          },
        ],
      ]
    : "list",
  // CI only needs a trace for the retry of a failed test; passing runs write none.
  use: { trace: ci ? "on-first-retry" : "retain-on-failure" },
  projects: [
    {
      name: "desktop",
      workers: 1,
      use: {
        baseURL: desktop.baseURL,
        ...devices["Desktop Chrome"],
        viewport: desktopViewport,
      },
      grepInvert: /@phone/u,
    },
    {
      name: "mobile",
      workers: 1,
      use: {
        baseURL: mobile.baseURL,
        ...devices["iPhone 13"],
        defaultBrowserType: "chromium",
      },
      testIgnore: /(?:\.desktop|server)\.spec\.ts$/u,
      // Tests tagged @desktop assert the wide layout.
      grepInvert: /@desktop/u,
    },
    // Playwright's bundled Firefox does not launch on this macOS, so WebKit is
    // the second desktop engine.
    {
      name: "webkit",
      workers: 1,
      use: {
        baseURL: webkit.baseURL,
        ...devices["Desktop Safari"],
        viewport: desktopViewport,
      },
      testIgnore: /server\.spec\.ts$/u,
      grepInvert: /@phone/u,
    },
  ],
  webServer: ci
    ? [desktop.server, mobile.server, webkit.server]
    : desktop.server,
});
