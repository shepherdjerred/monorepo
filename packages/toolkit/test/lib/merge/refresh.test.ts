import { expect, test, vi } from "vitest";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { parseMergeOptions, runMerge } from "#commands/merge.ts";
import { refreshDownstack } from "#lib/git-spice/merge-refresh.ts";
import type { SpiceBranchMetadata } from "#lib/git-spice/spice-state.ts";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { MergeClient, waitForMergeWithOptions } from "#lib/merge/client.ts";

const main = "1".repeat(40);
const old = ["2".repeat(40), "3".repeat(40)];
const fresh = ["4".repeat(40), "5".repeat(40)];
const trees = ["6".repeat(40), "7".repeat(40)];
const repo = { full_name: "shepherdjerred/monorepo", id: 8 };
const names = ["first", "second"];
const id = "MB-9";
const attempt = 2;

function declarations(size: number) {
  const members = old
    .slice(0, size)
    .map((headSha, i) => ({ pr: 110 + i, headSha }));
  const now = new Date().toISOString();
  const item: MergeStatus = {
    id,
    attempt,
    revision: 7,
    members,
    mode: size === 1 ? "single" : "atomic",
    state: "needs-action",
    terminal: false,
    needsAction: true,
    reason: "stale",
    prepared: null,
    githubRequestId: null,
    commits: [],
    queuePosition: null,
    createdAt: now,
    updatedAt: now,
  };
  const branches = new Map<string, SpiceBranchMetadata>();
  for (const [i, name] of names.slice(0, size).entries()) {
    branches.set(name, {
      name,
      upstreamBranch: name,
      baseName: names[i - 1] ?? "main",
      prNumber: 110 + i,
      prGqlId: "PR_" + String(i),
      mergedPrs: [],
    });
  }
  return { item, branches };
}

function fixture(size = 2) {
  const { item, branches } = declarations(size);
  const top = size === 1 ? "first" : "second";
  const state = {
    local: old.slice(0, size),
    remote: old.slice(0, size),
    lease: old.slice(0, size),
    dirty: false,
    conflict: false,
    extraChild: false,
    interrupted: false,
    owner: "",
    branch: top,
    localMain: main,
    prBaseSha: main,
    wrongTree: false,
    drift: false,
    origin: "git@github.com:shepherdjerred/monorepo.git",
  };
  const pulls = () =>
    state.remote.map((sha, i) => ({
      number: 110 + i,
      node_id: "PR_" + String(i),
      draft: false,
      auto_merge: null,
      merged: false,
      merged_at: null,
      merge_commit_sha: null,
      state: "open",
      user: { login: "tester" },
      head: { ref: names[i], sha, repo },
      base: {
        ref: names[i - 1] ?? "main",
        sha: state.remote[i - 1] ?? state.prBaseSha,
        repo,
      },
      stack:
        size > 1
          ? {
              number: 80,
              position: i + 1,
              size,
              base: { ref: "main", sha: main },
            }
          : null,
    }));
  const read = vi.fn((path: string) => {
    const rows = pulls();
    if (path.endsWith("/stacks/80"))
      return Promise.resolve({
        number: 80,
        open: true,
        base: { ref: "main" },
        pull_requests: rows,
      });
    if (path.includes("?state=open&base=")) {
      const dependents = rows
        .filter((p) => path.includes("base=" + p.base.ref + "&"))
        .map((p) => ({ number: p.number }));
      if (state.extraChild) dependents.push({ number: 555 });
      return Promise.resolve(dependents);
    }
    const pull = rows.find((p) => pullPath(p.number) === path);
    if (pull === undefined) throw new Error("Unexpected route " + path);
    return Promise.resolve(pull);
  });
  function rev(ref: string) {
    if (ref === "refs/heads/main") return state.localMain;
    if (ref.endsWith("^{tree}"))
      return state.wrongTree
        ? main
        : (trees[fresh.indexOf(ref.slice(0, 40))] ?? "");
    if (ref.endsWith("@{upstream}"))
      return "refs/remotes/origin/" + ref.slice(0, ref.indexOf("@"));
    const index = names.findIndex((n) => ref.endsWith("/" + n));
    return (
      (ref.startsWith("refs/heads/") ? state.local : state.lease)[index] ?? ""
    );
  }
  function command([op, ...args]: string[]) {
    switch (op ?? "") {
      case "show":
        return JSON.stringify({ trunk: "main", remote: "origin" });
      case "symbolic-ref":
        return "refs/heads/" + state.branch;
      case "status":
        return state.dirty ? "?? note" : "";
      case "worktree":
        return "branch refs/heads/" + top + "\0" + state.owner;
      case "remote":
        return state.origin;
      case "ls-tree":
        return [...branches.keys()].map((n) => "branches/" + n + "\0").join("");
      case "ls-remote":
        return [
          main + "\trefs/heads/main",
          ...state.remote.map(
            (hash, i) => hash + "\trefs/heads/" + String(names[i]),
          ),
        ].join("\n");
      case "rev-parse":
        return rev(args[1] ?? "");
      case "merge-base":
        return args[1] === old[0] ? "a".repeat(40) : (args[0] ?? "");
      case "merge-tree":
        return trees[old.indexOf(args[2] ?? "")] ?? "";
      default:
        throw new Error("Unexpected command " + String(op));
    }
  }
  const spice = vi.fn((args: string[]) => {
    if (args[1] === "restack") {
      if (state.conflict) return Promise.resolve(1);
      state.local = fresh.slice(0, size);
      if (state.drift) state.remote[0] = "c".repeat(40);
    } else if (args[1] === "submit") {
      if (!state.interrupted) {
        state.remote = [...state.local];
        state.lease = [...state.local];
      }
    } else throw new Error("Unexpected operation");
    return Promise.resolve(0);
  });
  const io = {
    read,
    git: (...args: string[]) => Promise.resolve(command(args)),
    branches: () => Promise.resolve(branches),
    spice,
    checkAttempt: vi.fn(() => Promise.resolve()),
  };
  return { io, item, state, branches, top };
}

