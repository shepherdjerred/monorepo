import { describe, expect, test } from "vitest";

import type { TestManifest } from "./test-manifest-schema.ts";
import {
  isAccountedFor,
  unrunTestFiles,
  vitestSelection,
  workspaceTestFiles,
} from "./test-manifest-coverage.ts";

type Workspace = TestManifest["workspaces"][number];

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    package: "@example/pkg",
    directory: "packages/pkg",
    steps: [{ runner: "vitest", args: ["src"] }],
    ...overrides,
  };
}

function manifest(workspaces: Workspace[]): TestManifest {
  return {
    $schema: "./ci-test-manifest.schema.json",
    version: 2,
    workspaces,
    testlessWorkspaces: [],
    separateTests: [],
  };
}

describe("vitestSelection", () => {
  test("separates filters from option values", () => {
    expect(
      vitestSelection({
        runner: "vitest",
        args: [
          "src",
          "--testTimeout",
          "20000",
          "--exclude",
          "src/slow.test.ts",
        ],
      }),
    ).toEqual({
      filters: ["src"],
      excludes: ["src/slow.test.ts"],
      directories: [],
    });
  });

  test("ignores flags and inline option values", () => {
    expect(
      vitestSelection({
        runner: "vitest",
        args: ["--no-file-parallelism", "--testTimeout=5000"],
      }),
    ).toEqual({ filters: [], excludes: [], directories: [] });
  });

  test("retains a Vitest root directory in either CLI form", () => {
    expect(
      vitestSelection({
        runner: "vitest",
        args: [
          "--dir",
          "src",
          "--dir=test",
          "--exclude=src/slow.test.ts",
          "a.test.ts",
        ],
      }),
    ).toEqual({
      filters: ["a.test.ts"],
      excludes: ["src/slow.test.ts"],
      directories: ["src", "test"],
    });
  });
});

describe("isAccountedFor", () => {
  test("a step without filters runs every file", () => {
    const entry = workspace({ steps: [{ runner: "vitest" }] });
    expect(isAccountedFor(entry, "anything/x.test.ts")).toBe(true);
  });

  test("a --dir option restricts which files the step can account for", () => {
    const entry = workspace({
      steps: [{ runner: "vitest", args: ["--dir", "src"] }],
    });
    expect(isAccountedFor(entry, "src/a.test.ts")).toBe(true);
    expect(isAccountedFor(entry, "test/a.test.ts")).toBe(false);
  });

  test("a filter selects files whose path contains it", () => {
    expect(isAccountedFor(workspace(), "src/a.test.ts")).toBe(true);
    expect(isAccountedFor(workspace(), "scripts/a.test.ts")).toBe(false);
  });

  test("an explicit --exclude does not claim the file was run", () => {
    const entry = workspace({
      steps: [
        {
          runner: "vitest",
          args: ["src", "--exclude", "src/wasm.test.ts"],
        },
      ],
    });
    expect(isAccountedFor(entry, "src/wasm.test.ts")).toBe(false);
  });

  test("a later step can account for a file excluded by another step", () => {
    const entry = workspace({
      steps: [
        {
          runner: "vitest",
          args: ["src", "--exclude", "src/wasm.test.ts"],
        },
        { runner: "vitest", args: ["src/wasm.test.ts"] },
      ],
    });
    expect(isAccountedFor(entry, "src/wasm.test.ts")).toBe(true);
  });

  test("an extended step accounts for a file the ci step excludes", () => {
    const entry = workspace({
      steps: [
        {
          runner: "vitest",
          args: ["src", "--exclude", "**/*.integration.test.ts"],
        },
        {
          runner: "vitest",
          name: "integration",
          tier: "extended",
          args: ["--dir", "src", ".integration.test.ts"],
        },
      ],
    });
    expect(isAccountedFor(entry, "src/db.integration.test.ts")).toBe(true);
    expect(isAccountedFor(entry, "src/db.test.ts")).toBe(true);
    // Neither tier selects a file outside the extended step's root.
    expect(isAccountedFor(entry, "test/db.integration.test.ts")).toBe(false);
  });

  test("a glob exclusion does not claim workflow tests are run", () => {
    const entry = workspace({
      steps: [
        {
          runner: "vitest",
          args: ["src", "--exclude", "src/workflows/**/*.test.ts"],
        },
      ],
    });
    expect(isAccountedFor(entry, "src/workflows/agent.test.ts")).toBe(false);
  });

  test("a documented dedicated lane accounts for an excluded file", () => {
    const entry = workspace({
      steps: [
        {
          runner: "vitest",
          args: ["src", "--exclude", "src/wasm.test.ts"],
        },
      ],
      excludedSuites: [
        { path: "src/wasm.test.ts", reason: "Runs in the wasm image stage." },
      ],
    });
    expect(isAccountedFor(entry, "src/wasm.test.ts")).toBe(true);
  });

  test("an excluded suite covers a directory", () => {
    const entry = workspace({
      excludedSuites: [{ path: "e2e", reason: "Playwright lane" }],
    });
    expect(isAccountedFor(entry, "e2e/home.spec.ts")).toBe(true);
    expect(isAccountedFor(entry, "e2e-helpers/a.test.ts")).toBe(false);
  });

  test("command steps never count as running a Vitest file", () => {
    const entry = workspace({
      steps: [{ runner: "command", name: "x", command: ["bun", "run", "x"] }],
    });
    expect(isAccountedFor(entry, "src/a.test.ts")).toBe(false);
  });
});

