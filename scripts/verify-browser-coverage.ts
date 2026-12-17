#!/usr/bin/env bun
/**
 * Runs every Vitest browser-mode package (`test:browser` in `PLAYWRIGHT_TARGETS`)
 * uncached with Istanbul coverage (`CI_COLLECT_COVERAGE=1`) and JUnit XML output
 * (`CI_BROWSER_TEST_JUNIT_DIR`), writing raw LCOV files under
 * `.ci-reports/coverage/raw/` and namespaced `vitest-browser.xml` reports under
 * `.ci-reports/junit/`.
 *
 * Runs only locally or in the 02:00 PT nightly `verify-browser-coverage-nightly`
 * workflow; never runs on pull requests or `main` pushes.
 */
import path from "node:path";
import { rm } from "node:fs/promises";
import {
  PLAYWRIGHT_TARGETS,
  playwrightTasks,
} from "../ci/scripts/selection/playwright-targets.ts";

export function browserCoveragePackages(): readonly string[] {
  return PLAYWRIGHT_TARGETS.filter((target) =>
    playwrightTasks(target).includes("test:browser"),
  ).map((target) => target.package);
}

export function browserCoverageTurboCommand(
  forwardedArgs: readonly string[],
): string[] {
  const hasFilter = forwardedArgs.some(
    (arg) => arg === "--filter" || arg.startsWith("--filter="),
  );
  const hasForce = forwardedArgs.some(
    (arg) => arg === "--force" || arg.startsWith("--force="),
  );
  const hasConcurrency = forwardedArgs.some(
    (arg) => arg === "--concurrency" || arg.startsWith("--concurrency="),
  );
  const defaultFilters = hasFilter
    ? []
    : browserCoveragePackages().map((pkg) => `--filter=${pkg}`);
  return [
    "bun",
    "x",
    "--no-install",
    "turbo",
    "run",
    "test:browser",
    "--continue",
    ...(hasForce ? [] : ["--force"]),
    ...(hasConcurrency ? [] : ["--concurrency=1"]),
    ...defaultFilters,
    ...forwardedArgs,
  ];
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<number> {
  const forwardedArgs = argv.filter((argument) => argument !== "--");
  await rm(".ci-reports", { recursive: true, force: true });
  const env: Record<string, string | undefined> = {
    ...environment,
    CI_COLLECT_COVERAGE: "1",
    CI_BROWSER_TEST_JUNIT_DIR: path.resolve(".ci-reports", "junit"),
  };

  const turbo = Bun.spawn(browserCoverageTurboCommand(forwardedArgs), {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env,
    windowsHide: true,
  });
  const forwardInterrupt = (): void => {
    turbo.kill("SIGINT");
  };
  const forwardTerminate = (): void => {
    turbo.kill("SIGTERM");
  };
  process.on("SIGINT", forwardInterrupt);
  process.on("SIGTERM", forwardTerminate);
  let exitCode: number;
  try {
    exitCode = await turbo.exited;
  } finally {
    process.off("SIGINT", forwardInterrupt);
    process.off("SIGTERM", forwardTerminate);
  }

  const ns = Bun.spawn(
    ["bun", "--no-install", "scripts/ci/namespace-playwright-reports.ts"],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env,
      windowsHide: true,
    },
  );
  const nsExit = await ns.exited;
  return exitCode === 0 ? nsExit : exitCode;
}

if (import.meta.main) process.exitCode = await main();
