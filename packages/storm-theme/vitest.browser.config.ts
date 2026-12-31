import path from "node:path";
import { env } from "node:process";
import { playwright } from "@vitest/browser-playwright";

const reportRoot = env["CI_BROWSER_TEST_JUNIT_DIR"];
const reportName = "shepherdjerred__storm-theme";

/**
 * Browser tests for the React parts. This does not use console-ui's shared
 * config: the forum, docs and Stats images install this package's workspace
 * dependencies, so every console-ui change would rebuild them.
 */
export default {
  root: import.meta.dirname,
  test: {
    api: { host: "127.0.0.1", port: 0 },
    include: ["test/**/*.browser.test.{ts,tsx}"],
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
                  reportName,
                  "vitest-browser.xml",
                ),
              },
            ],
          ],
    coverage: {
      enabled: env["CI_COLLECT_COVERAGE"] === "1",
      provider: "istanbul" as const,
      reporter: ["lcovonly" as const],
      reportsDirectory: path.resolve(
        import.meta.dirname,
        "../../.ci-reports/coverage/raw",
        reportName,
      ),
    },
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" as const }],
    },
  },
};
