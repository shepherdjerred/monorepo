import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  evaluate,
  headroomOf,
  judgesOneChange,
  writeRows,
  type BudgetComparison,
  type Measurements,
} from "./evaluate.ts";
import { measureWorkspace, transitivePairs } from "./measure.ts";
import { measureWorkspaces } from "./scan.ts";
import {
  BUDGET_NUMBERS,
  formatBudgets,
  parseBudgets,
  type BudgetNumbers,
  type BudgetRow,
  type BudgetRows,
} from "./schema.ts";

const BASELINE: BudgetNumbers = {
  sourceLines: 20_000,
  modules: 200,
  transitivePairs: 2000,
  edgesPerModule: 3,
  exports: 400,
  entryPoints: 2,
  versionedIds: 5,
  workspaceDeps: 4,
};
const REASON = "adds the invoice importer and its parser";
const WS = "packages/a";

const row = (change: Partial<BudgetRow> = {}): BudgetRow => ({
  mode: "growing",
  baseline: BASELINE,
  reason: null,
  ...change,
});

const measuring = (
  numbers: Readonly<Record<string, BudgetNumbers>>,
  unmeasured: Readonly<Record<string, string>> = {},
): Measurements => ({
  numbers: new Map(Object.entries(numbers)),
  unmeasured: new Map(Object.entries(unmeasured)),
});

/** Judge one workspace whose numbers moved from the baseline by `change`. */
function judge(
  current: BudgetRow,
  change: Partial<BudgetNumbers>,
  base?: BudgetComparison,
): string[] {
  return evaluate(
    { [WS]: current },
    measuring({ [WS]: { ...BASELINE, ...change } }),
    base,
  );
}

const against = (rows: BudgetRows, exact = true): BudgetComparison => ({
  rows,
  exact,
});

const headroomTable = (mode: BudgetRow["mode"], baseline: number): number[] =>
  BUDGET_NUMBERS.map((number) => headroomOf(mode, number, baseline));

const withoutRow = (sourceLines: number): string[] =>
  evaluate({}, measuring({ [WS]: { ...BASELINE, sourceLines } }), undefined);

const pipeline = (event: string, target: string) => ({
  CI_PIPELINE_EVENT: event,
  CI_COMMIT_TARGET_BRANCH: target,
  CI_REPO_DEFAULT_BRANCH: "main",
});

describe("headroom", () => {
  test("is the decided table", () => {
    expect(headroomTable("growing", 100_000)).toStrictEqual([
      10_000, 10_000, 10_000, 0.1, 5000, 1, 2, 1,
    ]);
    expect(headroomTable("growing", 50)).toStrictEqual([
      1000, 10, 100, 0.1, 10, 1, 2, 1,
    ]);
    expect(headroomTable("frozen", 1050)).toStrictEqual([
      10, 10, 10, 0.02, 10, 0, 0, 0,
    ]);
  });

  test("the limits themselves pass", () => {
    const edge = { sourceLines: 22_000, edgesPerModule: 3.1, entryPoints: 1 };
    expect(judge(row(), edge)).toStrictEqual([]);
    expect(
      judge(row({ mode: "frozen" }), { edgesPerModule: 3.02 }),
    ).toStrictEqual([]);
  });
});

describe("evaluate", () => {
  test("a number above its ceiling fails, sooner when frozen", () => {
    const [growing] = judge(row(), { sourceLines: 22_001 });
    expect(growing).toContain(
      "packages/a (growing): sourceLines is 22001, ceiling 22000 (baseline 20000 + 2000)",
    );
    const grown = { transitivePairs: 2021 };
    expect(judge(row(), grown)).toStrictEqual([]);
    expect(judge(row({ mode: "frozen" }), grown)[0]).toContain(
      "packages/a (frozen): transitivePairs is 2021, ceiling 2020",
    );
  });

  test("a number below its floor is a stale baseline", () => {
    expect(judge(row(), { sourceLines: 17_999 })[0]).toContain(
      "sourceLines is 17999, below the floor 18000 (baseline 20000 - 2000)",
    );
  });

  test("a workspace over 3,000 lines needs a row", () => {
    expect(withoutRow(3000)).toStrictEqual([]);
    expect(withoutRow(3001)[0]).toContain("3001 source lines and no row");
  });

  test("a row must name a workspace that can be measured", () => {
    expect(evaluate({ [WS]: row() }, measuring({}), undefined)[0]).toContain(
      "not a workspace in package.json",
    );
    expect(
      evaluate(
        { [WS]: row() },
        measuring({}, { [WS]: "no src/ directory" }),
        undefined,
      )[0],
    ).toContain("cannot be measured: no src/ directory");
  });
});

