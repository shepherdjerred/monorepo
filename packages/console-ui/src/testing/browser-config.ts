import path from "node:path";

/** What a suite may add to the shared config. */
export type BrowserTestOptions = {
  readonly include?: readonly string[];
  /** Node-side setup files, e.g. one that starts servers and `provide`s URLs. */
  readonly globalSetup?: readonly string[];
  readonly testTimeout?: number;
};

/**
 * The Vitest config for browser-mode tests (`src/**\/*.browser.test.{ts,tsx}`),
 * run in headless Chromium through Playwright. A package opts in with a
 * `vitest.browser.config.ts` that default-exports
 * `browserTestConfig(packageJson.name, playwright())` and a `test:browser` script
 * (`vitest --config vitest.browser.config.ts run`); the root
 * `vitest.config.ts` excludes these files from `test`.
 *
 * Each consumer passes `playwright()` from its own `@vitest/browser-playwright`
 * devDependency so this shared helper never imports a dev-only package across
 * workspace boundaries.
 *
 * Playwright finds Chromium through PLAYWRIGHT_BROWSERS_PATH, which the
 * ci-playwright image sets, so CI downloads nothing. When
 * CI_BROWSER_TEST_JUNIT_DIR is set, the run also writes
 * `<dir>/<package>/vitest-browser.xml`, separate from Playwright's
 * `playwright.xml` so packages running both suites never overwrite each other.
 */
export function browserTestConfig(
  packageName: string,
  provider: unknown,
  workspaceRoot: string = process.cwd(),
  options: BrowserTestOptions = {},
): Record<string, unknown> {
  // Vitest runs under Bun; Knip only loads this file under Node to read it.
  const reportRoot =
    typeof Bun === "undefined"
      ? undefined
      : Bun.env["CI_BROWSER_TEST_JUNIT_DIR"];
  const collectCoverage =
    typeof Bun === "undefined" ? false : Bun.env["CI_COLLECT_COVERAGE"] === "1";
  const reportDirectory = packageName.replaceAll("@", "").replaceAll("/", "__");
  const repositoryRoot = path.resolve(import.meta.dirname, "../../../..");
  return {
    root: workspaceRoot,
    test: {
      // Parallel Vitest processes must not share a numeric port on IPv4 and
      // IPv6: Chromium can otherwise resolve localhost to the other server.
      // Let the OS allocate a distinct loopback port for each process.
      api: { host: "127.0.0.1", port: 0 },
      include: [...(options.include ?? ["src/**/*.browser.test.{ts,tsx}"])],
      env: { TZ: "UTC" },
      ...(options.globalSetup === undefined
        ? {}
        : { globalSetup: [...options.globalSetup] }),
      ...(options.testTimeout === undefined
        ? {}
        : { testTimeout: options.testTimeout }),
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
                    reportDirectory,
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
                reportDirectory,
              ),
            },
          }
        : {}),
      browser: {
        enabled: true,
        headless: true,
        provider,
        instances: [{ browser: "chromium" }],
      },
    },
  };
}
