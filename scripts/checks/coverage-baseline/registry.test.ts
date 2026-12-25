import { describe, expect, test } from "vitest";
import type { TestStep } from "../../ci/test-manifest-schema.ts";
import type { CoverageBaseline } from "../../lib/lcov/baseline.ts";
import { registryViolations } from "./registry.ts";

type RegistryInput = Parameters<typeof registryViolations>[0];

const workspace = (name: string, ...steps: TestStep[]) => ({
  package: name,
  directory: `packages/${name}`,
  steps,
});

const BASELINE: CoverageBaseline = {
  workspaces: { app: { lines: 80, functions: 70 }, provider: { lines: 30 } },
  exemptions: { otel: "Rust only", native: "Swift lane" },
  unmeasured: { cargo: "no collector", swift: "macOS only" },
};

function violations(change: Partial<RegistryInput>): string[] {
  return registryViolations({
    manifest: {
      workspaces: [
        workspace("app", { runner: "vitest" }),
        workspace("provider", { runner: "go", args: ["./..."] }),
        workspace("otel", { runner: "cargo", args: [] }),
      ],
      separateTests: [
        {
          package: "native",
          directory: "packages/native",
          reason: "macOS lane",
        },
      ],
    },
    files: ["packages/native/Tests/AppTests.swift", "sandbox/test_old.py"],
    baseline: BASELINE,
    base: BASELINE,
    ...change,
  });
}

const withBaseline = (change: Partial<CoverageBaseline>) =>
  violations({ baseline: { ...BASELINE, ...change } });

describe("coverage baseline registry", () => {
  test("passes when every workspace is listed exactly once", () => {
    expect(violations({})).toEqual([]);
    expect(violations({ base: undefined })).toEqual([]);
  });

  test("a workspace in neither list fails and says how to record it", () => {
    expect(withBaseline({ workspaces: { provider: { lines: 30 } } })).toEqual([
      `.coverage-baseline.json: app has tests that measure coverage but no baseline. Record it with:
    bun run verify:coverage -- --filter=app && bun scripts/tools/coverage-ratchet.ts --update --filter=app`,
    ]);
    expect(withBaseline({ exemptions: { native: "Swift lane" } })).toEqual([
      '.coverage-baseline.json: otel has tests, and none of them measures coverage; add "otel": "<reason>" to "exemptions".',
    ]);
    // Tests outside ci-tests.json count too.
    expect(withBaseline({ exemptions: { otel: "Rust only" } })[0]).toContain(
      "native has tests",
    );
  });

  test("a workspace in both lists fails", () => {
    expect(
      withBaseline({ exemptions: { ...BASELINE.exemptions, app: "why" } }),
    ).toEqual([
      '.coverage-baseline.json: app is in both "workspaces" and "exemptions"; remove its exemption.',
    ]);
  });

  test("an entry whose workspace is gone fails in either list", () => {
    const gone =
      ".coverage-baseline.json: old is listed, but no workspace of that name has tests; remove its entry.";
    expect(
      withBaseline({
        workspaces: { ...BASELINE.workspaces, old: { lines: 1 } },
      }),
    ).toEqual([gone]);
    expect(
      withBaseline({ exemptions: { ...BASELINE.exemptions, old: "why" } }),
    ).toEqual([gone]);
  });

  test("figures must match what the workspace's steps measure", () => {
    expect(
      withBaseline({
        workspaces: { app: { lines: 80 }, provider: { lines: 30 } },
      })[0],
    ).toContain("app has no functions figure");
    expect(
      withBaseline({
        workspaces: {
          app: { lines: 80, functions: 70 },
          provider: { lines: 30, functions: 1 },
        },
      })[0],
    ).toContain("provider has a functions figure");
    expect(
      withBaseline({
        workspaces: { ...BASELINE.workspaces, otel: { lines: 1 } },
        exemptions: { native: "Swift lane" },
      })[0],
    ).toContain("otel has figures, but no ci tier step");
  });

  test("a kind of test without a collector needs a reason, and only then", () => {
    expect(withBaseline({ unmeasured: { cargo: "no collector" } })).toEqual([
      '.coverage-baseline.json: swift tests have no coverage collector and no reason; add "swift" to "unmeasured".',
    ]);
    expect(
      withBaseline({ unmeasured: { ...BASELINE.unmeasured, python: "why" } }),
    ).toEqual([
      '.coverage-baseline.json: "unmeasured" lists python, but no python tests are left; remove it.',
    ]);
  });
});

const lowered = (entry: { reason?: string }, before?: string) =>
  violations({
    baseline: {
      ...BASELINE,
      workspaces: {
        ...BASELINE.workspaces,
        app: { lines: 79.9, functions: 70, ...entry },
      },
    },
    base: {
      ...BASELINE,
      workspaces: {
        app: {
          lines: 80,
          functions: 70,
          ...(before === undefined ? {} : { reason: before }),
        },
      },
    },
  });

describe("lowering a figure", () => {
  test("needs a reason, and one written for this drop", () => {
    const refused = [
      '.coverage-baseline.json: app lowers lines 80 -> 79.9 without a new "reason" in its entry; say why coverage fell, or restore the figure.',
    ];
    expect(lowered({})).toEqual(refused);
    expect(lowered({ reason: "Removed the exporter" })).toEqual([]);
    expect(
      lowered({ reason: "Removed the exporter" }, "Removed the exporter"),
    ).toEqual(refused);
  });

  test("raising needs none", () => {
    expect(
      withBaseline({
        workspaces: {
          ...BASELINE.workspaces,
          app: { lines: 90, functions: 70 },
        },
      }),
    ).toEqual([]);
  });
});