describe("evaluate against the merge base", () => {
  const raisedNumbers = { sourceLines: 23_000 };
  const raised = { ...BASELINE, ...raisedNumbers };

  test("a raise needs a reason that is new", () => {
    const base = against({ [WS]: row({ reason: REASON }) });
    for (const reason of [null, REASON])
      expect(
        judge(row({ baseline: raised, reason }), raisedNumbers, base)[0],
      ).toContain("baseline raised: sourceLines 20000 -> 23000");
    const fresh = row({ baseline: raised, reason: `${REASON}, second half` });
    expect(judge(fresh, raisedNumbers, base)).toStrictEqual([]);
  });

  test("a new row and a thawed row need a reason, a tightened one does not", () => {
    expect(judge(row(), {}, against({}))[0]).toContain("new row");
    expect(
      judge(row(), {}, against({ [WS]: row({ mode: "frozen" }) }))[0],
    ).toContain("mode frozen -> growing");
    const lower = { sourceLines: 15_000 };
    expect(
      judge(
        row({ baseline: { ...BASELINE, ...lower } }),
        lower,
        against({ [WS]: row() }),
      ),
    ).toStrictEqual([]);
  });

  test("a baseline this change wrote may not be padded", () => {
    const padded = row({
      baseline: { ...BASELINE, sourceLines: 24_000 },
      reason: REASON,
    });
    expect(
      judge(padded, raisedNumbers, against({ [WS]: row() })),
    ).toStrictEqual([
      expect.stringContaining("sourceLines: file 24000, measured 23000"),
    ]);
  });

  test("a row the change did not write may drift within headroom", () => {
    const drift = { sourceLines: 20_500, exports: 410 };
    expect(judge(row(), drift, against({ [WS]: row() }))).toStrictEqual([]);
    const reworded = row({ reason: REASON });
    expect(judge(reworded, drift, against({ [WS]: row() }))).toStrictEqual([]);
  });

  test("changes judged together share the headroom, not the exact rule", () => {
    // One change recorded 23,000 lines; another added 50 within headroom.
    const recorded = row({ baseline: raised, reason: REASON });
    const together = { sourceLines: 23_050 };
    const base = { [WS]: row() };
    expect(judge(recorded, together, against(base))).toHaveLength(1);
    expect(judge(recorded, together, against(base, false))).toStrictEqual([]);
    const over = { sourceLines: 25_301 };
    expect(judge(recorded, over, against(base, false))[0]).toContain(
      "ceiling 25300",
    );
  });
});

describe("judgesOneChange", () => {
  test("holds locally and for a pull request into main", () => {
    expect(judgesOneChange({})).toBe(true);
    expect(judgesOneChange(pipeline("pull_request", "main"))).toBe(true);
    expect(judgesOneChange(pipeline("pull_request_metadata", "main"))).toBe(
      true,
    );
  });

  test("does not hold for a train, a push to main or a stacked branch", () => {
    expect(judgesOneChange(pipeline("push", "main"))).toBe(false);
    expect(judgesOneChange(pipeline("push", "merge-train/MT-1-a1"))).toBe(
      false,
    );
    expect(judgesOneChange(pipeline("pull_request", "feature/parent"))).toBe(
      false,
    );
  });
});

