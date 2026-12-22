import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  evaluateAxeThreshold,
  groupViolationsByImpact,
  runAxeAudit,
  type AxeViolationEntry,
} from "#lib/audit/axe.ts";

const SAMPLE_VIOLATIONS: AxeViolationEntry[] = [
  {
    id: "color-contrast",
    impact: "serious",
    description: "Elements must meet minimum color contrast ratio thresholds",
    help: "Ensure contrast",
    helpUrl: "https://dequeuniversity.com/rules/axe/4.10/color-contrast",
    url: "http://127.0.0.1:4321/",
    viewport: "desktop",
    colorScheme: "light",
    selectors: ["header a"],
    nodeCount: 2,
  },
  {
    id: "landmark-one-main",
    impact: "moderate",
    description: "Document should have one main landmark",
    help: "Ensure main landmark",
    helpUrl: "https://dequeuniversity.com/rules/axe/4.10/landmark-one-main",
    url: "http://127.0.0.1:4321/",
    viewport: "desktop",
    colorScheme: "light",
    selectors: ["html"],
    nodeCount: 1,
  },
  {
    id: "region",
    impact: "minor",
    description: "All page content should be contained by landmarks",
    help: "Ensure regions",
    helpUrl: "https://dequeuniversity.com/rules/axe/4.10/region",
    url: "http://127.0.0.1:4321/",
    viewport: "mobile",
    colorScheme: "dark",
    selectors: ["footer p"],
    nodeCount: 1,
  },
];

describe("axe-core violation grouping and thresholds", () => {
  test("groups violations by impact", () => {
    const grouped = groupViolationsByImpact(SAMPLE_VIOLATIONS);
    expect(grouped.critical).toHaveLength(0);
    expect(grouped.serious).toHaveLength(1);
    expect(grouped.moderate).toHaveLength(1);
    expect(grouped.minor).toHaveLength(1);
  });

  test("evaluates serious, moderate, and none thresholds accurately", () => {
    const seriousEval = evaluateAxeThreshold(
      { violations: SAMPLE_VIOLATIONS },
      "serious",
    );
    expect(seriousEval.passed).toBe(false);
    expect(seriousEval.failingCount).toBe(1);

    const moderateEval = evaluateAxeThreshold(
      { violations: SAMPLE_VIOLATIONS },
      "moderate",
    );
    expect(moderateEval.passed).toBe(false);
    expect(moderateEval.failingCount).toBe(2);

    const noneEval = evaluateAxeThreshold(
      { violations: SAMPLE_VIOLATIONS },
      "none",
    );
    expect(noneEval.passed).toBe(true);
    expect(noneEval.failingCount).toBe(0);

    const minorOnlyEval = evaluateAxeThreshold(
      { violations: SAMPLE_VIOLATIONS.slice(2) },
      "serious",
    );
    expect(minorOnlyEval.passed).toBe(true);
  });

  test("invokes axe-runner.ts with expected CLI arguments and parses JSON output", async () => {
    let capturedCommand: string[] = [];
    const result = await runAxeAudit({
      urls: ["http://127.0.0.1:4321/", "http://127.0.0.1:4321/about/"],
      viewport: "both",
      colorScheme: "dark",
      chromePath: "/usr/bin/chromium",
      repoRootDir: "/repo",
      existsSyncImpl: () => true,
      spawnImpl: async (command) => {
        capturedCommand = command;
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            urls: ["http://127.0.0.1:4321/", "http://127.0.0.1:4321/about/"],
            viewports: ["desktop", "mobile"],
            colorSchemes: ["dark"],
            checksRun: 4,
            countsByImpact: { critical: 0, serious: 0, moderate: 0, minor: 0 },
            violations: [],
          }),
        };
      },
    });

    expect(capturedCommand).toEqual([
      "bun",
      path.join("/repo", "packages", "toolkit", "scripts", "axe-runner.ts"),
      "--viewport",
      "both",
      "--color-scheme",
      "dark",
      "--chrome-path",
      "/usr/bin/chromium",
      "--url",
      "http://127.0.0.1:4321/",
      "--url",
      "http://127.0.0.1:4321/about/",
    ]);
    expect(result.checksRun).toBe(4);
    expect(result.chromePath).toBe("/usr/bin/chromium");
  });
});
