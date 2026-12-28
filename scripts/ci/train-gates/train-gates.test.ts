import { chmod } from "node:fs/promises";
import path from "node:path";
import {
  formatTrainCommitMessage,
  parseTrainGatesVerdict,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TRAIN_GATES } from "../../lib/gates/definitions.ts";
import {
  applyHermeticGitEnv,
  createGitFixture,
  type GitFixture,
} from "../../lib/test-git.ts";
import { gateError, judgeTrain, runTrainGates } from "./index.ts";

let fixture: GitFixture;
let restoreEnv: () => void;

beforeEach(async () => {
  fixture = await createGitFixture({ "base.txt": "base\n" });
  restoreEnv = applyHermeticGitEnv(fixture.root);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  restoreEnv();
  await fixture.remove();
});

/** A train of pull requests that each add `pr-<number>.txt`. */
async function train(prs: readonly number[]): Promise<string> {
  const { git, put, commit } = fixture;
  const main = git("rev-parse", "main");
  const members: { pr: number; headSha: string }[] = [];
  for (const pr of prs) {
    git("switch", "--quiet", "-c", `pr-${String(pr)}`, "main");
    await put(`pr-${String(pr)}.txt`, "x\n");
    members.push({ pr, headSha: commit(`pr ${String(pr)}`) });
  }
  git("switch", "--quiet", "--detach", "main");
  for (const { headSha } of members)
    git("merge", "--quiet", "--no-ff", "-m", "stage", headSha);
  const message = formatTrainCommitMessage({
    id: "MT-9",
    attempt: 1,
    baseSha: main,
    members,
  });
  const sha = git("commit-tree", "HEAD^{tree}", "-p", main, "-m", message);
  git("switch", "--quiet", "--detach", sha);
  return sha;
}

describe("runTrainGates", () => {
  test("runs compliance on the installed train and isolated scratch checkouts", async () => {
    const { root, put, commit, git } = fixture;
    const installer = "ci/scripts/bun-install.sh";
    await put(".gitignore", "node_modules/\n.turbo/\n");
    await put("package.json", '{"name":"train-fixture","private":true}\n');
    await put(
      installer,
      '#!/bin/sh\nset -eu\ntest "$1" = --frozen-lockfile\nmkdir -p node_modules/.bin\ncp fixture-turbo node_modules/.bin/turbo\nchmod +x node_modules/.bin/turbo\n',
    );
    await chmod(path.join(root, installer), 0o755);
    await put(
      "fixture-turbo",
      `#!/usr/bin/env bun
import { mkdir } from "node:fs/promises";
const tasks = [];
for (const taskId of process.argv.slice(2).filter((arg) => arg.startsWith("//#"))) {
  const fails = taskId === "//#compliance-check" && await Bun.file("pr-2.txt").exists();
  if (fails) console.log("//:compliance-check: FAIL fixture package policy");
  tasks.push({ taskId, execution: { exitCode: fails ? 1 : 0 } });
}
await mkdir(".turbo/runs", { recursive: true });
await Bun.write(".turbo/runs/fixture.json", JSON.stringify({ tasks }));
process.exitCode = tasks.some((task) => task.execution.exitCode !== 0) ? 1 : 0;
`,
    );
    commit("fixture installer and Turbo");
    const sha = await train([1, 2, 3]);
    await put(
      "node_modules/.bin/turbo",
      await Bun.file(path.join(root, "fixture-turbo")).text(),
    );
    await chmod(path.join(root, "node_modules/.bin/turbo"), 0o755);
    vi.stubEnv("BUN_INSTALL_LOCK_MODE", "fixture");
    vi.stubEnv("CI", undefined);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => {
      lines.push(line);
    });

    expect(await runTrainGates(root, ["--train", sha])).toBe(1);
    const verdict = parseTrainGatesVerdict(lines.join("\n"));
    expect(verdict).toEqual({
      version: 1,
      trainSha: sha,
      culprits: [
        {
          pr: 2,
          gate: "compliance-check",
          error: "FAIL fixture package policy",
          fix: TRAIN_GATES.get("compliance-check"),
        },
      ],
    });
    expect(
      git("worktree", "list", "--porcelain").match(/^worktree /gmu),
    ).toHaveLength(1);
  });
});

type Run = { files: string[]; named: string[]; branch: string; base: string };

