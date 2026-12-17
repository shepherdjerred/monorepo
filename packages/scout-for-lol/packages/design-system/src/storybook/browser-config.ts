import path from "node:path";
import type { PluginOption } from "vite";

/**
 * Vitest browser-mode configuration for Scout Storybook suites.
 *
 * Uses headless Chromium via `@vitest/browser-playwright` (passed by each
 * consumer's `vitest.browser.config.ts` so this shared helper never imports a
 * dev-only package across workspace boundaries), picks up
 * `PLAYWRIGHT_BROWSERS_PATH` in CI so nothing downloads, writes JUnit XML when
 * `CI_BROWSER_TEST_JUNIT_DIR` is set, and collects Istanbul `lcovonly` coverage
 * when `CI_COLLECT_COVERAGE === "1"`.
 */
export function scoutBrowserTestConfig(options: {
  readonly packageName: string;
  readonly plugins: readonly PluginOption[];
  readonly provider: unknown;
  readonly workspaceRoot?: string;
}): Record<string, unknown> {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const reportDirectory = options.packageName
    .replaceAll("@", "")
    .replaceAll("/", "__");
  // Vitest runs under Bun; Knip may load this module under Node.
  const junitDir =
    typeof Bun === "undefined"
      ? undefined
      : Bun.env["CI_BROWSER_TEST_JUNIT_DIR"];
  const collectCoverage =
    typeof Bun === "undefined" ? false : Bun.env["CI_COLLECT_COVERAGE"] === "1";
  const isCi =
    typeof Bun === "undefined"
      ? false
      : Bun.env["CI"] !== undefined &&
        Bun.env["CI"] !== "" &&
        Bun.env["CI"] !== "false" &&
        Bun.env["CI"] !== "0";
  const repoRoot = path.resolve(import.meta.dirname, "../../../../../..");

  const reporters: unknown[] =
    junitDir === undefined
      ? ["default"]
      : [
          "default",
          [
            "junit",
            {
              outputFile: path.join(
                junitDir,
                reportDirectory,
                "vitest-browser.xml",
              ),
            },
          ],
        ];

  return {
    root: workspaceRoot,
    plugins: [...options.plugins],
    optimizeDeps: {
      include: ["react-dom/client"],
    },
    test: {
      include: ["src/**/*.browser.test.{ts,tsx}"],
      env: { TZ: "UTC" },
      ...(isCi ? { fileParallelism: false } : {}),
      reporters,
      ...(collectCoverage
        ? {
            coverage: {
              enabled: true,
              provider: "istanbul",
              reporter: ["lcovonly"],
              reportsDirectory: path.join(
                repoRoot,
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
        provider: options.provider,
        instances: [{ browser: "chromium" }],
        viewport: { width: 1280, height: 720 },
      },
    },
  };
}
