import { describe, expect, test } from "vitest";
import { runDetailHelpers } from "./repro-command.ts";

const { buildReproCommand, nextStatusSearch, resolveStatusFilter } =
  runDetailHelpers;

describe("buildReproCommand", () => {
  const base = {
    workspace: "@shepherdjerred/tracker",
    suiteName: "src/server/issues.test.ts",
    filePath: "packages/tracker/src/server/issues.test.ts",
    caseName: "creates and transitions an issue",
  };

  test("escapes embedded single quotes in test names", () => {
    expect(
      buildReproCommand({ ...base, runner: "other", caseName: "it's flaky" }),
    ).toBe(
      String.raw`bun test 'packages/tracker/src/server/issues.test.ts' -t 'it'\''s flaky'`,
    );
  });

  test("builds vitest command", () => {
    expect(buildReproCommand({ ...base, runner: "vitest" })).toBe(
      "bun --no-install --bun vitest run 'packages/tracker/src/server/issues.test.ts' -t 'creates and transitions an issue'",
    );
  });

  test("builds vitest-browser command", () => {
    expect(buildReproCommand({ ...base, runner: "vitest-browser" })).toBe(
      "bun --no-install --bun vitest --config vitest.browser.config.ts run 'packages/tracker/src/server/issues.test.ts' -t 'creates and transitions an issue'",
    );
  });

  test("builds bun test fallback command for other runners", () => {
    expect(buildReproCommand({ ...base, runner: "other" })).toBe(
      "bun test 'packages/tracker/src/server/issues.test.ts' -t 'creates and transitions an issue'",
    );
  });

  test("omits file path when null", () => {
    expect(
      buildReproCommand({ ...base, filePath: null, runner: "vitest" }),
    ).toBe(
      "bun --no-install --bun vitest run -t 'creates and transitions an issue'",
    );
  });

  test("builds runner-specific commands for playwright, go, cargo, pytest, dotnet, swift", () => {
    expect(buildReproCommand({ ...base, runner: "playwright" })).toContain(
      "bunx playwright test",
    );
    expect(buildReproCommand({ ...base, runner: "go" })).toBe(
      "go test ./... -run 'creates and transitions an issue'",
    );
    expect(buildReproCommand({ ...base, runner: "cargo" })).toBe(
      "cargo test 'creates and transitions an issue'",
    );
    expect(buildReproCommand({ ...base, runner: "pytest" })).toContain(
      "pytest",
    );
    expect(buildReproCommand({ ...base, runner: "dotnet" })).toBe(
      "dotnet test --filter 'creates and transitions an issue'",
    );
    expect(buildReproCommand({ ...base, runner: "swift" })).toBe(
      "swift test --filter 'creates and transitions an issue'",
    );
  });
});

describe("RunDetail status filter URL sync", () => {
  test("defaults to failed when failures exist and no URL status is set", () => {
    expect(resolveStatusFilter(undefined, 3)).toBe("failed");
    expect(resolveStatusFilter(undefined, 0)).toBe("");
  });

  test("respects explicit URL status including all", () => {
    expect(resolveStatusFilter("all", 3)).toBe("");
    expect(resolveStatusFilter("flaky", 3)).toBe("flaky");
    expect(resolveStatusFilter("passed", 0)).toBe("passed");
  });

  test("persists all in URL only when failures exist", () => {
    expect(nextStatusSearch("", 2)).toBe("all");
    expect(nextStatusSearch("", 0)).toBeUndefined();
    expect(nextStatusSearch("failed", 2)).toBe("failed");
    expect(nextStatusSearch("flaky", 0)).toBe("flaky");
  });
});