describe("writeRows", () => {
  const grown = { ...BASELINE, sourceLines: 30_000 };

  test("writes only what fails when no workspace is named", () => {
    const rows = {
      "packages/drifted": row(),
      "packages/gone": row(),
      "packages/grown": row({ mode: "frozen", reason: REASON }),
    };
    const measured = measuring({
      "packages/drifted": { ...BASELINE, exports: 405 },
      "packages/grown": grown,
      "packages/new": BASELINE,
      "packages/small": { ...BASELINE, sourceLines: 10 },
    });
    const written = writeRows(rows, measured, []);
    expect(written).toStrictEqual({
      "packages/drifted": row(),
      "packages/grown": row({
        mode: "frozen",
        baseline: grown,
        reason: REASON,
      }),
      "packages/new": row(),
    });
    expect(writeRows(written, measured, [])).toStrictEqual(written);
  });

  test("a named workspace takes its measured numbers", () => {
    const measured = measuring(
      { [WS]: grown, "packages/small": { ...BASELINE, sourceLines: 10 } },
      { "packages/rust": "no src/ directory" },
    );
    expect(writeRows({ [WS]: row() }, measured, [WS])).toStrictEqual({
      [WS]: row({ baseline: grown }),
    });
    const naming = (workspace: string) => () =>
      writeRows({}, measured, [workspace]);
    expect(naming("packages/small")).toThrow("need no row");
    expect(naming("packages/rust")).toThrow("no src/ directory");
    expect(naming("packages/typo")).toThrow("not a workspace");
  });
});

test("the file is written in order and rejects unknown fields and short reasons", () => {
  const text = formatBudgets({ "packages/b": row(), "packages/a": row() });
  expect(Object.keys(parseBudgets(text))).toStrictEqual([
    "packages/a",
    "packages/b",
  ]);
  expect(() =>
    parseBudgets(text.replace('"version": 1', '"version": 1, "headroom": 9')),
  ).toThrow("headroom");
  expect(() =>
    parseBudgets(text.replace('"reason": null', '"reason": "because"')),
  ).toThrow("reason");
});

test("transitivePairs counts reachable modules, not the start", () => {
  const modules = ["a", "b", "c", "d"];
  expect(
    transitivePairs(modules, [
      ["a", "b"],
      ["a", "c"],
      ["b", "d"],
      ["c", "d"],
    ]),
  ).toBe(5);
});

