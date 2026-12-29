import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as runner from "../run.ts";
import { scopedKnipTask } from "./knip.ts";
import { applyHermeticGitEnv, createTempGitRepo } from "../test-git.ts";
import type { TempGitRepo } from "../test-git.ts";
import { CHART_TESTS, SELECTOR_TESTS } from "./contract-tests.ts";
import { fileLintTasks } from "./file-lint.ts";
import { install, prismaTasks, READER_CHECK, runTasks } from "./turbo.ts";

let repo: TempGitRepo;
let restoreEnv: () => void;

beforeEach(async () => {
  repo = await createTempGitRepo("gates-turbo-");
  restoreEnv = applyHermeticGitEnv(repo.directory);
  await writeFile(
    path.join(repo.directory, "package.json"),
    JSON.stringify({ name: "fixture", private: true }),
  );
  await writeFile(path.join(repo.directory, ".gitignore"), "node_modules\n");
  await repo.git(["add", "--all"]);
  await repo.git(["commit", "--quiet", "-m", "base"]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  restoreEnv();
  await repo.cleanup();
});

/** Puts a stand-in executable in the scratch package's bin directory. */
async function standIn(script: string, tool = "turbo"): Promise<void> {
  const bin = path.join(repo.directory, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const file = path.join(bin, tool);
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

async function head(): Promise<string> {
  const sha = await repo.git(["rev-parse", "HEAD"]);
  return sha.trim();
}

test("does not invoke a linter for excluded or deleted files", async () => {
  const run = vi.spyOn(runner, "runAllowExit");
  const tasks = fileLintTasks([
    "Dockerfile.dockerignore",
    "sandbox/Dockerfile",
    ".gitignore",
    "gone.sh",
  ]);
  expect(tasks).toEqual(['shellcheck:"gone.sh"']);
  expect(await runTasks(repo.directory, await head(), tasks)).toEqual([]);
  expect(run).not.toHaveBeenCalled();
});

test.each([
  ["bad.sh", 1, "[]"],
  ["bad.sh", 1, "not a report"],
  ["bad.sh", 2, '[{"code":2336,"line":1,"file":"bad.sh"}]'],
  ["bad.sh", 1, '[{"code":2336,"line":1,"file":"other.sh"}]'],
  ["bad.sh", 1, '[{"code":"DL3002","line":1,"file":"bad.sh"}]'],
  ["Dockerfile", 1, '[{"code":"unknown","line":1,"file":"Dockerfile"}]'],
] as const)(
  "does not blame a PR for a linter error on %s %i %s",
  async (file, exitCode, stdout) => {
    await writeFile(path.join(repo.directory, file), "fixture\n");
    await repo.git(["add", "--", file]);
    const lint = vi.spyOn(runner, "runAllowExit").mockResolvedValue({
      exitCode,
      stdout,
      stderr: "",
    });
    await expect(
      runTasks(repo.directory, await head(), fileLintTasks([file])),
    ).rejects.toThrow();
    expect(lint).toHaveBeenCalledTimes(1);
    expect(lint).toHaveBeenCalledWith(
      [
        ...(file === "bad.sh"
          ? ["shellcheck"]
          : ["hadolint", "--config", ".hadolint.yaml"]),
        "--format=json",
        "--",
        file,
      ],
      expect.objectContaining({ cwd: repo.directory }),
    );
  },
);

test("reports the failed tasks and judges like a Merge Train", async () => {
  await standIn(`mkdir -p .turbo/runs
printf '%s\\n' "$@" > args.txt
printf '%s %s %s' "$CI_PIPELINE_EVENT" "$CI_CHANGED_BASE" "\${#CI_ROOT_CHECK_INPUTS_SHA256}" > env.txt
echo '{"tasks":[{"taskId":"//#ruff","execution":{"exitCode":0}},{"taskId":"a#lint","execution":{"exitCode":1}}]}' > .turbo/runs/run.json
exit 1`);
  const base = await head();

  const failed = await runTasks(repo.directory, base, ["//#ruff", "a#lint"]);

  expect(failed).toEqual(["a#lint"]);
  const read = (file: string) =>
    Bun.file(path.join(repo.directory, file)).text();
  const args = await read("args.txt");
  expect(args.split("\n")).toEqual(
    expect.arrayContaining(["run", "//#ruff", "a#lint", "--continue"]),
  );
  expect(await read("env.txt")).toBe(`push ${base} 64`);
});

test.each([false, true])(
  "runs the reader check outside Turbo with the selected base (other gates: %s)",
  async (otherGates) => {
    const script = path.join(repo.directory, READER_CHECK);
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(
      script,
      `import { appendFile } from "node:fs/promises";
await appendFile("base.txt", Bun.env["CI_CHANGED_BASE"]);
console.error("check-undeclared-readers: FAIL (1). To fix a read, declare it.");
process.exit(1);`,
    );
    if (otherGates) {
      await standIn(`mkdir -p .turbo/runs
printf '%s\\n' "$@" > args.txt
echo '{"tasks":[{"taskId":"//#ruff","execution":{"exitCode":0}}]}' > .turbo/runs/run.json`);
    }
    const base = await head();
    const tasks = otherGates ? ["//#ruff", READER_CHECK] : [READER_CHECK];
    const failed = await runTasks(repo.directory, base, tasks);
    expect(failed).toEqual([READER_CHECK]);
    if (otherGates) {
      const args = await Bun.file(path.join(repo.directory, "args.txt")).text();
      expect(args).not.toContain(READER_CHECK);
    }
    expect(await Bun.file(path.join(repo.directory, "base.txt")).text()).toBe(
      base,
    );
  },
);

test("does not attribute an unexplained reader exit to the PR", async () => {
  const script = path.join(repo.directory, READER_CHECK);
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, "process.exit(1);");
  await expect(
    runTasks(repo.directory, await head(), [READER_CHECK]),
  ).rejects.toThrow("Reader check exited 1 without a confirmed reader failure");
});

const issue = (file: string) => ({ file, files: [{ name: file }] });

test("one Knip scan attributes only unsuppressed findings on selected files", async () => {
  const directory = "packages/a";
  const dropped = { directory, file: directory + "/dropped.ts" };
  const kept = { directory, file: directory + "/kept.ts" };
  const run = vi.spyOn(runner, "runAllowExit").mockResolvedValue({
    exitCode: 1,
    stdout: JSON.stringify({
      issues: [issue(dropped.file), issue("packages/b/dropped.ts")],
      suppressed: [issue(kept.file)],
    }),
    stderr: "",
  });
  const tasks = [scopedKnipTask(kept), scopedKnipTask(dropped)];
  expect(await runTasks(repo.directory, await head(), tasks)).toEqual([
    scopedKnipTask(dropped),
  ]);
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0]?.[0]).toEqual([
    process.execPath,
    "x",
    "--no-install",
    "knip",
    "--workspace",
    "./packages/a",
    "--include",
    "files",
    "--no-config-hints",
    "--reporter",
    "json",
  ]);
});

