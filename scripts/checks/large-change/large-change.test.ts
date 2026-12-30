import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatTrainCommitMessage } from "@shepherdjerred/ops-model/merge-train.ts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { trainMembers } from "../../lib/merge-train/rebuild.ts";
import { createGitFixture, type GitFixture } from "../../lib/test-git.ts";
import { STALE_DECLARATION_COMMITS, tolerance } from "./evaluate.ts";
import { main } from "./index.ts";
import { isLargeChangeSource, parseNumstat } from "./measure.ts";
import { parseDeclaration } from "./schema.ts";

const WHY =
  "The new table, its only writer and its only reader ship together: main has no caller for any one of them, and splitting by layer was tried and left dead code on main.";
const CHECKS = {
  "bun run verify": { result: "passed, 128 tasks" },
  "bun run verify:extended": { result: "passed, 3 suites" },
  "bun run e2e:affected": {
    notRun: "The change is server-only, so it selects no browser suite.",
  },
};

const manifest = (...workspaces: string[]): string =>
  JSON.stringify({ workspaces: ["packages/a", ...workspaces] });
const lines = (count: number, name = "x"): string =>
  Array.from(
    { length: count },
    (_, index) => `export const ${name}${String(index)} = 1;\n`,
  ).join("");
const declaration = (change: Record<string, unknown> = {}): string =>
  JSON.stringify({
    version: 1,
    whyNotSplit: WHY,
    addedSourceLines: 3001,
    createdWorkspaces: [],
    checks: CHECKS,
    ...change,
  });

let fixture: GitFixture;

beforeEach(async () => {
  fixture = await createGitFixture({
    "package.json": manifest(),
    "packages/a/src/old.ts": lines(3500, "old"),
  });
  fixture.git("switch", "--quiet", "-c", "feature");
});

afterEach(async () => {
  await fixture.remove();
});

async function check(
  env: Record<string, string> = {},
  root = fixture.root,
): Promise<{ code: number; output: string }> {
  const output: string[] = [];
  const code = await main(root, env, {
    json: false,
    log: (line) => {
      output.push(line);
    },
  });
  return { code, output: output.join("\n") };
}

/** Commit files on the current branch; returns the new commit. */
async function commit(files: Record<string, string>): Promise<string> {
  for (const [file, text] of Object.entries(files))
    await fixture.put(file, text);
  return fixture.commit("change");
}

async function expectFailure(text: string): Promise<void> {
  const { code, output } = await check();
  expect(output).toContain(text);
  expect(code).toBe(1);
}

async function expectPass(): Promise<void> {
  const { code, output } = await check();
  expect(output).toMatch(/: ok$/u);
  expect(code).toBe(0);
}

describe("what counts", () => {
  test.each([
    "packages/x/src/a.ts",
    "packages/x/src/latest.ts",
    "packages/the-storm/plugin/src/main/java/A.java",
    "scripts/checks/large-change/index.ts",
  ])("%s", (file) => {
    expect(isLargeChangeSource(file)).toBe(true);
  });

  test.each([
    "packages/x/src/a.test.ts",
    "packages/x/test/helper.ts",
    "packages/x/e2e/flow.ts",
    "packages/x/src/testing/server.ts",
    "packages/x/test-fixtures/row.ts",
    "packages/x/src/postgres-fixture.ts",
    "packages/the-storm/plugin/src/test/java/A.java",
    "packages/x/generated/a.ts",
    "packages/x/src/wire.generated.ts",
    "packages/x/src/types.d.ts",
    "packages/discord-video-stream/src/index.ts",
    "sandbox/a.ts",
    "bun.lock",
    "packages/x/data.json",
    "README.md",
  ])("not %s", (file) => {
    expect(isLargeChangeSource(file)).toBe(false);
  });

  test("numstat records: ordinary, renamed, binary", () => {
    expect(
      parseNumstat(
        "3\t1\ta.ts\0" + "2\t2\t\0old.ts\0new.ts\0" + "-\t-\ti.png\0",
      ),
    ).toEqual([
      { path: "a.ts", added: 3, renamed: false },
      { path: "new.ts", added: 2, renamed: true },
      { path: "i.png", added: 0, renamed: false },
    ]);
  });
});

