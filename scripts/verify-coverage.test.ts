import { describe, expect, test } from "vitest";
import { shouldCollectCoverageForStep } from "./ci/ci-reporting.ts";
import {
  COVERAGE_CONCURRENCY,
  COVERAGE_TASK,
  COVERAGE_VITEST_MAX_WORKERS,
  coverageEnvironment,
  coverageTurboCommand,
} from "./verify-coverage.ts";

describe("verify:coverage", () => {
  test("runs test:ci uncached with bounded concurrency", () => {
    expect(coverageTurboCommand([])).toEqual([
      "bun",
      "x",
      "--no-install",
      "turbo",
      "run",
      "test:ci",
      "--continue",
      "--force",
      `--concurrency=${String(COVERAGE_CONCURRENCY)}`,
    ]);
    expect(COVERAGE_TASK).toBe("test:ci");
    expect(COVERAGE_CONCURRENCY).toBe(4);
    expect(COVERAGE_VITEST_MAX_WORKERS).toBe(2);
  });

  test("forwards --filter and respects caller concurrency/force overrides", () => {
    expect(
      coverageTurboCommand([
        "--filter=@shepherdjerred/test-engine",
        "--concurrency=2",
        "--force",
      ]),
    ).toEqual([
      "bun",
      "x",
      "--no-install",
      "turbo",
      "run",
      "test:ci",
      "--continue",
      "--filter=@shepherdjerred/test-engine",
      "--concurrency=2",
      "--force",
    ]);
  });

  test("sets CI_COLLECT_COVERAGE=1 and caps Vitest workers unless overridden", () => {
    expect(coverageEnvironment({ PATH: "/bin" })).toEqual({
      PATH: "/bin",
      CI_COLLECT_COVERAGE: "1",
      CI_VITEST_MAX_WORKERS: String(COVERAGE_VITEST_MAX_WORKERS),
    });
    expect(
      coverageEnvironment({
        CI_COLLECT_COVERAGE: "0",
        CI_VITEST_MAX_WORKERS: "6",
      }),
    ).toEqual({
      CI_COLLECT_COVERAGE: "1",
      CI_VITEST_MAX_WORKERS: "6",
    });
  });
});

describe("shouldCollectCoverageForStep", () => {
  test("enables coverage for supported runners when CI_COLLECT_COVERAGE=1 and skips unsupported ones", () => {
    const env = { CI_COLLECT_COVERAGE: "1" };
    expect(
      shouldCollectCoverageForStep(undefined, { runner: "vitest" }, env),
    ).toBe(true);
    expect(
      shouldCollectCoverageForStep(
        undefined,
        { runner: "go", args: ["./..."] },
        env,
      ),
    ).toBe(true);
    expect(
      shouldCollectCoverageForStep(
        undefined,
        {
          runner: "dotnet",
          args: ["App.Tests.csproj"],
          coverageConfig: "cover.xml",
        },
        env,
      ),
    ).toBe(true);
    expect(
      shouldCollectCoverageForStep(
        undefined,
        { runner: "dotnet", args: ["App.Tests.csproj"] },
        env,
      ),
    ).toBe(false);
    expect(
      shouldCollectCoverageForStep(
        undefined,
        { runner: "gradle", args: ["test"] },
        env,
      ),
    ).toBe(false);
    expect(
      shouldCollectCoverageForStep(
        undefined,
        { runner: "cargo", args: [] },
        env,
      ),
    ).toBe(false);
    expect(
      shouldCollectCoverageForStep(
        undefined,
        { runner: "command", name: "cmd", command: ["echo", "ok"] },
        env,
      ),
    ).toBe(false);
  });

  test("stays off by default unless coverageAlways is true", () => {
    expect(
      shouldCollectCoverageForStep(undefined, { runner: "vitest" }, {}),
    ).toBe(false);
    expect(shouldCollectCoverageForStep(true, { runner: "vitest" }, {})).toBe(
      true,
    );
    expect(
      shouldCollectCoverageForStep(
        true,
        { runner: "gradle", args: ["test"] },
        {},
      ),
    ).toBe(true);
  });
});