async function judge(
  sha: string,
  fails: (gate: string, files: readonly string[]) => boolean,
) {
  const runs: Run[] = [];
  const lines: string[] = [];
  const code = await judgeTrain({
    root: fixture.root,
    train: sha,
    log: (line) => {
      lines.push(line);
    },
    now: () => 0,
    runGates: (commit, { gates, branch, base }) => {
      const files = fixture
        .git("ls-tree", "--name-only", commit)
        .split("\n")
        .filter((file) => file.startsWith("pr-"));
      const named = [
        ...fixture
          .git("show", "--no-patch", "--format=%B", commit)
          .matchAll(/^Member-PR: #(\d+)@/gmu),
      ].map((match) => `pr-${match[1] ?? ""}.txt`);
      runs.push({ files, named, branch, base });
      const failed = gates.filter((gate) => fails(gate, files));
      const output = failed
        .map((gate) => `//:${gate}: FAIL ${files.join(" ")}`)
        .join("\n");
      return Promise.resolve({ failed, output });
    },
  });
  return {
    code,
    runs,
    lines,
    verdict: parseTrainGatesVerdict(lines.join("\n")),
  };
}

describe("judgeTrain", () => {
  test("runs the gates once and prints no verdict when they pass", async () => {
    const { code, runs, verdict } = await judge(
      await train([1, 2]),
      () => false,
    );
    expect(code).toBe(0);
    expect(runs).toHaveLength(1);
    expect(verdict).toBeNull();
  });

  test("names the pull request that breaks a gate and how to fix it", async () => {
    const sha = await train([1, 2, 3, 4]);
    const { code, runs, verdict } = await judge(
      sha,
      (gate, files) => gate === "jscpd" && files.includes("pr-3.txt"),
    );
    expect(code).toBe(1);
    expect(verdict).toEqual({
      version: 1,
      trainSha: sha,
      culprits: [
        {
          pr: 3,
          gate: "jscpd",
          error: "FAIL pr-1.txt pr-2.txt pr-3.txt",
          fix: TRAIN_GATES.get("jscpd"),
        },
      ],
    });
    // Every probe looks like the train Hub would build from those members.
    const main = fixture.git("rev-parse", "main");
    for (const { files, named, branch, base } of runs) {
      expect(named).toEqual(files);
      expect(base).toBe(main);
      expect(branch.startsWith("merge-train/")).toBe(files.length > 0);
    }
  });

  test.each([
    "shfmt",
    "compliance-check",
    "check-image-workspace-copies",
    "mise-lock-sync",
    "toolchain-version-sync",
  ])("isolates a %s failure to its pull request", async (name) => {
    const { code, verdict } = await judge(
      await train([1, 2, 3]),
      (gate, files) => gate === name && files.includes("pr-2.txt"),
    );
    expect(code).toBe(1);
    expect(verdict?.culprits).toMatchObject([
      { pr: 2, gate: name, fix: expect.stringContaining(`bun run ${name}`) },
    ]);
  });

  test("blames nobody for a gate main already fails", async () => {
    const { code, verdict, lines } = await judge(
      await train([1, 2]),
      (gate) => gate === "ruff",
    );
    expect(code).toBe(1);
    expect(verdict?.culprits).toEqual([]);
    expect(lines.join("\n")).toContain("ruff also fails on main alone");
  });
});

describe("gateError", () => {
  test.each([
    [
      "check-system-budgets",
      [
        "//:check-system-budgets: cache miss, executing 79043cd8e8a8738d",
        "//:check-system-budgets: $ bun scripts/checks/system-budgets/index.ts",
        "//:check-system-budgets: scripts (growing): transitivePairs is 880, ceiling 870 (baseline 770 + 100).",
        "//:check-system-budgets:   Reduce it, or record the growth in this PR:",
        '//:check-system-budgets: error: script "check-system-budgets" exited with code 1',
      ],
      "scripts (growing): transitivePairs is 880, ceiling 870 (baseline 770 + 100).",
    ],
    [
      "jscpd",
      [
        "//:jscpd: jscpd rust: 88 clones across 55 file pairs",
        "\u{1B}[31m//:jscpd: FAIL: new duplication between a.rs and b.rs\u{1B}[0m",
      ],
      "FAIL: new duplication between a.rs and b.rs",
    ],
    [
      "check-large-change",
      [
        "//:check-large-change: check-large-change: PR #1: 12 lines: ok",
        "//:check-large-change: check-large-change: PR #2: adds 4000 source lines",
      ],
      "check-large-change: PR #2: adds 4000 source lines",
    ],
    [
      "ruff",
      ["//:ruff: a.py:1:1 F401 unused import"],
      "a.py:1:1 F401 unused import",
    ],
    [
      "shfmt",
      [
        "//:shfmt: config.fish",
        "//:shfmt: 136 |     throw new Error(",
        "//:shfmt: shfmt exited 1",
        "//:shfmt: --- executable_agy.orig",
        "//:shfmt: +++ executable_agy",
        "//:shfmt: +echo FAIL",
        "//:shfmt: fish exited 1",
        "//:shfmt: config.fish",
        "//:shfmt: bin/tool",
        "//:shfmt:     at checkShellFormat (shfmt.ts:136:15)",
      ],
      "executable_agy | config.fish | bin/tool",
    ],
    ["shfmt", ["//:shfmt: error: shfmt not found"], "error: shfmt not found"],
    ["ruff", ["//:jscpd: FAIL: other gate"], ""],
  ])(
    "keeps the lines of %s that say what is wrong",
    (gate, lines, expected) => {
      expect(gateError(gate, lines.join("\n"))).toBe(expected);
    },
  );
});