const options = parseMergeOptions("retry", [
  id,
  "--refresh",
  "--expected-attempt",
  "2",
]);
function clientFixture(size = 2) {
  const subject = fixture(size);
  const { item, io } = subject;
  const writes: unknown[] = [];
  const client = new MergeClient("https://hub.example", (_url, request) => {
    if (request.method === "POST") {
      if (typeof request.body !== "string") throw new TypeError("Missing body");
      writes.push(JSON.parse(request.body));
    }
    return Promise.resolve(Response.json(item));
  });
  const runtime = {
    client,
    signal: new AbortController().signal,
    members: vi.fn(() => Promise.resolve([])),
    refresh: vi.fn(
      (
        submission: MergeStatus,
        _signal: AbortSignal,
        checkAttempt: () => Promise<void>,
      ) => refreshDownstack(submission, { ...io, checkAttempt }),
    ),
  };
  return { ...subject, writes, runtime };
}

test.each([1, 2])(
  "scoped retry restacks and submits %i member(s) then pins exact readback",
  async (size) => {
    const { io, writes, runtime, top } = clientFixture(size);
    await runMerge(options, runtime);
    const flags = ["--branch", top, "--no-prompt"];
    expect(io.spice.mock.calls).toEqual([
      [["downstack", "restack", ...flags]],
      [
        [
          "downstack",
          "submit",
          ...flags,
          "--update-only",
          "--no-web",
          "--nav-comment=false",
        ],
      ],
    ]);
    expect(runtime.members).not.toHaveBeenCalled();
    expect(writes).toEqual([
      {
        expectedAttempt: 2,
        requestId: options.requestId,
        members: fresh
          .slice(0, size)
          .map((headSha, i) => ({ pr: 110 + i, headSha })),
      },
    ]);
  },
);

