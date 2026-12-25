import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  BASELINE_FILE,
  type CoverageBaseline,
  readCoverageBaseline,
} from "../lib/lcov/baseline.ts";
import {
  addLcovReport,
  coveragePercent,
  type MergedCoverage,
  ownFiles,
  summarizeCoverage,
} from "../lib/lcov/merge.ts";
import {
  checkCoverageRatchet,
  floorToTenth,
  parseRatchetArguments,
  updateCoverageBaseline,
} from "./coverage-ratchet.ts";

/** One LCOV record: `lines` maps line number to hits, `functions` name to hits. */
function lcovRecord(
  file: string,
  lines: Record<number, number>,
  functions: Record<string, number> = {},
): string {
  return [
    `SF:${file}`,
    ...Object.keys(functions).map(
      (name, index) => `FN:${String(index + 1)},${name}`,
    ),
    ...Object.entries(functions).map(
      ([name, hits]) => `FNDA:${String(hits)},${name}`,
    ),
    ...Object.entries(lines).map(
      ([line, hits]) => `DA:${line},${String(hits)}`,
    ),
    "end_of_record",
  ].join("\n");
}

/** Ten lines and two functions; the first `covered` lines are hit. */
function shardReport(coveredLines: readonly number[], fn: string): string {
  const lines: Record<number, number> = {};
  for (let line = 1; line <= 10; line++) {
    lines[line] = coveredLines.includes(line) ? 1 : 0;
  }
  return [
    lcovRecord("src/app.ts", lines, { [fn]: 1, [`${fn}Unused`]: 0 }),
    lcovRecord("packages/lib/src/lib.ts", { 1: 1, 2: 1 }, { lib: 1 }),
    lcovRecord("../sibling/src/other.ts", { 1: 0 }),
  ].join("\n");
}

describe("merged LCOV", () => {
  test("sums hits across shards that each cover a different part", () => {
    const merged: MergedCoverage = new Map();
    addLcovReport(merged, shardReport([1, 2, 3], "first"), "/repo/app");
    addLcovReport(merged, shardReport([4, 5, 6, 7], "second"), "/repo/app");
    const own = summarizeCoverage(ownFiles(merged, ["packages/lib"]));
    expect(own.lines).toEqual({ covered: 7, total: 10 });
    expect(own.functions).toEqual({ covered: 2, total: 4 });
  });

  test("a workspace is measured over its own files only", () => {
    const merged: MergedCoverage = new Map();
    addLcovReport(merged, shardReport([1], "only"), "/repo/app");
    expect([...merged.keys()].sort()).toEqual([
      "../sibling/src/other.ts",
      "packages/lib/src/lib.ts",
      "src/app.ts",
    ]);
    expect([...ownFiles(merged, ["packages/lib"]).keys()]).toEqual([
      "src/app.ts",
    ]);
  });

  test("keeps same-named functions apart and resolves absolute paths", () => {
    const merged: MergedCoverage = new Map();
    addLcovReport(
      merged,
      [
        "SF:/repo/app/src/a.ts",
        "FN:1,get",
        "FN:9,get",
        "FNDA:3,get",
        "FNDA:0,get",
        "DA:1,1",
        "end_of_record",
      ].join("\n"),
      "/repo/app",
    );
    expect(summarizeCoverage(merged).functions).toEqual({
      covered: 1,
      total: 2,
    });
    expect([...merged.keys()]).toEqual(["src/a.ts"]);
  });

  test("rejects malformed counts and reports 100% for an empty metric", () => {
    expect(() => {
      addLcovReport(new Map(), "SF:a.ts\nDA:1,-1\nend_of_record", "/r");
    }).toThrow("Malformed coverage record: DA:1,-1");
    expect(coveragePercent({ covered: 0, total: 0 })).toBe(100);
  });
});

let root = "";

async function writeReport(step: string, report: string): Promise<void> {
  await Bun.write(
    path.join(root, ".ci-reports/coverage/raw/app", step, "lcov.info"),
    report,
  );
}

