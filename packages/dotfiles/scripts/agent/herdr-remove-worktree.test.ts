import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  parseRemoveRequest,
  removeWorktree,
  runRemoval,
  type RemoveRequest,
} from "../../bin/herdr_worktree/remove.ts";

const NOW = new Date("2026-12-25T20:00:00Z");
let dir = "";
let request: RemoveRequest;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      "-C",
      cwd,
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(err);
  return out;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "herdr-remove-"));
  const main = path.join(dir, "main");
  const top = path.join(dir, "feature");
  await git(dir, "init", "-q", "main");
  await git(main, "commit", "-q", "--allow-empty", "-m", "start");
  await git(main, "worktree", "add", "-q", "-b", "feature", top);
  request = {
    action: "remove",
    machine: null,
    repo: "main",
    repoMain: main,
    repoTop: top,
    title: "Feature",
    force: false,
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function removal(asked: RemoveRequest) {
  const rows: Record<string, unknown>[] = [];
  let cleared = 0;
  const error = await runRemoval(asked, {
    publish: (row) => {
      rows.push(row);
      return Promise.resolve();
    },
    clear: () => {
      cleared += 1;
      return Promise.resolve();
    },
    remove: (r) => removeWorktree(r, "hc"),
    pid: 42,
    now: () => NOW,
  });
  return { rows, cleared, error };
}

test("a removal shows its row, deletes the folder, and keeps the branch", async () => {
  const { rows, cleared, error } = await removal(request);
  expect(error).toBeNull();
  expect(cleared).toBe(1);
  expect(rows).toEqual([
    {
      pid: 42,
      machine: null,
      repo: "main",
      step: "remove",
      title: "Feature",
      branch: null,
      path: request.repoTop,
    },
  ]);
  expect(await readdir(dir)).toEqual(["main"]);
  expect(await git(request.repoMain, "branch", "--list", "feature")).toContain(
    "feature",
  );
});

test("changes the dialog did not warn about stop the removal and stay on the row", async () => {
  await Bun.write(path.join(request.repoTop, "new.txt"), "unsaved");
  const { rows, cleared, error } = await removal({
    ...request,
    retryId: "row-1",
  });
  expect(error).toContain("modified or untracked files");
  expect(cleared).toBe(0);
  expect(rows.at(-1)).toEqual({
    status: "failed",
    failedAt: NOW.toISOString(),
    error,
    machine: null,
    repo: "main",
    step: "remove",
    title: "Feature",
    branch: null,
    path: request.repoTop,
    request,
  });
  expect(await Bun.file(path.join(request.repoTop, "new.txt")).text()).toBe(
    "unsaved",
  );
  const forced = await removal({ ...request, force: true });
  expect(forced.error).toBeNull();
});

const parse = (body: unknown) => parseRemoveRequest(JSON.stringify(body));

test("only a remove request is a removal, and a malformed one is refused", () => {
  expect(parse({ message: "Fix it" })).toBeNull();
  expect(parse(request)).toEqual(request);
  expect(parse({ ...request, machine: "desktop", retryId: "row-1" })).toEqual({
    ...request,
    machine: "desktop",
    retryId: "row-1",
  });
  expect(() => parse({ ...request, action: "purge" })).toThrow("purge");
  expect(() => parse({ ...request, force: undefined })).toThrow("force");
  expect(() => parse({ ...request, repoTop: "" })).toThrow("repoTop");
  expect(() => parse({ ...request, retryId: "../x" })).toThrow("retryId");
});
