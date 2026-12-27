import { describe, expect, test } from "vitest";
import {
  manifestStepViolations,
  packageScriptViolations,
  sourceViolation,
  workspaceCoverageViolations,
} from "./check-test-standardization.ts";
import type { TestManifest, TestStep } from "../ci/test-manifest-schema.ts";

describe("CI workspace inventory", () => {
  const separate = {
    directory: "packages/native",
    package: "native",
    reason: "Runs in the native lane.",
  };
  const manifest: TestManifest = {
    $schema: "./ci-test-manifest.schema.json",
    version: 2,
    workspaces: [
      {
        directory: "packages/app",
        package: "app",
        steps: [{ runner: "vitest" }],
      },
    ],
    testlessWorkspaces: [
      {
        directory: "packages/data",
        package: "data",
        reason: "Only data.",
      },
    ],
    separateTests: [separate],
  };
  const directories = ["packages/app", "packages/data", "packages/native"];

  test("allows exactly one classification per workspace in any order", () => {
    expect(
      workspaceCoverageViolations(directories.toReversed(), manifest),
    ).toEqual([]);
  });

  test("names an unclassified workspace even if it has no Vitest files", () => {
    expect(
      workspaceCoverageViolations(
        [...directories, "packages/errors-rust"],
        manifest,
      ),
    ).toEqual([
      "packages/errors-rust: add ci-tests.json or document separate tests or no tests in scripts/ci-test-manifest.json",
    ]);
  });

  test("reports stale, repeated and overlapping classifications together", () => {
    expect(
      workspaceCoverageViolations(["packages/app", "packages/native"], {
        ...manifest,
        separateTests: [
          separate,
          separate,
          { ...separate, directory: "packages/app", package: "app" },
        ],
      }),
    ).toEqual([
      expect.stringContaining("packages/data is absent"),
      expect.stringContaining("packages/native: keep exactly one"),
      expect.stringContaining("packages/app: keep exactly one"),
    ]);
  });
});

describe("test standardization guard", () => {
  test("rejects Bun and Node test imports", () => {
    expect(
      sourceViolation("a.test.ts", 'import { test } from "bun:test";'),
    ).toContain("vitest");
    expect(
      sourceViolation("b.test.ts", 'import test from "node:test";'),
    ).toContain("vitest");
    expect(
      sourceViolation("c.test.ts", 'import { test } from "vitest";'),
    ).toBeUndefined();
    expect(
      sourceViolation("runner.ts", 'Bun.spawn(["bun", "test", "src"]);'),
    ).toContain("Vitest");
  });

  test("rejects native Bun test scripts", () => {
    expect(
      packageScriptViolations("package.json", {
        scripts: { test: "bun --env-file=.env test src" },
      }),
    ).toHaveLength(1);
    expect(
      packageScriptViolations("package.json", {
        scripts: {
          test: "bun --no-install --bun vitest run",
          nested: "bun run test",
        },
      }),
    ).toEqual([]);
  });

  test("requires Bun's Playwright runtime", () => {
    expect(
      packageScriptViolations("package.json", {
        scripts: { e2e: "playwright test" },
      }),
    ).toHaveLength(1);
    expect(
      packageScriptViolations("package.json", {
        scripts: { e2e: "bun --no-install --bun playwright test" },
      }),
    ).toEqual([]);
  });

  test("limits Node-hosted Vitest to the documented Temporal SDK suite", () => {
    const temporalStep: TestStep = {
      runner: "vitest",
      name: "workflows",
      runtime: "node",
      runtimeReason: "Temporal workers require Node runtime primitives.",
      args: ["src/workflows"],
    };
    const temporalSplitSteps: TestStep[] = [
      {
        runner: "vitest",
        name: "workflows",
        runtime: "node",
        runtimeReason: "Temporal workers require Node runtime primitives.",
        args: [
          "src/workflows",
          "--exclude",
          "src/workflows/media/retention.test.ts",
        ],
      },
      {
        runner: "vitest",
        name: "workflows-retention",
        tier: "extended",
        runtime: "node",
        runtimeReason: "Temporal workers require Node runtime primitives.",
        args: ["src/workflows/media/retention.test.ts"],
      },
    ];

    expect(
      manifestStepViolations("@shepherdjerred/temporal", [temporalStep]),
    ).toEqual([]);
    expect(
      manifestStepViolations("@shepherdjerred/temporal", temporalSplitSteps),
    ).toEqual([]);
    expect(
      manifestStepViolations("@scout-for-lol/temporal", [temporalStep]),
    ).toEqual([]);
    expect(
      manifestStepViolations("other-package", [temporalStep]),
    ).toHaveLength(1);
    expect(
      manifestStepViolations("@shepherdjerred/temporal", [
        {
          runner: "vitest",
          name: "workflows",
          runtime: "node",
          runtimeReason: "Temporal workers require Node runtime primitives.",
          args: ["src/activities"],
        },
      ]),
    ).toHaveLength(1);
    expect(
      manifestStepViolations("@shepherdjerred/temporal", [
        {
          runner: "vitest",
          name: "workflows",
          runtime: "node",
          runtimeReason: "Temporal workers require Node runtime primitives.",
          args: ["src/workflows", "--exclude"],
        },
      ]),
    ).toHaveLength(1);
    expect(
      manifestStepViolations("@shepherdjerred/temporal", [
        {
          runner: "vitest",
          name: "workflows",
          runtime: "node",
          args: ["src/workflows"],
        },
      ]),
    ).toHaveLength(1);
    expect(
      manifestStepViolations("other-package", [
        {
          runner: "command",
          name: "custom test suite",
          command: ["bun", "run", "custom-test-suite"],
        },
      ]),
    ).toEqual([]);
  });
});