describe("one change", () => {
  test("3,000 lines pass and 3,001 fail without a declaration", async () => {
    await commit({ "packages/a/src/new.ts": lines(3000) });
    await expectPass();
    await commit({ "packages/a/src/more.ts": lines(1) });
    await expectFailure("3001 added source lines");
    await expectFailure("no new declaration");
  });

  test("tests, generated files and moves do not count", async () => {
    await commit({
      "packages/a/src/new.test.ts": lines(4000),
      "packages/a/generated/client.ts": lines(4000, "y"),
    });
    fixture.git("mv", "packages/a/src/old.ts", "packages/a/src/moved.ts");
    fixture.commit("move");
    const { code, output } = await check();
    expect(output).toContain("0 added source lines");
    expect(code).toBe(0);
  });

  test("two new workspaces fail, one passes, and a moved one is not new", async () => {
    await commit({
      "package.json": manifest("packages/b"),
      "packages/b/package.json": '{ "name": "b", "private": true }\n',
    });
    await expectPass();
    fixture.git("switch", "--quiet", "main");
    fixture.git("reset", "--quiet", "--hard", "feature");
    fixture.git("update-ref", "refs/remotes/origin/main", "HEAD");
    fixture.git("switch", "--quiet", "feature");
    fixture.git("mv", "packages/b", "packages/c");
    await commit({ "package.json": manifest("packages/c", "packages/d") });
    await expectPass();
    await commit({
      "package.json": manifest("packages/c", "packages/d", "packages/e"),
    });
    await expectFailure("2 created workspace(s) (packages/d, packages/e)");
  });

  test("a matching declaration covers it", async () => {
    await commit({
      "packages/a/src/new.ts": lines(3001),
      "config/large-changes/big.json": declaration(),
    });
    await expectPass();
  });

  test("a declaration must match the change", async () => {
    await commit({
      "packages/a/src/new.ts": lines(3600),
      "config/large-changes/big.json": declaration({
        createdWorkspaces: ["packages/z"],
      }),
    });
    expect(tolerance(3600)).toBe(360);
    await expectFailure("addedSourceLines is 3001, but this change adds 3600");
    await expectFailure("createdWorkspaces is [packages/z]");
  });

  test("a declaration must name every local check", async () => {
    await commit({
      "packages/a/src/new.ts": lines(3001),
      "config/large-changes/big.json": declaration({
        checks: { "bun run verify": CHECKS["bun run verify"] },
      }),
    });
    await expectFailure("bun run verify:extended");
    await expectFailure("bun run e2e:affected");
  });

  test("one declaration, in a well-named file", async () => {
    await commit({
      "packages/a/src/new.ts": lines(3001),
      "config/large-changes/Big_One.json": declaration(),
    });
    await expectFailure("lower-case-with-hyphens");
    await commit({ "config/large-changes/two.json": declaration() });
    await expectFailure("adds 2 declarations");
  });
});

test.each([
  ["not JSON", "{"],
  ["an unknown field", declaration({ approvedBy: "me" })],
  ["a short reason", declaration({ whyNotSplit: "It is big." })],
  [
    "a check with neither a result nor a reason",
    declaration({ checks: { ...CHECKS, "bun run verify": {} } }),
  ],
])("the schema refuses %s", (_, text) => {
  expect(parseDeclaration(text)).toHaveProperty("problem");
});

