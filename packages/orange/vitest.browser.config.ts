import path from "node:path";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

const reportRoot =
  typeof Bun === "undefined" ? undefined : Bun.env["CI_BROWSER_TEST_JUNIT_DIR"];
const collectCoverage =
  typeof Bun === "undefined" ? false : Bun.env["CI_COLLECT_COVERAGE"] === "1";
const repositoryRoot = path.resolve(import.meta.dirname, "../..");

export default defineConfig({
  plugins: [react()],
  test: {
    api: { host: "127.0.0.1", port: 0 },
    include: ["src/**/*.browser.test.{ts,tsx}"],
    env: { TZ: "UTC" },
    reporters:
      reportRoot === undefined
        ? ["default"]
        : [
            "default",
            [
              "junit",
              {
                outputFile: path.join(
                  reportRoot,
                  "shepherdjerred__orange",
                  "vitest-browser.xml",
                ),
              },
            ],
          ],
    ...(collectCoverage
      ? {
          coverage: {
            enabled: true,
            provider: "istanbul",
            reporter: ["lcovonly"],
            reportsDirectory: path.join(
              repositoryRoot,
              ".ci-reports",
              "coverage",
              "raw",
              "shepherdjerred__orange",
            ),
          },
        }
      : {}),
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