describe("measureWorkspace", () => {
  let repoRoot = "";
  const files = new Map<string, string>();
  const nested = "packages/a/src/nested";
  const workspaces = [WS, nested];

  async function put(file: string, text: string): Promise<void> {
    await Bun.write(path.join(repoRoot, file), text);
    files.set(file, text);
  }
  const measure = async (workspace = WS) =>
    measureWorkspace({
      repoRoot,
      workspace,
      workspaces,
      tracked: new Set(files.keys()),
    });

  beforeEach(async () => {
    files.clear();
    // dependency-cruiser reports realpaths, and macOS's temp directory is a
    // symlink.
    repoRoot = await realpath(
      await mkdtemp(path.join(tmpdir(), "system-budgets-")),
    );
    await put(
      "packages/a/package.json",
      JSON.stringify({
        exports: { ".": "./src/a.ts", "./b": "./src/b.ts" },
        dependencies: { "@x/one": "workspace:*", zod: "4" },
        devDependencies: { "@x/one": "workspace:*", "@x/two": "workspace:^" },
      }),
    );
    await put(
      "packages/a/tsconfig.json",
      JSON.stringify({
        compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      }),
    );
    await put(
      "packages/a/src/a.ts",
      'import { b } from "./b.ts";\nexport const parseV2 = b, other = 2;\nexport type T = 1;\nexport { b as c, b as d };\nexport * from "./b.ts";\nexport default b;',
    );
    await put(
      "packages/a/src/b.ts",
      'import { c } from "./c.ts";\nexport const b = c;\nconst parseV2 = c;\nconsole.log(parseV2);\n',
    );
    await put(
      "packages/a/src/c.ts",
      'import type { T } from "./a.ts";\nexport function c(value: T) {\n  return value;\n}\n',
    );
  });

  afterEach(async () => {
    await rm(repoRoot, { recursive: true, force: true });
  });

  test("measures the eight numbers of a cycle", async () => {
    expect(await measure()).toStrictEqual({
      sourceLines: 14,
      modules: 3,
      transitivePairs: 6,
      edgesPerModule: 1,
      exports: 9,
      entryPoints: 2,
      versionedIds: 1,
      workspaceDeps: 2,
    });
  });

  test("both threads agree with serial measurements and preserve workspace order", async () => {
    await put("packages/z/src/z.ts", "export const z = 1;\n");
    await put(`${nested}/package.json`, "{}");
    await put(`${nested}/tsconfig.json`, "{}");
    await put(`${nested}/src/n.ts`, "export const nestedV2 = 1;\n");
    // The worker measures the parent, so it needs the other thread's nested
    // workspace in its inventory to avoid counting n.ts a second time.
    const result = await measureWorkspaces({
      repoRoot,
      workspaces: ["packages/z", nested, WS, "packages/0"],
      tracked: new Set(files.keys()),
    });
    expect([...result.numbers]).toStrictEqual([
      [WS, await measure()],
      [nested, await measure(nested)],
    ]);
    expect([...result.unmeasured]).toStrictEqual([
      ["packages/0", "no src/ directory"],
      ["packages/z", "no tsconfig.json"],
    ]);
  });

  test("a missing source root on the worker rejects the whole scan", async () => {
    await put(
      `${WS}/architecture.config.ts`,
      'export default { sourceRoots: ["src", "tools"] };\n',
    );
    await expect(
      measureWorkspaces({
        repoRoot,
        workspaces: [WS, "packages/0"],
        tracked: new Set(files.keys()),
      }),
    ).rejects.toThrow("source root does not exist");
  });

  test("a new import that closes a cycle breaks a frozen budget", async () => {
    await put("packages/a/src/c.ts", "export const c = 1;\n");
    const before = await measure();
    if ("unmeasured" in before) throw new Error(before.unmeasured);
    expect(before.transitivePairs).toBe(3);
    await put("packages/a/src/c.ts", 'import "./a.ts";\nexport const c = 1;\n');
    const after = await measure();
    if ("unmeasured" in after) throw new Error(after.unmeasured);
    expect(
      evaluate(
        { [WS]: row({ mode: "frozen", baseline: before }) },
        measuring({ [WS]: after }),
        undefined,
      ),
    ).toContainEqual(
      expect.stringContaining("transitivePairs is 6, ceiling 3"),
    );
  });

  test("leaves out tests, declarations, generated, untracked and nested files", async () => {
    const before = await measure();
    const text = "export const extraV2 = 1;\n";
    await put("packages/a/src/a.test.ts", text);
    await put("packages/a/src/types.d.ts", text);
    await put("packages/a/src/generated/client.ts", text);
    await put("packages/a/src/nested/src/n.ts", text);
    await Bun.write(path.join(repoRoot, "packages/a/src/untracked.ts"), text);
    expect(await measure()).toStrictEqual(before);
  });

  test("a second root with only tests still satisfies the root check", async () => {
    const before = await measure();
    await put(
      `${WS}/architecture.config.ts`,
      'export default { sourceRoots: ["src", "tools"] };\n',
    );
    await put(`${WS}/tools/run.spec.ts`, 'import "../src/a.ts";\n');
    expect(await measure()).toStrictEqual(before);
  });

  test("measures several source roots together", async () => {
    await put(
      "packages/a/architecture.config.ts",
      'export default { sourceRoots: ["src", "tools"] };\n',
    );
    await expect(measure()).rejects.toThrow("source root does not exist");
    await put("packages/a/tools/readme.txt", "no code yet\n");
    await expect(measure()).rejects.toThrow("found no modules under");
    await put(
      "packages/a/tools/run.ts",
      'import { b } from "../src/b.ts";\nexport const run = b;\n',
    );
    await put("packages/a/other/skipped.ts", "export const skipped = 1;\n");
    expect(await measure()).toMatchObject({
      sourceLines: 16,
      modules: 4,
      transitivePairs: 9,
      exports: 10,
    });
  });

  test("says why a workspace has no numbers", async () => {
    expect(await measure(nested)).toStrictEqual({
      unmeasured: "no src/ directory",
    });
    await mkdir(path.join(repoRoot, nested, "src"), { recursive: true });
    expect(await measure(nested)).toStrictEqual({
      unmeasured: "no tsconfig.json",
    });
    await put(`${nested}/tsconfig.json`, "{}");
    expect(await measure(nested)).toStrictEqual({
      unmeasured: "no TypeScript or JavaScript in src/",
    });
  });
});