test("only a pinned retry of this failed operator attempt may restack", async () => {
  for (const op of ["status", "wait", "submit", "cancel", "list"]) {
    expect(() =>
      parseMergeOptions(op, [id, "--refresh", "--expected-attempt", "2"]),
    ).toThrow();
  }
  expect(() => parseMergeOptions("retry", [id, "--refresh"])).toThrow();
  const { runtime, item, io, writes } = clientFixture();
  await expect(
    runMerge({ ...options, expectedAttempt: 1, replay: true }, runtime),
  ).rejects.toThrow("attempt");
  for (const status of [
    { state: "unknown" },
    { state: "queued" },
    { producer: "scout-tips" },
  ]) {
    Object.assign(item, status);
    await expect(runMerge(options, runtime)).rejects.toThrow("operator");
    item.state = "needs-action";
  }
  expect(io.spice).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});

test("refuses dirty worktrees, forks, unsubmitted heads, stale leases, extras and changed identities", async () => {
  for (const setup of [
    { dirty: true },
    { origin: "git@github.com:elsewhere/repo.git" },
    { owner: "branch refs/heads/first\0" },
    { branch: "first" },
    { local: [main, old[1]] },
    { localMain: "stale" },
    { lease: [main, old[1]] },
    { remote: [main, old[1]] },
    { extraChild: true },
  ]) {
    const { state, io, item } = fixture();
    Object.assign(state, setup);
    await expect(refreshDownstack(item, io)).rejects.toThrow();
    expect(io.spice).not.toHaveBeenCalled();
  }
  for (const change of [
    { baseName: "other" },
    { prNumber: 777 },
    { prGqlId: "wrong" },
    { upstreamBranch: "other" },
    { name: "sibling", baseName: "first" },
  ]) {
    const { branches, io, item } = fixture();
    const entry = branches.get("first");
    if (entry === undefined) throw new Error("Missing fixture branch");
    branches.set(change.name ?? "first", { ...entry, ...change });
    await expect(refreshDownstack(item, io)).rejects.toThrow(/git-spice/iu);
    expect(io.spice).not.toHaveBeenCalled();
  }
});

test("stop on conflict, mismatched trees, changed remote, lost attempt or partial submission", async () => {
  for (const setup of [
    { conflict: true },
    { wrongTree: true },
    { drift: true },
    { interrupted: true },
  ]) {
    const { state, io, runtime, writes } = clientFixture();
    Object.assign(state, setup);
    await expect(runMerge(options, runtime)).rejects.toThrow();
    expect(io.spice).toHaveBeenCalledTimes(state.interrupted ? 2 : 1);
    expect(writes).toEqual([]);
  }
  const { io, runtime, writes, item } = clientFixture();
  vi.spyOn(runtime.client, "status")
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(item)
    .mockResolvedValue({ ...item, revision: item.revision + 1 });
  await expect(runMerge(options, runtime)).rejects.toThrow(
    "changed during refresh",
  );
  expect(io.spice).toHaveBeenCalledTimes(1);
  expect(writes).toEqual([]);
});

test("refresh succeeds when GitHub PR cached base.sha lags behind origin/main (AI-2010)", async () => {
  const { io, item, state } = fixture(1);
  state.prBaseSha = "9".repeat(40);
  const updated = await refreshDownstack(item, io);
  expect(updated).toEqual([{ pr: 110, headSha: fresh[0] }]);
});

test("waitForMerge survives >5 transient 502 responses during Hub rolling restarts (AI-2009)", async () => {
  const { item } = declarations(1);
  const terminal: MergeStatus = {
    ...item,
    state: "merged",
    terminal: true,
    needsAction: false,
    reason: null,
  };
  let calls = 0;
  const client = new MergeClient("https://hub.example", () => {
    calls++;
    if (calls <= 8)
      return Promise.resolve(new Response("bad gateway", { status: 502 }));
    return Promise.resolve(Response.json(terminal));
  });
  const result = await waitForMergeWithOptions({
    client,
    id,
    after: 0,
    signal: new AbortController().signal,
    backoffMs: () => 0,
  });
  expect(result.state).toBe("merged");
  expect(calls).toBe(9);
});