describe("a declaration already used", () => {
  beforeEach(async () => {
    fixture.git("switch", "--quiet", "main");
    await commit({ "config/large-changes/earlier.json": declaration() });
    fixture.git("update-ref", "refs/remotes/origin/main", "HEAD");
    fixture.git("switch", "--quiet", "-C", "feature");
    await commit({ "packages/a/src/new.ts": lines(3001) });
  });

  test("does not cover a later change, edited or not", async () => {
    await expectFailure("no new declaration");
    await commit({
      "config/large-changes/earlier.json": declaration({
        addedSourceLines: 3002,
      }),
    });
    await expectFailure("no new declaration");
  });

  test("cannot be renamed into a new one", async () => {
    const [from, to] = ["earlier", "later"].map(
      (name) => `config/large-changes/${name}.json`,
    );
    fixture.git("mv", from ?? "", to ?? "");
    fixture.commit("reuse");
    await expectFailure("copied from an earlier declaration");
  });

  test("is deleted by the next one", async () => {
    const whyNotSplit = `${WHY} The importer needs the same table.`;
    await commit({
      "config/large-changes/later.json": declaration({ whyNotSplit }),
    });
    await expectFailure("Delete config/large-changes/earlier.json");
    fixture.git("rm", "--quiet", "config/large-changes/earlier.json");
    fixture.commit("prune");
    await expectPass();
  });

  test("fails when a merged declaration is stale on base, and passes once deleted", async () => {
    fixture.git("switch", "--quiet", "main");
    for (let index = 0; index < STALE_DECLARATION_COMMITS - 1; index += 1) {
      await commit({ [`packages/a/src/main-${String(index)}.ts`]: lines(1) });
    }
    // Editing the declaration on base must not reset its introduction age.
    await commit({
      "config/large-changes/earlier.json": declaration({
        addedSourceLines: 3002,
      }),
    });
    fixture.git("update-ref", "refs/remotes/origin/main", "HEAD");
    fixture.git("switch", "--quiet", "-C", "feature");
    await commit({ "packages/a/src/small.ts": lines(10) });
    await expectFailure("Delete config/large-changes/earlier.json");
    await expectFailure(
      `already merged (${String(STALE_DECLARATION_COMMITS)} commits ago on base)`,
    );
    fixture.git("rm", "--quiet", "config/large-changes/earlier.json");
    fixture.commit("prune stale declaration");
    await expectPass();
  });
});

describe("a stack", () => {
  beforeEach(async () => {
    await commit({ "packages/a/src/lower.ts": lines(2000, "lower") });
    fixture.git("switch", "--quiet", "-c", "upper");
    await commit({ "packages/a/src/upper.ts": lines(2000, "upper") });
  });

  test("locally, is measured from the git-spice parent", async () => {
    await expectFailure("4000 added source lines");
    const upper = fixture.git("rev-parse", "HEAD");
    fixture.git("switch", "--quiet", "--orphan", "spice");
    await commit({
      "branches/upper": JSON.stringify({ base: { name: "feature" } }),
    });
    fixture.git("update-ref", "refs/spice/data", "HEAD");
    fixture.git("switch", "--quiet", "-C", "upper", upper);
    const { code, output } = await check();
    expect(output).toContain("2000 added source lines");
    expect(code).toBe(0);
  });

  test("in CI, is measured from its target branch, not CI_CHANGED_BASE", async () => {
    fixture.git("remote", "add", "origin", fixture.root);
    const env = {
      CI_PIPELINE_EVENT: "pull_request",
      CI_REPO_DEFAULT_BRANCH: "main",
      CI_CHANGED_BASE: fixture.git("rev-parse", "main"),
    };
    const stacked = await check({ ...env, CI_COMMIT_TARGET_BRANCH: "feature" });
    expect(stacked.output).toContain("2000 added source lines");
    expect(stacked.code).toBe(0);
    const flat = await check({ ...env, CI_COMMIT_TARGET_BRANCH: "main" });
    expect(flat.output).toContain("4000 added source lines");
    expect(flat.code).toBe(1);
  });
});

