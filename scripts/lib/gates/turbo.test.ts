import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyHermeticGitEnv, createTempGitRepo } from "../test-git.ts";
import type { TempGitRepo } from "../test-git.ts";
import { install, runTasks } from "./turbo.ts";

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
  restoreEnv();
  await repo.cleanup();
});

/** Puts a stand-in `turbo` where `bun x --no-install` looks for it. */
async function standIn(script: string): Promise<void> {
  const bin = path.join(repo.directory, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const file = path.join(bin, "turbo");
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

async function head(): Promise<string> {
  const sha = await repo.git(["rev-parse", "HEAD"]);
  return sha.trim();
}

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

test("does not take an earlier run's summary for this one", async () => {
  await standIn("exit 1");
  const runs = path.join(repo.directory, ".turbo", "runs");
  await mkdir(runs, { recursive: true });
  await writeFile(path.join(runs, "old.json"), '{"tasks":[]}');
  await expect(
    runTasks(repo.directory, await head(), ["//#ruff"]),
  ).rejects.toThrow();
});

test("installs from the lockfile and refuses one that is out of date", async () => {
  await install(repo.directory);
  await writeFile(
    path.join(repo.directory, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { missing: "file:./no" } }),
  );
  await expect(install(repo.directory)).rejects.toThrow("Command failed");
});