test.each([
  [1, "not JSON"],
  [2, '{"issues":[]}'],
  [1, '{"issues":[]}'],
  [1, '{"issues":[{"file":"packages/a/file.ts","files":[]}]}'],
] as const)(
  "rejects an invalid Knip report (%s, %s)",
  async (exitCode, stdout) => {
    vi.spyOn(runner, "runAllowExit").mockResolvedValue({
      exitCode,
      stdout,
      stderr: "",
    });
    const task = scopedKnipTask({
      directory: "packages/a",
      file: "packages/a/file.ts",
    });
    await expect(
      runTasks(repo.directory, await head(), [task]),
    ).rejects.toThrow();
  },
);

test("matches only reported new dependencies in the right workspace", async () => {
  const tasks = [
    'knip-dependency:{"directory":"packages/a","name":"@sentry/browser"}',
    'knip-dependency:{"directory":"packages/a","name":"@sentry/bun"}',
    'knip-dependency:{"directory":"packages/b","name":"tool"}',
  ];
  const media = {
    file: "packages/a/package.json",
    dependencies: [{ name: "@sentry/browser" }, { name: "older" }],
    devDependencies: [{ name: "tool" }],
  };
  const run = vi.spyOn(runner, "runAllowExit").mockResolvedValue({
    exitCode: 1,
    stdout: JSON.stringify({
      issues: [
        media,
        {
          file: "packages/b/package.json",
          dependencies: [{ name: "@sentry/bun" }],
          devDependencies: [{ name: "tool" }],
        },
      ],
      suppressed: [{ ...media, dependencies: [{ name: "@sentry/bun" }] }],
    }),
    stderr: "",
  });
  expect(await runTasks(repo.directory, await head(), tasks)).toEqual([
    tasks[0],
    tasks[2],
  ]);
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0]?.[0]).toEqual([
    process.execPath,
    "x",
    "--no-install",
    "knip",
    "--workspace",
    "./packages/a",
    "--workspace",
    "./packages/b",
    "--include",
    "dependencies,devDependencies",
    "--no-config-hints",
    "--reporter",
    "json",
  ]);
  run.mockResolvedValue({ exitCode: 0, stdout: '{"issues":[]}', stderr: "" });
  expect(await runTasks(repo.directory, await head(), tasks)).toEqual([]);
});

