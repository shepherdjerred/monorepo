import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildEffectiveStrykerConfig,
  parseMutationArgs,
  resolveMutationConcurrency,
  resolveStrykerPaths,
  runMutation,
} from "./index.ts";

describe("parseMutationArgs", () => {
  test("defaults to stryker.config.json", () => {
    expect(parseMutationArgs([])).toEqual({
      configFile: "stryker.config.json",
    });
  });

  test("accepts --config <path> and --config=<path>", () => {
    expect(parseMutationArgs(["--config", "custom.stryker.json"])).toEqual({
      configFile: "custom.stryker.json",
    });
    expect(parseMutationArgs(["--config=custom.stryker.json"])).toEqual({
      configFile: "custom.stryker.json",
    });
  });

  test("rejects unknown or duplicate flags", () => {
    expect(() => parseMutationArgs(["--unknown"])).toThrow(
      /Unknown arguments: --unknown/u,
    );
    expect(() => parseMutationArgs(["--config="])).toThrow(
      /Unknown arguments: --config=/u,
    );
    expect(() =>
      parseMutationArgs(["--config", "a.json", "--config", "b.json"]),
    ).toThrow(/Unknown arguments:/u);
  });
});

describe("resolveMutationConcurrency", () => {
  test("prefers explicit config value, then CI_VITEST_MAX_WORKERS, then default", () => {
    expect(resolveMutationConcurrency(6, { CI_VITEST_MAX_WORKERS: "2" })).toBe(
      6,
    );
    expect(
      resolveMutationConcurrency(undefined, { CI_VITEST_MAX_WORKERS: "2" }),
    ).toBe(2);
    expect(resolveMutationConcurrency(undefined, {})).toBe(4);
  });

  test("rejects non-positive CI_VITEST_MAX_WORKERS", () => {
    expect(() =>
      resolveMutationConcurrency(undefined, { CI_VITEST_MAX_WORKERS: "0" }),
    ).toThrow(/positive integer/u);
  });
});

describe("buildEffectiveStrykerConfig", () => {
  test("injects vitest plugin, absolute root vitest config, and JSON report path", () => {
    const { effectiveConfig, reportPath } = buildEffectiveStrykerConfig({
      workspaceConfig: {
        mutate: ["src/evaluate.ts"],
        thresholds: { break: 89, high: 94, low: 89 },
      },
      workspaceDirectory: "/repo/packages/feature-flags",
      repositoryRoot: "/repo",
      packageName: "@shepherdjerred/feature-flags",
      vitestRunnerPlugin: "/repo/scripts/node_modules/vitest-runner/index.js",
      environment: { CI_VITEST_MAX_WORKERS: "2" },
    });

    expect(reportPath).toBe(
      "/repo/.ci-reports/mutation/shepherdjerred__feature-flags.json",
    );
    expect(effectiveConfig).toMatchObject({
      testRunner: "vitest",
      coverageAnalysis: "perTest",
      concurrency: 2,
      reporters: ["clear-text", "json"],
      plugins: ["/repo/scripts/node_modules/vitest-runner/index.js"],
      vitest: {
        configFile: "/repo/vitest.config.ts",
        related: true,
      },
      jsonReporter: {
        fileName:
          "/repo/.ci-reports/mutation/shepherdjerred__feature-flags.json",
      },
    });
  });

  test("resolves custom workspace vitest configFile and preserves command runner configs", () => {
    const customVitest = buildEffectiveStrykerConfig({
      workspaceConfig: {
        mutate: ["src/a.ts"],
        thresholds: { break: 80 },
        plugins: ["/repo/plugin.js"],
        vitest: { configFile: "vitest.local.ts", related: false },
      },
      workspaceDirectory: "/repo/packages/demo",
      repositoryRoot: "/repo",
      packageName: "@shepherdjerred/demo",
      vitestRunnerPlugin: "/repo/plugin.js",
      environment: {},
    });
    expect(customVitest.effectiveConfig["plugins"]).toEqual([
      "/repo/plugin.js",
    ]);
    expect(customVitest.effectiveConfig["vitest"]).toEqual({
      configFile: "/repo/packages/demo/vitest.local.ts",
      related: false,
    });

    const commandRunner = buildEffectiveStrykerConfig({
      workspaceConfig: {
        testRunner: "command",
        mutate: ["src/a.ts"],
        thresholds: { break: 80 },
      },
      workspaceDirectory: "/repo/packages/demo",
      repositoryRoot: "/repo",
      packageName: "@shepherdjerred/demo",
      vitestRunnerPlugin: "/repo/plugin.js",
      environment: {},
    });
    expect(commandRunner.effectiveConfig["testRunner"]).toBe("command");
    expect(commandRunner.effectiveConfig["vitest"]).toBeUndefined();
    expect(commandRunner.effectiveConfig["plugins"]).toBeUndefined();
  });
});

describe("resolveStrykerPaths", () => {
  test("resolves installed Stryker core CLI and vitest-runner plugin", async () => {
    const paths = resolveStrykerPaths();
    expect(await Bun.file(paths.strykerBin).exists()).toBe(true);
    expect(await Bun.file(paths.vitestRunnerPlugin).exists()).toBe(true);
  });
});

describe("runMutation", () => {
  test("writes effective config, invokes Stryker under verified Node, and cleans up scratch dir", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mutation-test-"));
    const workspaceDir = path.join(tempRoot, "packages", "demo");
    await Bun.write(
      path.join(workspaceDir, "package.json"),
      JSON.stringify({ name: "@shepherdjerred/demo" }),
    );
    await Bun.write(
      path.join(workspaceDir, "stryker.config.json"),
      JSON.stringify({
        testRunner: "vitest",
        mutate: ["src/evaluate.ts"],
        thresholds: { break: 89 },
      }),
    );

    let capturedCommand: readonly string[] = [];
    let capturedConfigContent = "";

    try {
      const exitCode = await runMutation(["--config", "stryker.config.json"], {
        repositoryRoot: tempRoot,
        workspaceDirectory: workspaceDir,
        environment: { CI_VITEST_MAX_WORKERS: "2" },
        resolveNode: async () => "/usr/local/bin/node",
        resolvePaths: () => ({
          strykerBin: "/fake/stryker.js",
          vitestRunnerPlugin: "/fake/vitest-runner.js",
        }),
        spawnProcess: async (command) => {
          capturedCommand = command;
          const configArg = command[3];
          if (configArg !== undefined) {
            capturedConfigContent = await Bun.file(configArg).text();
          }
          return 0;
        },
      });

      expect(exitCode).toBe(0);
      expect(capturedCommand.slice(0, 3)).toEqual([
        "/usr/local/bin/node",
        "/fake/stryker.js",
        "run",
      ]);
      expect(JSON.parse(capturedConfigContent)).toMatchObject({
        thresholds: { break: 89 },
        concurrency: 2,
      });

      const tempConfigPath = capturedCommand[3];
      expect(tempConfigPath).toBeDefined();
      if (tempConfigPath !== undefined) {
        expect(await Bun.file(tempConfigPath).exists()).toBe(false);
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
