import { chmod, symlink, unlink } from "node:fs/promises";
import path from "node:path";
import {
  formatTrainCommitMessage,
  parseTrainGatesVerdict,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CHART_TESTS, SELECTOR_TESTS } from "../../lib/gates/contract-tests.ts";
import { ROOT_GATES, TRAIN_GATES } from "../../lib/gates/definitions.ts";
import { READER_CHECK } from "../../lib/gates/turbo.ts";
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
async function train(
  prs: readonly number[],
  extra: ReadonlyMap<number, string> = new Map(),
  content = "fixture\n",
): Promise<string> {
  const { git, put, commit } = fixture;
  const main = git("rev-parse", "main");
  const members: { pr: number; headSha: string }[] = [];
  for (const pr of prs) {
    git("switch", "--quiet", "-c", `pr-${String(pr)}`, "main");
    await put(`pr-${String(pr)}.txt`, "x\n");
    const file = extra.get(pr);
    if (file !== undefined) await put(file, content);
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

async function readerTrain(failure: string) {
  const { put, commit } = fixture;
  await put("package.json", '{"workspaces":["packages/a"]}');
  await put(
    READER_CHECK,
    `
if (Bun.env.CI_CHANGED_BASE !== Bun.env.EXPECTED_READER_BASE) throw new Error("wrong base");
if (await Bun.file("pr-4.txt").exists()) {
console.error("stale: unexpected fixture text");
console.error(${JSON.stringify(failure)});
process.exit(1);
}
`,
  );
  vi.stubEnv("EXPECTED_READER_BASE", commit("reader fixture"));
  vi.stubEnv("CI_CHANGED_BASE", "wrong");
  // Exercise the reader-only path. A workspace manifest also selects Vitest.
  return train([4, 5, 6], new Map([[6, "packages/a/turbo.json"]]));
}

function captureLogs() {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });
  return lines;
}