test.each([
  [
    1,
    '{"issues":[{"file":"packages/a/package.json","dependencies":[{}],"devDependencies":[]}]}',
  ],
  [
    1,
    '{"issues":[{"file":"packages/a/package.json","dependencies":[],"devDependencies":[]}]}',
  ],
  [
    0,
    '{"issues":[{"file":"packages/a/package.json","dependencies":[{"name":"pkg"}],"devDependencies":[]}]}',
  ],
  [2, '{"issues":[]}'],
] as const)(
  "rejects a broken dependency scan (%s, %s)",
  async (exitCode, stdout) => {
    vi.spyOn(runner, "runAllowExit").mockResolvedValue({
      exitCode,
      stdout,
      stderr: "",
    });
    const task = 'knip-dependency:{"directory":"packages/a","name":"pkg"}';
    await expect(
      runTasks(repo.directory, await head(), [task]),
    ).rejects.toThrow();
  },
);

test("checks only the new workspaces in one local Knip call outside Turbo", async () => {
  await standIn(
    `printf '%s\\n' "$@" >> knip.txt
exit 1`,
    "knip",
  );
  const tasks = ['knip:["packages/a","packages/b"]'];
  expect(await runTasks(repo.directory, await head(), tasks)).toEqual(tasks);
  const args = await Bun.file(path.join(repo.directory, "knip.txt")).text();
  expect(args.trim().split("\n")).toEqual([
    "--workspace",
    "./packages/a",
    "--workspace",
    "./packages/b",
    "--include",
    "files,dependencies,devDependencies,subpaths",
    "--no-config-hints",
  ]);
});

test.each(["packages/*", "packages/../other", "."])(
  "rejects broad or relative Knip selectors like %s",
  async (selector) => {
    await expect(
      runTasks(repo.directory, await head(), [
        "knip:" + JSON.stringify([selector]),
      ]),
    ).rejects.toThrow(/literal workspace directory/u);
  },
);

test("does not take an earlier run's summary for this one", async () => {
  await standIn("exit 1");
  const runs = path.join(repo.directory, ".turbo", "runs");
  await mkdir(runs, { recursive: true });
  await writeFile(path.join(runs, "old.json"), '{"tasks":[]}');
  await expect(
    runTasks(repo.directory, await head(), ["//#ruff"]),
  ).rejects.toThrow();
});

test("checks only changed tracked schemas and compares each failure independently", async () => {
  const added = "-new #1.prisma";
  const existing = "old.prisma";
  const sandbox = "sandbox/skip.prisma";
  await mkdir(path.join(repo.directory, "sandbox"));
  for (const file of [added, existing, sandbox, "unchanged.prisma"]) {
    await writeFile(path.join(repo.directory, file), "");
  }
  await repo.git(["add", "--all"]);
  await standIn(
    `printf '%s\\n' "$@" >> checked
exit 1`,
    "prisma",
  );
  const tasks = await prismaTasks(repo.directory, [
    existing,
    added,
    sandbox,
    "deleted.prisma",
    "../outside.prisma",
  ]);
  expect(tasks).toEqual(['prisma:"-new #1.prisma"', 'prisma:"old.prisma"']);
  const base = await head();
  expect(await runTasks(repo.directory, base, tasks)).toEqual(tasks);
  const checked = await Bun.file(path.join(repo.directory, "checked")).text();
  const args = checked.trimEnd().split("\n");
  expect(args.filter((arg) => arg.endsWith(".prisma")).toSorted()).toEqual([
    "./-new #1.prisma",
    "./-new #1.prisma",
    "./old.prisma",
    "./old.prisma",
  ]);
  expect(args.filter((arg) => arg === "format")).toHaveLength(2);
  expect(args.filter((arg) => arg === "--check")).toHaveLength(2);
  expect(args.filter((arg) => arg === "validate")).toHaveLength(2);

  // Simulate the second pass on main, where the new schema is absent.
  await repo.git(["rm", "--cached", "--", added]);
  expect(await runTasks(repo.directory, base, tasks)).toEqual([
    'prisma:"old.prisma"',
  ]);
});