/** A pull request branch cut from `from`; returns its head. */
async function pullRequest(
  name: string,
  count: number,
  from = "main",
): Promise<string> {
  fixture.git("switch", "--quiet", "-c", name, from);
  return commit({ [`packages/a/src/${name}.ts`]: lines(count, name) });
}

/** The commit Hub assembles: every head merged, flattened onto main. */
function assemble(heads: readonly string[]): void {
  const baseSha = fixture.git("rev-parse", "main");
  fixture.git("switch", "--quiet", "-C", "staging", "main");
  for (const head of heads)
    fixture.git("merge", "--quiet", "--no-ff", "--no-edit", head);
  fixture.git("reset", "--quiet", "--soft", "main");
  fixture.git("switch", "--quiet", "-C", "train");
  const members = heads.map((headSha, index) => ({ pr: index + 1, headSha }));
  fixture.commit(
    formatTrainCommitMessage({ id: "MT-7", attempt: 1, baseSha, members }),
  );
}

/** Squash a branch onto main, as Hub lands it. */
function land(branch: string): void {
  fixture.git("switch", "--quiet", "main");
  fixture.git("merge", "--quiet", "--squash", branch);
  fixture.commit(`land ${branch}`);
}

describe("a Merge Train", () => {
  const TRAIN = {
    CI_PIPELINE_EVENT: "push",
    CI_COMMIT_BRANCH: "merge-train/MT-7-a1",
  };

  test("reads the members Hub writes", () => {
    const headSha = "a".repeat(40);
    const message = formatTrainCommitMessage({
      id: "MT-7",
      attempt: 1,
      baseSha: headSha,
      members: [{ pr: 12, headSha }],
    });
    expect(trainMembers(message)).toEqual([{ pr: "12", head: headSha }]);
  });

  test("small pull requests that together exceed the limit pass", async () => {
    assemble([
      await pullRequest("one", 1500),
      await pullRequest("two", 1500),
      await pullRequest("three", 1500),
      // Stacked on "three", so it starts there.
      await pullRequest("four", 1600, "three"),
    ]);
    const { code, output } = await check(TRAIN);
    expect(output).toContain("PR #3: 1500 added source lines");
    expect(output).toContain("PR #4: 1600 added source lines");
    expect(code).toBe(0);
  });

  test("a large member fails by number, and the small one passes", async () => {
    assemble([await pullRequest("one", 100), await pullRequest("two", 3001)]);
    const { code, output } = await check(TRAIN);
    expect(output).toContain("PR #1: 100 added source lines");
    expect(output).toMatch(
      /PR #2: 3001 added source lines.*no new declaration/u,
    );
    expect(code).toBe(1);
  });

  test("another member's declaration does not cover it", async () => {
    await pullRequest("one", 3001);
    const one = await commit({
      "config/large-changes/one.json": declaration(),
    });
    assemble([one, await pullRequest("two", 3001)]);
    const { code, output } = await check(TRAIN);
    expect(output).toMatch(/PR #1: .*: ok/u);
    expect(output).toMatch(/PR #2: .*no new declaration/u);
    expect(code).toBe(1);
  });

  test("a member is not charged for its landed stack parent", async () => {
    await pullRequest("lower", 2000);
    const upper = await pullRequest("upper", 2000, "lower");
    land("lower");
    assemble([upper]);
    const { code, output } = await check(TRAIN);
    expect(output).toContain("PR #1: 2000 added source lines");
    expect(code).toBe(0);
  });

  test("a landed parent's declaration is not the member's", async () => {
    await pullRequest("lower", 3001);
    await commit({ "config/large-changes/lower.json": declaration() });
    const small = await pullRequest("small", 10, "lower");
    await pullRequest("large", 3001, "lower");
    const large = await commit({
      "config/large-changes/large.json": declaration({
        whyNotSplit: `${WHY} The importer needs the same table.`,
      }),
    });
    land("lower");
    assemble([small]);
    const undeclared = await check(TRAIN);
    expect(undeclared.output).toMatch(/PR #1: 10 added source lines.*: ok$/u);
    assemble([large]);
    const declared = await check(TRAIN);
    expect(declared.output).toMatch(/PR #1: 3001 added source lines.*: ok$/u);
    expect([undeclared.code, declared.code]).toEqual([0, 0]);
  });

  test("two independent declared members both pass", async () => {
    await pullRequest("one", 3001);
    const one = await commit({
      "config/large-changes/one.json": declaration(),
    });
    await pullRequest("two", 3001);
    const two = await commit({
      "config/large-changes/two.json": declaration({
        whyNotSplit: `${WHY} The importer needs the same table.`,
      }),
    });
    assemble([one, two]);
    const { code, output } = await check(TRAIN);
    expect(output).toMatch(/PR #1: 3001 .*: ok\n.*PR #2: 3001 .*: ok$/u);
    expect(code).toBe(0);
  });

  test("a tree that the members do not make fails", async () => {
    assemble([await pullRequest("one", 10)]);
    await fixture.put("packages/a/src/extra.ts", lines(1));
    fixture.git("add", "--all");
    fixture.git("commit", "--quiet", "--amend", "--no-edit");
    await expect(check(TRAIN)).rejects.toThrow("what each added is unknown");
  });

  test("a member that does not merge fails", async () => {
    const one = await pullRequest("one", 10);
    fixture.git("switch", "--quiet", "main");
    await commit({ "packages/a/src/one.ts": lines(5, "other") });
    fixture.git("switch", "--quiet", "-C", "train");
    fixture.commit(
      formatTrainCommitMessage({
        id: "MT-7",
        attempt: 1,
        baseSha: fixture.git("rev-parse", "main"),
        members: [{ pr: 1, headSha: one }],
      }),
    );
    await expect(check(TRAIN)).rejects.toThrow("cannot repeat the merge");
  });

  test("a train commit that names no member fails", async () => {
    await expect(check(TRAIN)).rejects.toThrow("names no Member-PR");
  });

  test("a shallow checkout fetches the heads and enough history", async () => {
    const old = await pullRequest("one", 3001);
    fixture.git("switch", "--quiet", "main");
    for (let index = 0; index < 110; index += 1) fixture.commit("main moves");
    assemble([old]);
    fixture.git("config", "uploadpack.allowAnySHA1InWant", "true");
    const parent = await mkdtemp(path.join(tmpdir(), "large-change-"));
    try {
      const clone = path.join(parent, "clone");
      const url = `file://${fixture.root}`;
      const options = ["--quiet", "--depth=2", "--branch=train"];
      fixture.git("clone", ...options, url, clone);
      const { code, output } = await check(TRAIN, clone);
      expect(output).toContain("PR #1: 3001 added source lines");
      expect(code).toBe(1);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }, 60_000);

  test("a later member pruning a stale declaration lets earlier train members pass", async () => {
    fixture.git("switch", "--quiet", "main");
    await commit({ "config/large-changes/stale.json": declaration() });
    for (let index = 0; index < STALE_DECLARATION_COMMITS; index += 1) {
      await commit({ [`packages/a/src/main-${String(index)}.ts`]: lines(1) });
    }
    const one = await pullRequest("one", 10);
    await pullRequest("two", 10);
    fixture.git("rm", "--quiet", "config/large-changes/stale.json");
    const two = fixture.commit("prune stale declaration");
    assemble([one, two]);
    const { code, output } = await check(TRAIN);
    expect(output).toMatch(/PR #1: 10 .*: ok\n.*PR #2: 10 .*: ok$/u);
    expect(code).toBe(0);
  });

  test("a push to main is not judged again", async () => {
    await commit({ "packages/a/src/new.ts": lines(3001) });
    const { code, output } = await check({
      CI_PIPELINE_EVENT: "push",
      CI_COMMIT_BRANCH: "main",
    });
    expect(output).toContain("skipped: push on main");
    expect(code).toBe(0);
  });
});
