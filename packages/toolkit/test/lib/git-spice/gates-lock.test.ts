import { expect, test } from "vitest";
import path from "node:path";
import { createBaseIo } from "#lib/git-spice/merge.ts";
import { runGatesAlone, runPushGates } from "#lib/git-spice/push-gates.ts";
import {
  initPackageRepo,
  registerTempDirs,
  runGit as git,
} from "./spice-test-harness.ts";

const { makeTempDir } = registerTempDirs();
const POLL_MS = 5;
const noop = () => null;
const nothing = () => Promise.resolve();

/** Gates that run until `finish` is called. */
function gates(pid = process.pid) {
  const { promise, resolve } = Promise.withResolvers<number>();
  let started = false;
  return {
    finish: resolve,
    hasStarted: () => started,
    start: async () => {
      started = true;
      return { pid, exited: promise };
    },
  };
}

test("a second submit waits until the first one's gates end", async () => {
  const directory = await makeTempDir("toolkit-gates-lock-");
  const first = gates();
  const second = gates();
  const log: string[] = [];
  const write = (line: string) => log.push(line);
  const one = runGatesAlone(directory, first.start, write, POLL_MS);
  await expect.poll(first.hasStarted).toBe(true);
  const two = runGatesAlone(directory, second.start, write, POLL_MS);
  await expect.poll(() => log).toHaveLength(1);
  await Bun.sleep(POLL_MS * 10);
  expect(second.hasStarted()).toBe(false);

  first.finish(1);
  expect(await one).toBe(1);
  await expect.poll(second.hasStarted).toBe(true);
  second.finish(0);
  expect(await two).toBe(0);
});

test("gates that fail to start free the lock", async () => {
  const directory = await makeTempDir("toolkit-gates-lock-");
  const broken = runGatesAlone(
    directory,
    async () => {
      throw new Error("no bun");
    },
    noop,
    POLL_MS,
  );
  await expect(broken).rejects.toThrow("no bun");
  const next = gates();
  next.finish(0);
  expect(await runGatesAlone(directory, next.start, noop, POLL_MS)).toBe(0);
});

test("waits for gates that outlived a killed submit", async () => {
  const directory = await makeTempDir("toolkit-gates-lock-");
  const orphan = Bun.spawn(
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true },
  );
  await Bun.write(
    path.join(directory, "running.json"),
    JSON.stringify({ pid: orphan.pid, startedAt: Date.now() }),
  );
  const next = gates();
  const run = runGatesAlone(directory, next.start, noop, POLL_MS);
  await Bun.sleep(POLL_MS * 10);
  expect(next.hasStarted()).toBe(false);
  orphan.kill();
  await orphan.exited;
  await expect.poll(next.hasStarted).toBe(true);
  next.finish(0);
  expect(await run).toBe(0);
});

test.each([
  ["a long-gone run", JSON.stringify({ pid: process.pid, startedAt: 0 })],
  ["a half-written record", '{"pid":'],
])("does not wait for %s", async (_, record) => {
  const directory = await makeTempDir("toolkit-gates-lock-");
  await Bun.write(path.join(directory, "running.json"), record);
  const next = gates();
  next.finish(0);
  expect(await runGatesAlone(directory, next.start, noop, POLL_MS)).toBe(0);
});

/** `feature`, tracked by git-spice on `main`, which can then move ahead. */
async function trackedBranch() {
  const repo = await makeTempDir("toolkit-gates-base-");
  await initPackageRepo(repo, { scripts: { gates: "true" } });
  await git(repo, ["checkout", "--orphan", "state"]);
  await git(repo, ["rm", "-r", "--cached", "--quiet", "."]);
  await Bun.write(
    path.join(repo, "branches", "feature"),
    JSON.stringify({ base: { name: "main" } }),
  );
  await git(repo, ["add", "branches/feature"]);
  await git(repo, ["commit", "-m", "state"]);
  await git(repo, ["update-ref", "refs/spice/data", "HEAD"]);
  await git(repo, ["checkout", "--force", "main"]);
  await git(repo, ["branch", "feature"]);
  return {
    repo,
    moveMain: () => git(repo, ["commit", "--allow-empty", "-m", "newer"]),
  };
}

async function submitFeature(
  repo: string,
  beforeStart: () => Promise<unknown>,
  fullArgs: readonly string[] = [],
) {
  const errors: string[] = [];
  let ran = false;
  const io = createBaseIo({ cwd: repo, stderr: (line) => errors.push(line) });
  const code = await runPushGates(
    io,
    { repoCwd: repo, updateOnly: false, fullArgs },
    ["feature"],
    async (_root, _branch, current) => {
      await beforeStart();
      if (!(await current())) return null;
      ran = true;
      return 0;
    },
  );
  return { code, ran, errors: errors.join("\n") };
}

test("refuses an outdated branch before its gates run", async () => {
  const { repo, moveMain } = await trackedBranch();
  expect(await submitFeature(repo, nothing)).toEqual({
    code: 0,
    ran: true,
    errors: "",
  });
  await moveMain();
  const refused = await submitFeature(repo, nothing);
  expect(refused).toMatchObject({ code: 1, ran: false });
  expect(refused.errors).toContain("feature needs to be restacked onto main");
  expect(await submitFeature(repo, nothing, ["--force"])).toMatchObject({
    code: 0,
    ran: true,
  });
});

test("refuses a branch whose base moved while it waited", async () => {
  const { repo, moveMain } = await trackedBranch();
  expect(await submitFeature(repo, moveMain)).toMatchObject({
    code: 1,
    ran: false,
  });
});
