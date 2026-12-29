import { expect, test, vi } from "vitest";
import { checkMergeRoute } from "#lib/git-spice/run.ts";
import { runMergeWork, workerAdapter } from "#lib/merge/adapter.ts";
import { commitPath, comparisonPath } from "#lib/merge/preflight.ts";
import {
  pullPath,
  resolveMembers,
  validateSpiceStack,
} from "#lib/git-spice/merge-stack.ts";
import { CI_BASE, CI_HEAD } from "#test/lib/ci/fixtures.ts";
import {
  candidate,
  landed,
  FIRST,
  LAST,
  TOP,
  TREE,
  UUID,
  pending,
} from "./fixtures.ts";

test("prepare freezes main and tree without issuing a request", async () => {
  const { io, work } = candidate();
  const prepared = work.prepared;
  const result = await runMergeWork(
    { ...work, kind: "prepare", prepared: null },
    io,
  );
  expect(result).toMatchObject({ kind: "ready", prepared });
  expect(io.put).not.toHaveBeenCalled();
});

test("only definitive producer ownership failures release the reservation", async () => {
  const { io, work, bottom, routes } = candidate();
  const granted = { ...io, producerLogin: "publisher[bot]" };
  work.producer = "ci-image-pin";
  const bot = {
    ...bottom,
    user: { type: "Bot", login: granted.producerLogin },
    draft: false,
    auto_merge: null,
    head: { ...bottom.head, ref: "chore/ci-base-pin-pending" },
  };
  routes.set(pullPath(99), bot);
  expect(
    await runMergeWork({ ...work, kind: "prepare", prepared: null }, granted),
  ).toMatchObject({ kind: "ready" });
  routes.set(pullPath(99), {
    ...bot,
    head: { ...bot.head, ref: "chore/scout-queue-windows" },
  });
  expect(await runMergeWork(work, granted)).toMatchObject({
    kind: "unauthorized",
  });
  routes.set(pullPath(99), { number: 99 });
  expect(await runMergeWork(work, granted)).toMatchObject({
    kind: "needs-action",
  });
  io.read.mockRejectedValueOnce(new Error("network disconnected"));
  expect(await runMergeWork(work, granted)).toMatchObject({ kind: "pending" });
  expect(io.put).not.toHaveBeenCalled();
});

test("only native open members in git-spice order, without historical closed rows", async () => {
  const { io, work } = candidate(true);
  const branches = new Map([
    ["one", { name: "one", prNumber: 99, mergedPrs: [], baseName: "main" }],
    ["two", { name: "two", prNumber: 100, mergedPrs: [], baseName: "one" }],
  ]);
  const result = await resolveMembers(100, true, io.read, {
    stack: (native) => {
      validateSpiceStack(native, branches);
      expect(() => validateSpiceStack(native, new Map())).toThrow("differs");
      return Promise.resolve();
    },
    single: () => Promise.reject(new Error("Inspected a stack as a single PR")),
  });
  expect(result).toEqual(work.members);
  await expect(resolveMembers(99, true, io.read)).rejects.toThrow("top");
  await expect(resolveMembers(99, false, io.read)).rejects.toThrow("single");
});

test("whole stack dispatch targets only the top with squash and omits bypass_rules for stacked PRs", async () => {
  const { io, work } = candidate(true);
  expect(await runMergeWork(work, io)).toEqual({
    kind: "submitted",
    githubRequestId: UUID,
  });
  expect(io.put.mock.calls).toEqual([
    [
      `${pullPath(100)}/merge-async`,
      JSON.stringify({
        sha: TOP,
        merge_method: "squash",
        merge_action: "direct_merge",
      }),
    ],
  ]);
});

test("dispatch requires the exact previously prepared base, tree and stack ID", async () => {
  const { io, work } = candidate(true);
  for (const prepared of [
    null,
    { baseSha: TOP, treeSha: TREE, stackNumber: 12 },
    { baseSha: CI_BASE, treeSha: TOP, stackNumber: 12 },
    { baseSha: CI_BASE, treeSha: TREE, stackNumber: 24 },
  ]) {
    expect(await runMergeWork({ ...work, prepared }, io)).toMatchObject({
      kind: "needs-action",
    });
  }
  expect(io.put).not.toHaveBeenCalled();
});