describe("runTrainGates", () => {
  const cdk = "packages/homelab/src/cdk8s";
  const inventory = `${cdk}/src/catalog/catalog-inventory.test.ts`;

  beforeEach(async () => {
    const { root, put, commit } = fixture;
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
  if (taskId.endsWith(".ts")) throw new Error("standalone gate passed to Turbo");
  const fails = taskId === "//#compliance-check" && await Bun.file("pr-2.txt").exists();
  if (fails) console.log("//:compliance-check: FAIL fixture package policy");
  tasks.push({ taskId, execution: { exitCode: fails ? 1 : 0 } });
}
if (tasks.length === 0) throw new Error("empty Turbo invocation");
await mkdir(".turbo/runs", { recursive: true });
await Bun.write(".turbo/runs/fixture.json", JSON.stringify({ tasks }));
process.exitCode = tasks.some((task) => task.execution.exitCode !== 0) ? 1 : 0;
`,
    );
    commit("fixture installer and Turbo");
    await put(
      "node_modules/.bin/turbo",
      await Bun.file(path.join(root, "fixture-turbo")).text(),
    );
    await chmod(path.join(root, "node_modules/.bin/turbo"), 0o755);
    vi.stubEnv("BUN_INSTALL_LOCK_MODE", "fixture");
    vi.stubEnv("CI", undefined);
  });

  test.each([
    [
      "shellcheck",
      "packages/homelab/images/ha-custom-components/build.sh",
      "#!/bin/sh\ncp -r src dst\n",
      "SC2336",
    ],
    [
      "hadolint",
      "packages/x/Dockerfile.release",
      "FROM scratch\nUSER 0:0\n",
      "DL3002",
    ],
  ] as const)(
    "attributes %s to the file's owner without installing on prefixes",
    async (gate, file, content, code) => {
      await fixture.put(".hadolint.yaml", "ignored: []\n");
      await fixture.put("ci/scripts/bun-install.sh", "#!/bin/sh\nexit 2\n");
      fixture.commit("reject unnecessary installs");
      await train([1, 3], new Map([[3, file]]), content);
      const lines = captureLogs();
      expect(await runTrainGates(fixture.root, [])).toBe(1);
      expect(parseTrainGatesVerdict(lines.join("\n"))?.culprits).toEqual([
        {
          pr: 3,
          gate,
          error: `${code} in "${file}" at line 2`,
          fix: expect.stringContaining(`bun run ${gate}`),
        },
      ]);
    },
  );

  test("runs compliance on the installed train and isolated scratch checkouts", async () => {
    const { root, git } = fixture;
    const sha = await train([1, 2, 3]);
    const lines = captureLogs();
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

  test("checks the pinned workspace graph on every prefix without exposing diagnostic text", async () => {
    const sha = await readerTrain(
      "check-undeclared-readers: FAIL (1). To fix a read, ...",
    );
    fixture.git("switch", "--quiet", "main");
    await fixture.put("package.json", '{"workspaces":[]}');
    const lines = captureLogs();
    expect(await runTrainGates(fixture.root, ["--train", sha])).toBe(1);
    expect(parseTrainGatesVerdict(lines.join("\n"))?.culprits).toEqual([
      {
        pr: 4,
        gate: READER_CHECK,
        error: "Missing or invalid Turbo reader declarations",
        fix: expect.stringContaining("bun run check-undeclared-readers"),
      },
    ]);
  });

  test("does not attribute a reader inventory error", async () => {
    await readerTrain("Turbo failed to build its task graph");
    const lines = captureLogs();
    await expect(runTrainGates(fixture.root, [])).rejects.toThrow(
      "without a confirmed reader failure",
    );
    expect(parseTrainGatesVerdict(lines.join("\n"))).toBeNull();
  });

  async function inventoryTrain(incomplete = false) {
    const { put, commit } = fixture;
    for (const file of CHART_TESTS) await put(file, "");
    await put(`${cdk}/package.json`, '{"scripts":{"test":"bun ./probe.ts"}}');
    await put(
      `${cdk}/probe.ts`,
      `
const args = Bun.argv.slice(2);
const report = args.find(arg => arg.startsWith("--outputFile.json=")).split("=")[1];
const bad = await Bun.file("../../../../pr-4.txt").exists();
const tests = args.filter(arg => arg.endsWith(".test.ts"));
const testResults = ${String(incomplete)} ? [] : tests.map(file => ({
  name: process.cwd() + "/" + file,
  status: bad && file.endsWith("inventory.test.ts") ? "failed" : "passed",
}));
await Bun.write(report, JSON.stringify({testResults}));
process.exitCode = testResults.some(t => t.status === "failed") ? 1 : 0;
`,
    );
    commit("inventory fixture");
    // A later member triggers selection. The earlier failing prefix alone
    // does not change an inventory input, but must still run the failing file.
    return train([4, 5, 6], new Map([[6, `${cdk}/src/setup-charts.ts`]]));
  }

  test("probes the failed inventory file even on unrelated prefixes", async () => {
    const sha = await inventoryTrain();
    const lines = captureLogs();
    expect(await runTrainGates(fixture.root, ["--train", sha])).toBe(1);
    expect(parseTrainGatesVerdict(lines.join("\n"))).toEqual({
      version: 1,
      trainSha: sha,
      culprits: [
        {
          pr: 4,
          gate: inventory,
          error: `Vitest failed in ${inventory}`,
          fix: `cd ${cdk} && bun run test src/catalog/catalog-inventory.test.ts`,
        },
      ],
    });
  });

  test("does not attribute an incomplete contract report", async () => {
    const sha = await inventoryTrain(true);
    const lines = captureLogs();
    await expect(runTrainGates(fixture.root, ["--train", sha])).rejects.toThrow(
      "matching result for every contract test",
    );
    expect(parseTrainGatesVerdict(lines.join("\n"))).toBeNull();
  });

  test("cannot blame a member from a redirected test file in the CI checkout", async () => {
    await inventoryTrain();
    const lines = captureLogs();
    const file = path.join(fixture.root, inventory);
    await unlink(file);
    await symlink("../cluster-baseline.test.ts", file);
    await expect(runTrainGates(fixture.root, [])).rejects.toThrow(
      `Expected a regular file for ${inventory}`,
    );
    expect(parseTrainGatesVerdict(lines.join("\n"))).toBeNull();
  });
});

type Run = {
  files: string[];
  named: string[];
  branch: string;
  base: string;
  gates: readonly string[];
};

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
      runs.push({ files, named, branch, base, gates });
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

async function checkSecondMember(sha: string, file: string) {
  const { runs, verdict } = await judge(
    sha,
    (gate, files) => gate === file && files.includes("pr-2.txt"),
  );
  expect(runs.find((run) => run.branch === "main")?.gates).toEqual([file]);
  expect(verdict?.culprits.map(({ pr, gate }) => ({ pr, gate }))).toEqual([
    { pr: 2, gate: file },
  ]);
  return runs;
}

describe("judgeTrain", () => {
  test("runs the gates once and prints no verdict when they pass", async () => {
    const { code, runs, verdict } = await judge(
      await train([1, 2]),
      () => false,
    );
    expect(code).toBe(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.gates).toEqual([...TRAIN_GATES.keys()]);
    expect(verdict).toBeNull();
  });

  test("attributes a broken smoke table across workspace boundaries", async () => {
    const gate = "scripts/checks/service-registration.test.ts";
    const sha = await train(
      [1, 2, 3, 4],
      new Map([
        [3, "ci/scripts/images/smoke-app-in-image.ts"],
        [4, "scripts/ci/test-manifest-coverage.ts"],
      ]),
    );
    const { verdict } = await judge(
      sha,
      (task, files) => task === gate && files.includes("pr-3.txt"),
    );
    expect(verdict?.culprits).toEqual([
      {
        pr: 3,
        gate,
        error: `Vitest failed in ${gate}`,
        fix: "cd scripts && bun --no-install --bun vitest --config ../vitest.config.ts run checks/service-registration.test.ts",
      },
    ]);
  });

  test("attributes both stale exemption failures to one service owner change", async () => {
    const file = "packages/ops-model/services.json";
    const catalog = "packages/ops-model/src/catalog.test.ts";
    const view = "packages/ops-model/src/delivery-catalog/ops-view.test.ts";
    const sha = await train([1, 2, 3], new Map([[2, file]]));
    const { runs, verdict } = await judge(
      sha,
      (gate, files) =>
        (gate === catalog || gate === view) && files.includes("pr-2.txt"),
    );
    expect(runs[0]?.gates).toEqual([
      ...TRAIN_GATES.keys(),
      ...CHART_TESTS,
      catalog,
      view,
    ]);
    expect(verdict?.culprits).toEqual([
      {
        pr: 2,
        gate: catalog,
        error: `Vitest failed in ${catalog}`,
        fix: "cd packages/ops-model && bun run test src/catalog.test.ts",
      },
    ]);
  });

  test("selects from the pinned train diff with embedded newlines, even off HEAD", async () => {
    const sha = await train(
      [1, 2],
      new Map([[1, "images/odd\npath/Dockerfile"]]),
    );
    fixture.git("switch", "--quiet", "main");
    await fixture.put("packages/ops-model/services.json", "{}");
    fixture.commit("different changes on the current branch");
    const { code, runs } = await judge(sha, () => false);
    expect(code).toBe(0);
    expect(runs[0]?.gates).toEqual([
      ...TRAIN_GATES.keys(),
      ...SELECTOR_TESTS,
      String.raw`hadolint:"images/odd\npath/Dockerfile"`,
    ]);
  });

  test("checks Playwright pins for workspaces registered on the train, even off HEAD", async () => {
    const file = "ci/scripts/images/update-ci-image-pin.test.ts";
    await fixture.put(
      "package.json",
      JSON.stringify({ workspaces: ["packages/a"] }),
    );
    fixture.commit("register a");
    const sha = await train([1, 2], new Map([[2, "packages/a/package.json"]]));
    fixture.git("switch", "--quiet", "main");
    await fixture.put("package.json", JSON.stringify({ workspaces: [] }));
    fixture.commit("unregister a on current branch");
    const runs = await checkSecondMember(sha, file);
    expect(runs[0]?.gates).toEqual([...TRAIN_GATES.keys(), file, READER_CHECK]);
  });

  test("ignores nested package fixtures when checking Playwright pins", async () => {
    await fixture.put(
      "package.json",
      JSON.stringify({ workspaces: ["packages/a"] }),
    );
    fixture.commit("register a");
    const sha = await train(
      [1, 2],
      new Map([[1, "packages/a/fixtures/package.json"]]),
    );
    const { runs } = await judge(sha, () => false);
    expect(runs[0]?.gates).toEqual([...TRAIN_GATES.keys()]);
  });

  test.each([
    "scripts/renovate-config.test.ts",
    "ci/scripts/images/application-image-inputs.test.ts",
  ])("attributes %s to the member changing the image recipe", async (file) => {
    const sha = await train(
      [1, 2],
      new Map([[2, "packages/media/Dockerfile"]]),
    );
    await checkSecondMember(sha, file);
  });

  test("attributes a failed runtime fixture to the finance image change", async () => {
    const sha = await train(
      [1, 2],
      new Map([[2, "packages/finance/Dockerfile"]]),
    );
    await checkSecondMember(
      sha,
      "ci/scripts/images/guards/dockerfile-workspace-closure.test.ts",
    );
  });

  test("rechecks the same failing contract on main before naming a member", async () => {
    const sha = await train([1, 2], new Map([[2, "ci/Dockerfile"]]));
    const file = "ci/scripts/selectors/select-image-targets.test.ts";
    const { runs, verdict } = await judge(sha, (gate) => gate === file);
    expect(runs.find((run) => run.branch === "main")?.gates).toEqual([file]);
    expect(verdict?.culprits).toEqual([]);
  });
});

describe("reader selection on a train", () => {
  test("finds a new test read in the pinned train while HEAD has different content", async () => {
    await fixture.put(
      "package.json",
      '{"workspaces":["packages/a","packages/b"]}',
    );
    fixture.commit("register workspaces");
    const file = "packages/a/src/consumer.test.ts";
    const sha = await train(
      [1, 2],
      new Map([[2, file]]),
      'new URL("../../b/x.json",import.meta.url)',
    );
    fixture.git("switch", "--quiet", "main");
    await fixture.put(file, "export {}");
    fixture.commit("unrelated checkout");
    const { runs } = await judge(sha, () => false);
    expect(runs[0]?.gates.filter((gate) => gate === READER_CHECK)).toEqual([
      READER_CHECK,
    ]);
  });

  test("ignores nested fixtures when selecting reader inputs", async () => {
    await fixture.put("package.json", '{"workspaces":["packages/a"]}');
    fixture.commit("register workspace");
    const sha = await train(
      [4, 5],
      new Map([[4, "packages/a/fixture/turbo.jsonc"]]),
    );
    const { runs } = await judge(sha, () => false);
    expect(runs[0]?.gates).not.toContain(READER_CHECK);
  });
});

describe("train attribution", () => {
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
    "check-patched-deps",
    "check-script-migrations",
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

  test("checks the shell manifest on submit", () => {
    expect(ROOT_GATES.get("check-script-migrations")).toContain(
      "scripts/script-migrations.json",
    );
  });

  test.each(["ruff", "check-script-migrations"])(
    "blames nobody when %s already fails on main",
    async (name) => {
      const { code, verdict, lines } = await judge(
        await train([1, 2]),
        (gate) => gate === name,
      );
      expect(code).toBe(1);
      expect(verdict?.culprits).toEqual([]);
      expect(lines.join("\n")).toContain(`${name} also fails on main alone`);
    },
  );
});

describe("gateError", () => {
  test.each([
    [
      "check-script-migrations",
      [
        "//:check-script-migrations: 80 | throw new Error(",
        "//:check-script-migrations: error: Retained shell script allowlist check failed:",
        "//:check-script-migrations: - tracked shell script is missing from manifest: new.sh",
        "//:check-script-migrations: - retained shell script is missing: old.sh",
        "//:check-script-migrations: at checkScriptMigrations (check-script-migrations.ts:80:11)",
      ],
      "- tracked shell script is missing from manifest: new.sh | - retained shell script is missing: old.sh",
    ],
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