async function writeBaseline(
  baseline: Partial<CoverageBaseline>,
): Promise<void> {
  await Bun.write(
    path.join(root, BASELINE_FILE),
    `${JSON.stringify(baseline, null, 2)}\n`,
  );
}

/** Shards a + b cover 7 of 10 lines (70%) and 2 of 4 functions (50%). */
async function writeShards(): Promise<void> {
  await writeReport("a", shardReport([1, 2, 3], "first"));
  await writeReport("b", shardReport([4, 5, 6, 7], "second"));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "coverage-ratchet-"));
  await Bun.write(
    path.join(root, "package.json"),
    JSON.stringify({
      workspaces: ["packages/app", "packages/app/packages/lib"],
    }),
  );
  await Bun.write(
    path.join(root, "packages/app/package.json"),
    JSON.stringify({ name: "app" }),
  );
  await Bun.write(
    path.join(root, "packages/app/packages/lib/package.json"),
    JSON.stringify({ name: "lib" }),
  );
  await Bun.write(
    path.join(root, "packages/app/ci-tests.json"),
    JSON.stringify({
      $schema: "../../scripts/ci-tests.schema.json",
      package: "app",
      steps: [
        { runner: "vitest", group: "a", name: "a" },
        { runner: "vitest", group: "b", name: "b" },
        { runner: "vitest", group: "b", name: "slow", tier: "extended" },
      ],
    }),
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("coverage ratchet check", () => {
  test("passes when merged shards hold the baseline, though each shard is below it", async () => {
    await writeShards();
    await writeBaseline({ workspaces: { app: { lines: 70, functions: 50 } } });
    const result = await checkCoverageRatchet({
      repositoryRoot: root,
      sinceMs: 0,
      requireAll: true,
    });
    expect(result).toEqual({
      failed: [],
      ok: true,
      messages: [
        "app: lines 70.00% (baseline 70.0), functions 50.00% (baseline 50.0)",
      ],
    });
  });

  test("fails when coverage falls more than half a point below the baseline", async () => {
    await writeShards();
    await writeBaseline({
      workspaces: { app: { lines: 70.6, functions: 50 } },
    });
    const result = await checkCoverageRatchet({
      repositoryRoot: root,
      sinceMs: 0,
      requireAll: true,
    });
    expect(result.ok).toBe(false);
    expect(result.failed).toEqual(["app"]);
    expect(result.messages).toEqual([
      [
        "app: coverage fell more than 0.5 points below its baseline: lines 70.00% (baseline 70.6), functions 50.00% (baseline 50.0)",
        '  Add tests for what is uncovered, or accept the lower figure: set "reason" in the app entry of .coverage-baseline.json to why it fell, then run:',
        "    bun scripts/tools/coverage-ratchet.ts --update --filter=app --lines=70.00 --functions=50.00",
      ].join("\n"),
    ]);
  });

  test("tolerates a drop of up to half a point", async () => {
    await writeShards();
    await writeBaseline({
      workspaces: { app: { lines: 70.5, functions: 50.5 } },
    });
    const result = await checkCoverageRatchet({
      repositoryRoot: root,
      sinceMs: 0,
      requireAll: true,
    });
    expect(result.ok).toBe(true);
  });

  test("a missing shard report fails instead of measuring part of the suite", async () => {
    await writeReport("a", shardReport([1, 2, 3], "first"));
    await writeBaseline({ workspaces: { app: { lines: 10, functions: 10 } } });
    for (const requireAll of [true, false]) {
      const result = await checkCoverageRatchet({
        repositoryRoot: root,
        sinceMs: 0,
        requireAll,
      });
      expect(result.ok).toBe(false);
      expect(result.messages[0]).toBe(
        "app: merged coverage cannot be measured; missing .ci-reports/coverage/raw/app/b/lcov.info",
      );
    }
  });

  test("stale reports from an earlier run are not merged", async () => {
    await writeShards();
    const earlier = new Date(Date.now() - 60_000);
    for (const step of ["a", "b"]) {
      await utimes(
        path.join(root, ".ci-reports/coverage/raw/app", step, "lcov.info"),
        earlier,
        earlier,
      );
    }
    await writeBaseline({ workspaces: { app: { lines: 70, functions: 50 } } });
    const since = Date.now() - 1000;
    expect(
      await checkCoverageRatchet({
        repositoryRoot: root,
        sinceMs: since,
        requireAll: false,
      }),
    ).toEqual({
      ok: true,
      failed: [],
      messages: [
        "1 other workspaces were not part of this run and were not checked",
      ],
    });
    const required = await checkCoverageRatchet({
      repositoryRoot: root,
      sinceMs: since,
      requireAll: true,
    });
    expect(required.ok).toBe(false);
  });
});

const check = () =>
  checkCoverageRatchet({ repositoryRoot: root, sinceMs: 0, requireAll: true });

describe("coverage ratchet with nothing to measure", () => {
  test("a report that records no line fails instead of reading as 100%", async () => {
    await writeReport("a", shardReport([1, 2, 3], "first"));
    await writeReport("b", "TN:\n");
    await writeBaseline({ workspaces: { app: { lines: 10, functions: 10 } } });
    const result = await check();
    expect(result.failed).toEqual(["app"]);
    expect(result.messages).toEqual([
      "app: merged coverage cannot be measured; no line of the workspace's own files in .ci-reports/coverage/raw/app/b/lcov.info",
    ]);
  });

  test("an exemption holds only while the reports measure no own file", async () => {
    const nested = lcovRecord("packages/lib/src/lib.ts", { 1: 1 });
    await writeReport("a", nested);
    await writeReport("b", nested);
    await writeBaseline({ workspaces: {}, exemptions: { app: "nested only" } });
    expect(await check()).toEqual({ ok: true, messages: [], failed: [] });
    await writeShards();
    const measured = await check();
    expect(measured.failed).toEqual(["app"]);
    expect(measured.messages[0]).toContain("remove the exemption, then run:");
  });

  test("a figure whose workspace is gone fails", async () => {
    await writeShards();
    await writeBaseline({ workspaces: { ghost: { lines: 10 } } });
    await expect(check()).rejects.toThrow(
      "ghost is not a workspace of this repository",
    );
  });
});

describe("coverage ratchet --update", () => {
  test("--update adds a new workspace and keeps the exemptions", async () => {
    await writeShards();
    const rest = { exemptions: { rust: "cargo" }, unmeasured: { cargo: "x" } };
    await writeBaseline({ workspaces: {}, ...rest });
    await updateCoverageBaseline({ repositoryRoot: root, packages: ["app"] });
    expect(await readCoverageBaseline(root)).toEqual({
      workspaces: { app: { lines: 70, functions: 50 } },
      ...rest,
    });
  });

  test("--update raises one metric and keeps another that is within the tolerance", async () => {
    await writeShards();
    await writeBaseline({
      workspaces: { app: { lines: 60, functions: 50.4 } },
    });
    const result = await updateCoverageBaseline({
      repositoryRoot: root,
      packages: ["app"],
    });
    expect(result.messages).toEqual([
      "app: baseline lines 70.0, functions 50.4",
    ]);
  });

  test("--update raises the baseline to the measured figure, floored", async () => {
    await writeShards();
    await writeBaseline({ workspaces: { app: { lines: 60, functions: 40 } } });
    const result = await updateCoverageBaseline({
      repositoryRoot: root,
      packages: ["app"],
    });
    expect(result).toEqual({
      failed: [],
      ok: true,
      messages: ["app: baseline lines 70.0, functions 50.0"],
    });
    expect(await readCoverageBaseline(root)).toMatchObject({
      workspaces: { app: { lines: 70, functions: 50 } },
    });
  });

  test("--update refuses to lower a baseline without a reason and writes nothing", async () => {
    await writeShards();
    await writeBaseline({ workspaces: { app: { lines: 75, functions: 50 } } });
    const before = await Bun.file(path.join(root, BASELINE_FILE)).text();
    const result = await updateCoverageBaseline({
      repositoryRoot: root,
      packages: ["app"],
    });
    expect(result).toEqual({
      ok: false,
      failed: ["app"],
      messages: [
        `app: refusing to lower lines 75.0 -> 70.0; add a "reason" to its entry in ${BASELINE_FILE} to lower it`,
      ],
    });
    expect(await Bun.file(path.join(root, BASELINE_FILE)).text()).toBe(before);
  });

  test("--update lowers a baseline whose entry states a reason, and keeps the reason", async () => {
    await writeShards();
    const reason = "Removed the legacy exporter's tests with the exporter";
    await writeBaseline({
      workspaces: { app: { lines: 75, functions: 50, reason } },
    });
    const lowered = await updateCoverageBaseline({
      repositoryRoot: root,
      packages: ["app"],
    });
    expect(lowered.ok).toBe(true);
    expect(await readCoverageBaseline(root)).toMatchObject({
      workspaces: { app: { lines: 70, functions: 50, reason } },
    });
    // The next update that lowers nothing drops the spent reason.
    await updateCoverageBaseline({ repositoryRoot: root, packages: ["app"] });
    expect(await readCoverageBaseline(root)).toMatchObject({
      workspaces: { app: { lines: 70, functions: 50 } },
    });
  });

  test("the command a failed check prints accepts the drop once a reason is written", async () => {
    const accept = async (packages: string[]) => {
      const { ok, messages } = await updateCoverageBaseline({
        repositoryRoot: root,
        packages,
        figures: { lines: 70, functions: 50 },
      });
      return ok ? "accepted" : messages[0];
    };
    const reason = "Removed the legacy exporter and its tests";
    await writeBaseline({ workspaces: { app: { lines: 75, functions: 50 } } });
    expect(await accept(["app"])).toContain("app: refusing to lower");
    await writeBaseline({
      workspaces: { app: { lines: 75, functions: 50, reason } },
    });
    // No report exists: the figures alone are enough.
    expect(await accept(["app"])).toBe("accepted");
    expect(await readCoverageBaseline(root)).toMatchObject({
      workspaces: { app: { lines: 70, functions: 50, reason } },
    });
    expect(await accept(["app", "lib"])).toBe(
      "--update needs exactly one --filter=<package>",
    );
  });

  test("--update requires a filter and the baseline rejects more than one decimal", async () => {
    await writeBaseline({ workspaces: { app: { lines: 70, functions: 50 } } });
    expect(
      await updateCoverageBaseline({ repositoryRoot: root, packages: [] }),
    ).toEqual({
      ok: false,
      failed: [],
      messages: ["--update needs --filter=<package>"],
    });
    await writeBaseline({
      workspaces: { app: { lines: 70.25, functions: 50 } },
    });
    await expect(readCoverageBaseline(root)).rejects.toThrow(
      "at most one decimal",
    );
  });
});

describe("coverage ratchet values and arguments", () => {
  test("floors to one decimal and parses its arguments", () => {
    expect(floorToTenth(66.8939)).toBe(66.8);
    expect(floorToTenth(66.9025)).toBe(66.9);
    expect(floorToTenth(70)).toBe(70);
    expect(
      parseRatchetArguments(["--update", "--filter=app", "--filter", "lib"]),
    ).toEqual({
      update: true,
      packages: ["app", "lib"],
      figures: undefined,
    });
    expect(
      parseRatchetArguments(["--update", "--filter=app", "--lines=70.25"]),
    ).toMatchObject({ figures: { lines: 70.25, functions: undefined } });
    for (const refused of [
      ["--force"],
      ["--filter=app", "--lines=70"],
      ["--update", "--functions=70"],
      ["--update", "--lines=high"],
    ]) {
      expect(() => parseRatchetArguments(refused)).toThrow();
    }
  });
});