test("rechecks fresh heads, current main, trunk policy, diff parent and top pipeline receipt", async () => {
  for (const mutate of [
    ({ first }: ReturnType<typeof candidate>) => {
      first.pr.head.sha = TOP;
    },
    ({ first }: ReturnType<typeof candidate>) => {
      first.githubFresh = false;
    },
    ({ second }: ReturnType<typeof candidate>) => {
      second.pr.base = { sha: CI_BASE, ref: "main" };
    },
    ({ first }: ReturnType<typeof candidate>) => {
      first.pr.draft = true;
    },
    ({ second }: ReturnType<typeof candidate>) => {
      second.rules.checks.pop();
    },
    ({ second }: ReturnType<typeof candidate>) => {
      second.pipeline?.workflows.pop();
    },
    ({ second }: ReturnType<typeof candidate>) => {
      second.checks.pop();
    },
    ({ io }: ReturnType<typeof candidate>) => {
      io.main.mockResolvedValueOnce(CI_BASE).mockResolvedValueOnce(LAST);
    },
    ({ native }: ReturnType<typeof candidate>) => {
      native.pull_requests.reverse();
    },
    ({ top }: ReturnType<typeof candidate>) => {
      top.base = { ...top.base, sha: CI_BASE };
    },
  ]) {
    const fixture = candidate(true);
    mutate(fixture);
    const result = await runMergeWork(fixture.work, fixture.io);
    expect(["pending", "needs-action"]).toContain(result.kind);
    expect(fixture.io.put).not.toHaveBeenCalled();
  }
});

test("stale singles explain requalification against the new main", async () => {
  const { io, work, routes } = candidate();
  routes.set(comparisonPath(CI_BASE, CI_HEAD), {
    status: "diverged",
    base_commit: { sha: CI_BASE },
    merge_base_commit: { sha: LAST },
  });
  const result = await runMergeWork(work, io);
  expect(result).toMatchObject({
    kind: "needs-action",
    affectedPr: 99,
    reason: expect.stringContaining("toolkit merge retry MB-5"),
  });
  expect(io.put).not.toHaveBeenCalled();
});

test("red main requires explicit recovery scoped by Hub to this PR, head and current base", async () => {
  const { io, work, first } = candidate();
  first.main.state = "red";
  const grant = {
    incidentId: "INC-1",
    pr: 99,
    headSha: CI_HEAD,
    baseSha: CI_BASE,
  };
  for (const recovery of [
    undefined,
    { ...grant, pr: 98 },
    { ...grant, baseSha: null },
    { ...grant, headSha: LAST },
  ]) {
    expect(await runMergeWork({ ...work, recovery }, io)).toMatchObject({
      kind: "pending",
    });
  }
  expect(io.put).not.toHaveBeenCalled();
  expect(await runMergeWork({ ...work, recovery: grant }, io)).toMatchObject({
    kind: "submitted",
  });
});

test("no desktop, general-purpose or user token fallback in a worker", () => {
  const { work } = candidate();
  expect(() => workerAdapter(work, { GH_TOKEN: "other" })).toThrow(
    "App installation",
  );
  expect(() => workerAdapter(work, { MERGE_GH_TOKEN: "personal" })).toThrow(
    "App installation",
  );
});

test("provider receipts must prove the requested operation even after conflict", async () => {
  const { io, work } = candidate();
  for (const [status, body, kind] of [
    [400, {}, "needs-action"],
    [403, {}, "needs-action"],
    [404, {}, "needs-action"],
    [422, {}, "needs-action"],
    [409, pending(CI_HEAD), "submitted"],
    [409, pending(TOP), "unknown"],
    [409, {}, "unknown"],
    [408, {}, "unknown"],
    [429, {}, "unknown"],
    [200, { status: "enqueued" }, "unknown"],
    [202, {}, "unknown"],
    [502, {}, "unknown"],
  ] as const) {
    io.put.mockResolvedValueOnce(Response.json(body, { status }));
    expect(await runMergeWork(work, io)).toMatchObject({ kind });
  }
});

