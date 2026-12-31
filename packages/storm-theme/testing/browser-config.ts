import path from "node:path";
import { env } from "node:process";
import { playwright } from "@vitest/browser-playwright";
import type { ViteUserConfig } from "vitest/config";

const reportRoot = env["CI_BROWSER_TEST_JUNIT_DIR"];

/**
 * Vitest's browser mode for the sites built on this package. They do not use
 * console-ui's shared config: their images install their workspace
 * dependencies, so every console-ui change would rebuild them.
 */
export function stormBrowserTestConfig(options: {
  /** The package's name without its scope. */
  readonly name: string;
  readonly root: string;
  readonly include: readonly string[];
}): ViteUserConfig {
  const reportName = `shepherdjerred__${options.name}`;
  return {
    root: options.root,
    test: {
      api: { host: "127.0.0.1", port: 0 },
      include: [...options.include],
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
          options.root,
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
}