describe("non-TS workspaces", () => {
  let repoRoot = "";
  const files = new Map<string, string>();

  async function put(file: string, text: string): Promise<void> {
    await Bun.write(path.join(repoRoot, file), text);
    files.set(file, text);
  }

  beforeEach(async () => {
    files.clear();
    repoRoot = await realpath(
      await mkdtemp(path.join(tmpdir(), "system-budgets-nonts-")),
    );
  });

  afterEach(async () => {
    await rm(repoRoot, { recursive: true, force: true });
  });

  test("measures pure non-TS workspaces and excludes build, vendor, generated, and test files", async () => {
    const rust = "packages/rust-app";
    await put(`${rust}/package.json`, JSON.stringify({ name: "rust-app" }));
    await put(`${rust}/src/main.rs`, 'fn main() {\n    println!("hi");\n}\n');
    await put(
      `${rust}/src/lib.rs`,
      "pub fn add(a: i32, b: i32) -> i32 { a + b }\n",
    );
    await put(`${rust}/src/lib_test.rs`, "fn t() {}\n");
    await put(`${rust}/target/debug/gen.rs`, "fn g() {}\n");
    await put(`${rust}/src/generated/proto.rs`, "fn p() {}\n");
    await put(`${rust}/vendor/dep/lib.rs`, "fn v() {}\n");
    await put(`${rust}/tests/integration.rs`, "fn it() {}\n");

    const measured = await measureWorkspace({
      repoRoot,
      workspace: rust,
      workspaces: [rust],
      tracked: new Set(files.keys()),
    });
    expect(measured).toStrictEqual({
      sourceLines: 4,
      modules: 2,
      transitivePairs: 0,
      edgesPerModule: 0,
      exports: 0,
      entryPoints: 0,
      versionedIds: 0,
      workspaceDeps: 0,
    });
  });

  test("measures hybrid TS + non-TS workspaces separately without altering TS numbers", async () => {
    await put(`${WS}/package.json`, "{}");
    await put(`${WS}/tsconfig.json`, "{}");
    await put(`${WS}/src/index.ts`, "export const ok = 1;\n");
    const tsOnly = await measureWorkspace({
      repoRoot,
      workspace: WS,
      workspaces: [WS],
      tracked: new Set(files.keys()),
    });
    await put(`${WS}/crates/core/lib.rs`, "pub fn a() {}\npub fn b() {}\n");
    await put(`${WS}/crates/core/util.go`, "package core\nfunc C() {}\n");
    await put(
      `${WS}/crates/core/util_test.go`,
      "package core\nfunc TestC() {}\n",
    );

    const result = await measureWorkspaces({
      repoRoot,
      workspaces: [WS],
      tracked: new Set(files.keys()),
    });
    expect(result.numbers.get(WS)).toStrictEqual(tsOnly);
    expect(result.numbers.get(`${WS}:non-ts`)).toStrictEqual({
      sourceLines: 4,
      modules: 2,
      transitivePairs: 0,
      edgesPerModule: 0,
      exports: 0,
      entryPoints: 0,
      versionedIds: 0,
      workspaceDeps: 0,
    });
  });

  test("negative fixture: fails when a non-TS package exceeds its sourceLines or modules ceiling", async () => {
    const goPkg = "packages/terraform-provider-demo";
    await put(`${goPkg}/package.json`, JSON.stringify({ name: "demo" }));
    await put(`${goPkg}/main.go`, "package main\nfunc main() {}\n");
    await put(
      `${goPkg}/internal/client.go`,
      "package internal\nfunc Call() {}\n",
    );

    const baseline = await measureWorkspace({
      repoRoot,
      workspace: goPkg,
      workspaces: [goPkg],
      tracked: new Set(files.keys()),
    });
    if ("unmeasured" in baseline) throw new Error(baseline.unmeasured);
    expect(baseline.sourceLines).toBe(4);
    expect(baseline.modules).toBe(2);

    for (let i = 0; i < 11; i++) {
      await put(
        `${goPkg}/internal/mod_${String(i)}.go`,
        `package internal\n${"// line\n".repeat(100)}`,
      );
    }
    const grown = await measureWorkspace({
      repoRoot,
      workspace: goPkg,
      workspaces: [goPkg],
      tracked: new Set(files.keys()),
    });
    if ("unmeasured" in grown) throw new Error(grown.unmeasured);

    const violations = evaluate(
      { [goPkg]: row({ mode: "growing", baseline }) },
      measuring({ [goPkg]: grown }),
      undefined,
    );
    expect(violations).toContainEqual(
      expect.stringContaining(`${goPkg} (growing): sourceLines is`),
    );
    expect(violations).toContainEqual(
      expect.stringContaining(`${goPkg} (growing): modules is`),
    );
  });
});
