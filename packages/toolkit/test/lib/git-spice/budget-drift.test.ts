import path from "node:path";
import { expect, test, vi } from "vitest";
import { REPOSITORY } from "#lib/ci/github.ts";
import { budgetProbe, BudgetDriftError } from "#lib/git-spice/budget-drift.ts";
import {
  resolveMembers,
  type LandingPull,
} from "#lib/git-spice/merge-stack.ts";
import {
  initPackageRepo,
  registerTempDirs,
  runGit as git,
  seedSpiceDataRef,
} from "./spice-test-harness.ts";

const { makeTempDir } = registerTempDirs();
const options = { command: "submit", replay: false };
const script = "scripts/checks/system-budgets/drift.ts";
const src = "packages/demo/src";
const signal = new AbortController().signal;
const repo = { full_name: REPOSITORY } as const;
const fixture =
  'console.log(JSON.stringify({ workspace:"packages/demo", violations:["exports 402 > 400"] }))';
async function commit(root: string, file: string, text: string) {
  await Bun.write(path.join(root, file), text);
  await git(root, ["add", "--", file]);
  await git(root, ["commit", "-m", "edit"]);
  return git(root, ["rev-parse", "HEAD"]);
}

async function checkout(against = src + "/other.ts", helper = fixture) {
  const root = await makeTempDir("toolkit-drift-");
  await initPackageRepo(root, {});
  await git(root, [
    "remote",
    "add",
    "origin",
    "git@github.com:" + REPOSITORY + ".git",
  ]);
  const fork = await commit(root, script, helper);
  const base = await commit(root, against, "// on main");
  await git(root, ["switch", "-c", "topic", fork]);
  const head = await commit(root, src + "/new.ts", "// on branch");
  await seedSpiceDataRef(
    root,
    { trunk: "main", remote: "origin" },
    {
      topic: {
        base: { name: "main" },
        change: { github: { pr: { number: 23 } } },
      },
    },
    { makeTempDir },
  );
  const pull: LandingPull = {
    number: 23,
    state: "open",
    merged: false,
    draft: false,
    head: { ref: "topic", sha: head, repo },
    base: { ref: "main", sha: base, repo },
  };
  const submit = async (p = pull) =>
    resolveMembers(p.number, false, () => Promise.resolve(p), {
      single: budgetProbe(options, signal, root),
    });
  return { root, pull, submit, fork };
}

test("same-workspace drift rejects only a new submit by the registered owner", async () => {
  const { root, pull, submit } = await checkout();
  await expect(submit()).rejects.toThrow(BudgetDriftError);
  await expect(submit()).rejects.toThrow("exports 402 > 400");
  const members = [{ pr: 23, headSha: pull.head.sha }];
  await expect(submit({ ...pull, draft: true })).resolves.toEqual(members);
  await expect(submit({ ...pull, number: 24 })).resolves.toEqual([
    { ...members[0], pr: 24 },
  ]);
  await expect(
    submit({ ...pull, head: { ...pull.head, ref: "other" } }),
  ).resolves.toEqual(members);
  await expect(
    budgetProbe({ ...options, head: pull.base.sha }, signal, root)?.(pull),
  ).resolves.toBeUndefined();
  await Bun.write(path.join(root, script), fixture + ";throw new Error()");
  await expect(submit()).resolves.toEqual(members);
});

test("an unrelated advance, current base or edits outside the workspace do not trigger the probe", async () => {
  const { root, pull, submit, fork } = await checkout(
    "packages/another/src/new.ts",
  );
  const members = [{ pr: 23, headSha: pull.head.sha }];
  await expect(submit()).resolves.toEqual(members);
  await expect(
    submit({ ...pull, base: { ...pull.base, sha: fork } }),
  ).resolves.toEqual(members);
  const sha = await commit(root, script, fixture + ";");
  await expect(
    submit({ ...pull, head: { ...pull.head, sha } }),
  ).resolves.toEqual([{ pr: 23, headSha: sha }]);
});

test("a supported merge with no violations preserves the pinned head", async () => {
  const { submit, pull } = await checkout(
    undefined,
    fixture.replace('"exports 402 > 400"', ""),
  );
  await expect(submit()).resolves.toEqual([{ pr: 23, headSha: pull.head.sha }]);
});

test("tooling errors are distinct from a proven violation, and cancellation is preserved", async () => {
  const { root, pull, submit } = await checkout(
    undefined,
    'throw new Error("private diagnostic")',
  );
  const log = vi.spyOn(console, "error").mockImplementation(vi.fn());
  try {
    await expect(submit()).resolves.toEqual([
      { pr: 23, headSha: pull.head.sha },
    ]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("preflight unavailable"),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("private diagnostic");
    const stopped = AbortSignal.abort(new Error("Stopped"));
    await expect(budgetProbe(options, stopped, root)?.(pull)).rejects.toThrow(
      "Stopped",
    );
  } finally {
    log.mockRestore();
  }
});

test("recovery, replay, remote overrides and retry bypass local preflight", () => {
  for (const change of [
    { incident: "INC-1" },
    { replay: true },
    { hubUrl: "custom" },
    { command: "retry" },
  ]) {
    expect(budgetProbe({ ...options, ...change }, signal)).toBeUndefined();
  }
});