test("refuses a tracked symlink before spawning Prisma", async () => {
  const file = "link.prisma";
  await symlink("package.json", path.join(repo.directory, file));
  await repo.git(["add", "--", file]);
  const tasks = await prismaTasks(repo.directory, [file]);
  await expect(runTasks(repo.directory, await head(), tasks)).rejects.toThrow(
    "Expected a regular file",
  );
});

test("runs both selector contracts in scripts and identifies one failing file", async () => {
  const direct = "ci/scripts/selectors/select-image-targets.test.ts";
  const docker =
    "ci/scripts/selectors/select-image-targets-dockerfiles.test.ts";
  const files = [direct, docker];
  await mkdir(path.join(repo.directory, "scripts"));
  await mkdir(path.join(repo.directory, "ci/scripts/selectors"), {
    recursive: true,
  });
  for (const file of files)
    await writeFile(path.join(repo.directory, file), "");
  await standIn(
    `printf '%s\\n' "$@" >> selector-args
for arg in "$@"; do
  case "$arg" in
    --outputFile.json=*) report="\${arg#*=}" ;;
  esac
done
root="$(cd .. && pwd -P)"
if [ -f clean ]; then
  printf '{"testResults":[{"name":"%s/${docker}","status":"passed"}]}' "$root" > "$report"
  exit 0
fi
printf '{"testResults":[{"name":"%s/${docker}","status":"failed"},{"name":"%s/${direct}","status":"passed"}]}' "$root" "$root" > "$report"
exit 1`,
    "vitest",
  );
  const base = await head();
  expect(await runTasks(repo.directory, base, files)).toEqual([docker]);
  const args = await Bun.file(
    path.join(repo.directory, "scripts/selector-args"),
  ).text();
  expect(args.split("\n").slice(0, 5)).toEqual([
    "--config",
    "../vitest.config.ts",
    "run",
    ...files.map((file) => `../${file}`),
  ]);
  expect(args.match(/--outputFile\.json=/gu)).toHaveLength(1);
  await expect(runTasks(repo.directory, base, [direct])).rejects.toThrow(
    "Unexpected Vitest result",
  );
  await writeFile(path.join(repo.directory, "scripts/clean"), "");
  expect(await runTasks(repo.directory, base, [docker])).toEqual([]);
  await expect(runTasks(repo.directory, base, files)).rejects.toThrow(
    "matching result for every contract test",
  );
});

test("runs only the failing inventory file on the pinned main checkout", async () => {
  const dir = path.join(repo.directory, "packages/homelab/src/cdk8s");
  const file = "src/catalog/catalog-inventory.test.ts";
  await mkdir(path.join(dir, "src/catalog"), { recursive: true });
  await writeFile(path.join(dir, file), "");
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({
      scripts: { test: "bun ./probe.ts" },
    }),
  );
  await writeFile(
    path.join(dir, "probe.ts"),
    `
    const [file, ...args] = Bun.argv.slice(2);
    const report = args.find(a => a.startsWith("--outputFile.json=")).split("=")[1];
    await Bun.write("args.json", JSON.stringify([file, Bun.env.CI, Bun.env.CI_CHANGED_BASE]));
    await Bun.write(report, JSON.stringify({testResults: [
      { name: process.cwd() + "/" + file, status: "passed" }
    ]}));
  `,
  );
  const base = await head();
  const target = "packages/homelab/src/cdk8s/" + file;
  expect(CHART_TESTS.has(target)).toBe(true);
  expect(await runTasks(repo.directory, base, [target])).toEqual([]);
  expect(await Bun.file(path.join(dir, "args.json")).json()).toEqual([
    file,
    "true",
    base,
  ]);
});

test("a deleted selector contract cannot silently pass", async () => {
  await expect(
    runTasks(repo.directory, await head(), [...SELECTOR_TESTS]),
  ).rejects.toThrow("ENOENT");
});

test("installs from the lockfile and refuses one that is out of date", async () => {
  await install(repo.directory);
  await writeFile(
    path.join(repo.directory, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { missing: "file:./no" } }),
  );
  await expect(install(repo.directory)).rejects.toThrow("Command failed");
});