test("a known receipt uses GET only and a missing receipt cannot release an open PR", async () => {
  const { work, bottom } = candidate();
  const claim = { ...work, kind: "reconcile" as const, githubRequestId: UUID };
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "GET") throw new Error("Unexpected mutation");
    if (url.endsWith(pullPath(99))) return Response.json(bottom);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  try {
    const adapter = workerAdapter(claim, { MERGE_GH_TOKEN: "ghs_fixture" });
    expect(await runMergeWork(claim, adapter)).toMatchObject({
      kind: "unknown",
    });
    expect(() => adapter.put(pullPath(99) + "/merge-async", "{}")).toThrow(
      "requires a dispatch",
    );
    expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual(
      [
        [`https://api.github.com${pullPath(99)}/merge-async/${UUID}`, "GET"],
        [`https://api.github.com${pullPath(99)}`, "GET"],
      ],
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("unknown write never repeats and can be proven after the receipt expires", async () => {
  const { io, work } = candidate(true);
  io.put.mockRejectedValue(new Error("connection lost"));
  expect(await runMergeWork(work, io)).toMatchObject({ kind: "unknown" });
  expect(await runMergeWork({ ...work, kind: "reconcile" }, io)).toMatchObject({
    kind: "unknown",
  });
  expect(io.put).toHaveBeenCalledTimes(1);
  const after = landed();
  const result = await runMergeWork(
    { ...after.work, githubRequestId: UUID },
    after.io,
  );
  expect(result).toEqual({ kind: "merged", commits: [FIRST, LAST] });
  expect(after.io.put).not.toHaveBeenCalled();
});

test("only a validated pending receipt stays passive and only a confirmed failure is retryable", async () => {
  const { routes, work, io } = candidate();
  work.githubRequestId = UUID;
  work.kind = "reconcile";
  const path = `${pullPath(99)}/merge-async/${UUID}`;
  routes.set(path, pending(CI_HEAD));
  expect(await runMergeWork(work, io)).toMatchObject({ kind: "pending" });
  routes.set(path, pending(TOP));
  expect(await runMergeWork(work, io)).toMatchObject({ kind: "unknown" });
  routes.set(path, { status: "failed", details: { message: "refused" } });
  expect(await runMergeWork(work, io)).toMatchObject({ kind: "rejected" });
  expect(io.put).not.toHaveBeenCalled();
});

test("a partial, reordered or wrong-tree landing never counts as success", async () => {
  const { routes, work, io, bottom, top } = landed();
  const prior = routes.get(pullPath(99));
  routes.set(pullPath(99), bottom);
  expect(await runMergeWork(work, io)).toMatchObject({ kind: "unknown" });
  routes.set(pullPath(99), prior);
  for (const [parent, tree] of [
    [CI_BASE, TREE],
    [FIRST, TOP],
  ]) {
    routes.set(commitPath(LAST), {
      sha: LAST,
      tree: { sha: tree },
      parents: [{ sha: parent }],
    });
    expect(await runMergeWork(work, io)).toMatchObject({ kind: "unknown" });
  }
  routes.set(pullPath(100), top);
  expect(await runMergeWork(work, io)).toMatchObject({ kind: "unknown" });
  expect(io.put).not.toHaveBeenCalled();
});
test("active cutover refuses direct git-spice merge commands only in the monorepo", async () => {
  const options = { githubRepo: "shepherdjerred/monorepo" };
  await expect(
    checkMergeRoute(["branch", "merge"], options, "active"),
  ).rejects.toThrow("Direct git-spice merges");
  await expect(
    checkMergeRoute(["stack", "merge"], options, "provisioned"),
  ).resolves.toBeUndefined();
  await expect(
    checkMergeRoute(
      ["branch", "merge"],
      { githubRepo: "other/other" },
      "active",
    ),
  ).resolves.toBeUndefined();
});

test("provider 200 merged still requires complete readback with the correct SHA", async () => {
  const { work, io, routes, bottom } = candidate();
  io.put.mockImplementationOnce(() => {
    routes.set(pullPath(99), {
      ...bottom,
      merged: true,
      state: "closed",
      merge_commit_sha: FIRST,
    });
    routes.set(commitPath(FIRST), {
      sha: FIRST,
      tree: { sha: TREE },
      parents: [{ sha: CI_BASE }],
    });
    io.main.mockResolvedValue(FIRST);
    return Promise.resolve(
      Response.json({ status: "merged", details: { sha: FIRST } }),
    );
  });
  expect(await runMergeWork(work, io)).toEqual({
    kind: "merged",
    commits: [FIRST],
  });
  expect(io.put).toHaveBeenCalledTimes(1);
});

test("GitHub API 2026-03-10 omitted merge_commit_sha works for submit, prepare, and GraphQL reconcile", async () => {
  const { work, io, routes, bottom } = candidate();
  const { merge_commit_sha: _omitted, ...openWithoutMergeSha } = bottom;
  routes.set(pullPath(99), openWithoutMergeSha);

  expect(await resolveMembers(99, false, io.read)).toEqual([
    { pr: 99, headSha: CI_HEAD },
  ]);
  expect(
    await runMergeWork({ ...work, kind: "prepare", prepared: null }, io),
  ).toMatchObject({ kind: "ready", prepared: work.prepared });

  const claim = { ...work, kind: "reconcile" as const, githubRequestId: UUID };
  const mergedWithoutMergeSha = {
    ...openWithoutMergeSha,
    merged: true,
    state: "closed",
  };
  const request = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = input.toString();
    if (url.endsWith(`${pullPath(99)}/merge-async/${UUID}`))
      return Response.json({ status: "merged", details: { sha: FIRST } });
    if (url.endsWith(pullPath(99))) return Response.json(mergedWithoutMergeSha);
    if (url.endsWith(commitPath(FIRST)))
      return Response.json({
        sha: FIRST,
        tree: { sha: TREE },
        parents: [{ sha: CI_BASE }],
      });
    if (url.endsWith(commitPath(CI_HEAD)))
      return Response.json({ sha: CI_HEAD, tree: { sha: TREE } });
    if (url.endsWith("/branches/main"))
      return Response.json({ commit: { sha: FIRST } });
    if (url.endsWith("/graphql") && init?.method === "POST")
      return Response.json({
        data: {
          repository: { pullRequest: { mergeCommit: { oid: FIRST } } },
        },
      });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  try {
    const adapter = workerAdapter(claim, { MERGE_GH_TOKEN: "ghs_fixture" });
    expect(await runMergeWork(claim, adapter)).toEqual({
      kind: "merged",
      commits: [FIRST],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

test("GitHub 400/422 decline and failed async receipts preserve sanitized error details (AI-2018)", async () => {
  const { work, io, routes } = candidate(true);
  io.put.mockResolvedValueOnce(
    Response.json(
      {
        message: "Base branch was modified",
        errors: [{ message: "Stack member requires linear history" }],
      },
      { status: 400 },
    ),
  );
  const declined = await runMergeWork(work, io);
  expect(declined).toMatchObject({
    kind: "needs-action",
    reason: expect.stringContaining(
      "HTTP 400): Base branch was modified; Stack member requires linear history",
    ),
  });

  const rec = { ...work, kind: "reconcile" as const, githubRequestId: UUID };
  routes.set(`${pullPath(100)}/merge-async/${UUID}`, {
    status: "failed",
    details: { message: "Repository rule violations found" },
  });
  expect(await runMergeWork(rec, io)).toMatchObject({
    kind: "rejected",
    reason: expect.stringContaining("Repository rule violations found"),
  });
});
