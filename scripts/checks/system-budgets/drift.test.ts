import { symlink } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createGitFixture, type GitFixture } from "../../lib/test-git.ts";
import { budgetDrift, checkHead } from "./drift.ts";
import { BUDGETS_FILE, formatBudgets } from "./schema.ts";

const workspace = "packages/demo";
const src = workspace + "/src";
const config = workspace + "/architecture.config.ts";
const names = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => "export const x" + String(i) + " = 1;\n",
  ).join("");

const budget = formatBudgets({
  [workspace]: {
    mode: "growing",
    reason: null,
    baseline: {
      sourceLines: 10,
      modules: 1,
      transitivePairs: 0,
      edgesPerModule: 0,
      exports: 10,
      entryPoints: 0,
      versionedIds: 0,
      workspaceDeps: 0,
    },
  },
});

let fixture: GitFixture;
let fork: string;
let base: string;

beforeEach(async () => {
  fixture = await createGitFixture({
    [BUDGETS_FILE]: budget,
    "package.json": JSON.stringify({ workspaces: [workspace] }),
    [workspace + "/package.json"]: '{"name":"demo"}',
    "tsconfig.base.json": "{}",
    [workspace + "/tsconfig.json"]: '{"extends":"../../tsconfig.base.json"}',
    [src + "/one.ts"]: names(10),
    ".gitattributes": "*.ts merge=custom\n",
  });
  fork = fixture.git("rev-parse", "HEAD");
  await fixture.put(src + "/main.ts", names(5));
  base = fixture.commit("consume half the allowance");
  fixture.git("switch", "-q", "-c", "topic", fork);
});

afterEach(async () => {
  await fixture.remove();
});

async function check(file: string, body = names(6)) {
  await fixture.put(file, body);
  return budgetDrift(fixture.root, base, fixture.commit("feature"));
}

describe("budget drift", () => {
  test("measures the clean merge without executing source or touching the checkout", async () => {
    await fixture.put(".cap-baseline.json", "{}");
    const file = src + "/branch.ts";
    await expect(
      check(file, names(6) + 'throw new Error("untrusted");\n'),
    ).resolves.toEqual({
      workspace,
      violations: ["exports 21 > 20"],
    });
    await expect(check(file, names(5))).resolves.toEqual({
      workspace,
      violations: [],
    });
    expect(fixture.git("status", "--porcelain")).toBe("");
  });

  test("does not attribute a breach that already exists on main", async () => {
    fixture.git("switch", "-q", "main");
    await fixture.put(src + "/more.ts", names(6));
    base = fixture.commit("main over budget");
    fixture.git("switch", "-q", "topic");
    await expect(check(src + "/more-feature.ts")).resolves.toBeNull();
  });

  test("requires drift in the same workspace and one source-only PR", async () => {
    await fixture.put(src + "/branch.ts", names(6));
    const head = fixture.commit("topic");
    await expect(budgetDrift(fixture.root, fork, head)).resolves.toBeNull();
    await expect(check("packages/other/src/other.ts")).resolves.toBeNull();
    await expect(checkHead(fixture.root, ["main", head])).rejects.toThrow();
    await expect(
      budgetDrift(fixture.root, "0".repeat(40), head),
    ).rejects.toThrow("Git inspection failed");
    await expect(checkHead(fixture.root, [base, head])).resolves.toBeNull();
    await expect(
      budgetDrift(fixture.root, base, fixture.git("rev-parse", "HEAD^{tree}")),
    ).resolves.toBeNull();
  });

  test("leaves unrelated main advances and cap-only changes alone", async () => {
    await expect(check(".cap-baseline.json", "{}")).resolves.toBeNull();
    fixture.git("switch", "-q", "-c", "other", fork);
    await fixture.put("other.txt", "different workspace");
    base = fixture.commit("unrelated change");
    fixture.git("switch", "-q", "topic");
    await expect(check(src + "/branch.ts")).resolves.toBeNull();
  });

  test("checks only the pinned HEAD and a measured workspace", async () => {
    await fixture.put(src + "/feature.ts", names(6));
    const head = fixture.commit("topic");
    await expect(checkHead(fixture.root, [base, head])).resolves.toEqual({
      workspace,
      violations: ["exports 21 > 20"],
    });
    fixture.git("switch", "-q", "main");
    await fixture.put(BUDGETS_FILE, formatBudgets({}));
    base = fixture.commit("no budget");
    await expect(budgetDrift(fixture.root, base, head)).resolves.toBeNull();
    fixture.git("rm", BUDGETS_FILE);
    await expect(
      budgetDrift(fixture.root, fixture.commit("not supported"), head),
    ).resolves.toBeNull();
  });

  test("cannot resolve a conflict via the source repository's merge driver", async () => {
    fixture.git("config", "merge.custom.driver", "true");
    await expect(check(src + "/main.ts")).resolves.toBeNull();
  });

  test.each([
    [config, 'throw new Error("do not import");'],
    [src + "/unknown.astro", ""],
    [
      workspace + "/tsconfig.json",
      '{"compilerOptions":{"plugins":[{"name":"untrusted"}]}}',
    ],
    [workspace + "/tsconfig.json", '{"extends":"../../outside.json"}'],
    ["tsconfig.base.json", '{"compilerOptions":{"paths":{}}}'],
  ])("rejects unsupported config or source at %s", async (file, body) => {
    fixture.git("switch", "-q", "main");
    await fixture.put(file, body);
    base = fixture.commit("custom settings");
    fixture.git("switch", "-q", "topic");
    await expect(check(src + "/feature.ts")).resolves.toBeNull();
  });

  test("ignores symlinked, oversized or nested package inputs", async () => {
    const link = src + "/linked.ts";
    await symlink("one.ts", path.join(fixture.root, link));
    await expect(
      budgetDrift(fixture.root, base, fixture.commit("link")),
    ).resolves.toBeNull();
    fixture.git("rm", link);
    await expect(
      check(src + "/big.ts", " ".repeat(1024 * 1024 + 1)),
    ).resolves.toBeNull();
    fixture.git("rm", src + "/big.ts");
    await expect(check(src + "/package.json", "{}")).resolves.toBeNull();
  });
});