describe("workspaceTestFiles", () => {
  test("leaves nested workspaces' files to them", () => {
    expect(
      workspaceTestFiles(
        workspace({ directory: "packages/app" }),
        [
          "packages/app/scripts/a.test.ts",
          "packages/app/packages/backend/b.test.ts",
          "packages/app/src/index.ts",
        ],
        ["packages/app", "packages/app/packages/backend"],
      ),
    ).toEqual(["scripts/a.test.ts"]);
  });

  test("gives the root scripts workspace only ci/scripts tests", () => {
    expect(
      workspaceTestFiles(
        workspace({ directory: "scripts" }),
        [
          "scripts/a.test.ts",
          "ci/scripts/b.test.ts",
          "ci/other.test.ts",
          "ci/scripts-retired/retired.test.ts",
        ],
        ["scripts"],
      ),
    ).toEqual(["a.test.ts", "../ci/scripts/b.test.ts"]);
  });
});

describe("unrunTestFiles", () => {
  test("rejects CI tests missing from the root scripts test selection", () => {
    expect(
      unrunTestFiles(
        manifest([
          workspace({
            package: "@shepherdjerred/root-scripts",
            directory: "scripts",
            steps: [{ runner: "vitest", args: ["a.test.ts"] }],
          }),
        ]),
        ["scripts/a.test.ts", "ci/scripts/b.test.ts"],
        ["scripts"],
      ),
    ).toEqual([
      "scripts/ci-tests.json (@shepherdjerred/root-scripts): no step in either tier runs ../ci/scripts/b.test.ts; add it to a ci or extended step, or to excludedSuites with the reason it runs elsewhere",
    ]);
  });

  test("names each test file no step runs", () => {
    expect(
      unrunTestFiles(
        manifest([workspace()]),
        ["packages/pkg/src/a.test.ts", "packages/pkg/test/b.test.ts"],
        ["packages/pkg"],
      ),
    ).toEqual([
      "packages/pkg/ci-tests.json (@example/pkg): no step in either tier runs test/b.test.ts; add it to a ci or extended step, or to excludedSuites with the reason it runs elsewhere",
    ]);
  });

  test("rejects property tests with no matching extended Vitest step", () => {
    expect(
      unrunTestFiles(
        manifest([
          workspace({
            steps: [
              { runner: "vitest", args: ["src"] },
              {
                runner: "vitest",
                name: "integration",
                tier: "extended",
                args: ["--dir", "src", ".integration.test.ts"],
              },
            ],
          }),
        ]),
        ["packages/pkg/src/parser.property.test.ts"],
        ["packages/pkg"],
      ),
    ).toEqual([
      'packages/pkg/ci-tests.json (@example/pkg): no extended Vitest step selects property test src/parser.property.test.ts; add a tier: "extended" step (e.g. name "property") so it runs 10,000 times',
    ]);
  });

  test("accepts property tests selected by an extended Vitest step", () => {
    const entry = workspace({
      steps: [
        { runner: "vitest", args: ["src"] },
        {
          runner: "vitest",
          name: "property",
          tier: "extended",
          args: ["--dir", "src", ".property.test.ts", "--testTimeout", "60000"],
        },
      ],
    });
    expect(
      unrunTestFiles(
        manifest([entry]),
        ["packages/pkg/src/parser.property.test.ts"],
        ["packages/pkg"],
      ),
    ).toEqual([]);
    // A property test outside the extended step's --dir root still fails.
    expect(
      unrunTestFiles(
        manifest([entry]),
        ["packages/pkg/test/parser.property.test.ts"],
        ["packages/pkg"],
      ),
    ).toEqual([
      expect.stringContaining("no step in either tier runs"),
      expect.stringContaining(
        "no extended Vitest step selects property test test/parser.property.test.ts",
      ),
    ]);
  });

  test("rejects test files in workspaces classified as testless", () => {
    const manifestWithTestlessWorkspace: TestManifest = {
      ...manifest([]),
      testlessWorkspaces: [
        {
          package: "@example/no-tests",
          directory: "packages/no-tests",
          reason: "No test files exist.",
        },
      ],
    };

    expect(
      unrunTestFiles(
        manifestWithTestlessWorkspace,
        ["packages/no-tests/src/new.test.ts"],
        ["packages/no-tests"],
      ),
    ).toEqual([
      "scripts/ci-test-manifest.json (@example/no-tests): testless workspace contains src/new.test.ts; reclassify it so CI can account for the suite",
    ]);
  });
});
