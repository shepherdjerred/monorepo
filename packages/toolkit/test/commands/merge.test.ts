import { expect, test, vi } from "vitest";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { parseMergeOptions, runMerge } from "#commands/merge.ts";
import { reportMerge } from "#handlers/merge.ts";
import { MergeClient, waitForMerge } from "#lib/merge/client.ts";

const base = "https://hub.example";
const id = "MB-123";
const signal = new AbortController().signal;
const headSha = "a".repeat(40);
const members = [{ pr: 6501, headSha }];
const requestId = crypto.randomUUID();
function payload(body: RequestInit["body"]) {
  if (typeof body !== "string") throw new TypeError("Missing JSON body");
  const result: unknown = JSON.parse(body);
  return result;
}
function batch(fields: Partial<MergeStatus> = {}): MergeStatus {
  const now = new Date().toISOString();
  return {
    id,
    attempt: 2,
    revision: 4,
    mode: "single",
    members,
    prepared: null,
    githubRequestId: null,
    state: "queued",
    terminal: false,
    needsAction: false,
    reason: null,
    commits: [],
    queuePosition: 1,
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
}

test("command grammar is strict about targets, authorization and attempts", () => {
  expect(parseMergeOptions("submit", ["--atomic", "--stack"])).toMatchObject({
    stack: true,
    target: undefined,
  });
  expect(
    parseMergeOptions("wait", [id, "--after", "2", "--json"]),
  ).toMatchObject({ after: 2 });
  expect(parseMergeOptions("list", ["--needs-action"])).toMatchObject({
    needsAction: true,
  });
  expect(() => parseMergeOptions("wait", [id, "--after", "-1"])).toThrow();
  expect(() => parseMergeOptions("submit", ["1", "--atomic"])).toThrow();
  expect(() =>
    parseMergeOptions("submit", ["--stack", "--atomic", "--incident", "INC-1"]),
  ).toThrow();
  expect(() => parseMergeOptions("list", [id])).toThrow();
  expect(() =>
    parseMergeOptions("submit", ["1", "--allow-red-main"], true),
  ).toThrow();
  expect(() =>
    parseMergeOptions("submit", ["1", "--allow-stale-base"], true),
  ).toThrow();
  expect(() => parseMergeOptions("cancel", ["6501"])).toThrow();
});

const attemptArgs = [id, "--expected-attempt", "2"];
const priorityArgs = [...attemptArgs, "--reason", "  Repair CI  "];
const priorityWrite = [...priorityArgs, "--request-id", requestId];
const receipt = {
  id,
  attempt: 2,
  requestId,
  requestedAt: "2026-12-28T00:00:00.000Z",
  expiresAt: "2026-12-28T01:00:00.000Z",
};

test("priority requires an explicit attempt and a scoped single-line reason", () => {
  for (const args of [
    [id, "--reason", "Repair"],
    attemptArgs,
    [...attemptArgs, "--reason", " "],
    [...attemptArgs, "--reason", "first\nsecond"],
    [...attemptArgs, "--reason", "x".repeat(241)],
    [...priorityArgs, "--head", headSha],
    [...priorityArgs, "--refresh"],
    [...priorityArgs, "--incident", "INC-123"],
    [...priorityArgs, "--stack", "--atomic"],
    [...priorityArgs, "--timeout", "30s"],
  ]) {
    expect(() => parseMergeOptions("prioritize", args)).toThrow();
  }
  for (const action of ["submit", "cancel", "retry", "status"]) {
    const target = action === "submit" ? "6501" : id;
    expect(() => parseMergeOptions(action, [target, "--reason", "x"])).toThrow(
      "--reason",
    );
  }
});

test("priority pins every Hub member in order and returns only the operator receipt", async () => {
  const stack = [...members, { pr: 17, headSha: "b".repeat(40) }];
  const status = batch({ mode: "atomic", members: stack });
  const request = vi.fn((_url: string, init: RequestInit) =>
    Promise.resolve(Response.json(init.method === "POST" ? receipt : status)),
  );
  const runtime = {
    client: new MergeClient(base, request),
    members: vi.fn(() => Promise.resolve(members)),
    signal,
  };
  const result = await runMerge(
    parseMergeOptions("prioritize", priorityWrite),
    runtime,
  );
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    base + "/api/merge/v1/" + id,
    base + "/api/merge/v1/" + id + "/prioritize",
  ]);
  const init = request.mock.calls[1]?.[1];
  expect(new Headers(init?.headers).get("Origin")).toBe(base);
  expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  expect(payload(init?.body)).toEqual({
    requestId,
    expectedAttempt: 2,
    members: stack,
    reason: "Repair CI",
  });
  expect(runtime.members).not.toHaveBeenCalled();
  const human = reportMerge(result, false, false, false);
  expect(human.exit).toBe(0);
  expect(human.text).toContain(receipt.expiresAt);
  expect(human.text).toContain(requestId);
  expect(JSON.parse(reportMerge(result, true, false, false).text)).toEqual(
    receipt,
  );
});

test("a stale priority request cannot switch heads, even with an explicit request ID", async () => {
  const request = vi.fn(() =>
    Promise.resolve(Response.json(batch({ attempt: 3 }))),
  );
  await expect(
    runMerge(parseMergeOptions("prioritize", priorityWrite), {
      client: new MergeClient(base, request),
      members: () => Promise.resolve(members),
      signal,
    }),
  ).rejects.toThrow("Expected attempt 2, found 3");
  expect(request).toHaveBeenCalledTimes(1);
});

test("priority rejects mismatched receipts and redacts operator errors", async () => {
  const input = { requestId, expectedAttempt: 2, members, reason: "Repair CI" };
  for (const mismatch of [
    { id: "MB-42" },
    { attempt: 3 },
    { requestId: crypto.randomUUID() },
  ]) {
    const client = new MergeClient(base, () =>
      Promise.resolve(Response.json({ ...receipt, ...mismatch })),
    );
    await expect(client.prioritize(id, input, signal)).rejects.toThrow(
      "identity",
    );
  }
  const denied = new MergeClient(base, () =>
    Promise.resolve(
      Response.json({ error: "TOKEN=fixture-value" }, { status: 403 }),
    ),
  );
  await expect(denied.prioritize(id, input, signal)).rejects.toThrow(
    "TOKEN=[REDACTED]",
  );
});

test("submit pins the authorized head in one operator request and does not wait", async () => {
  const request = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(Response.json(batch())),
  );
  const runtime = {
    client: new MergeClient(base, request),
    signal,
    members: () => Promise.resolve(members),
  };
  const options = parseMergeOptions("submit", [
    "6501",
    "--incident",
    "INC-1",
    "--request-id",
    requestId,
  ]);
  await runMerge(options, runtime);
  const call = request.mock.calls.at(0);
  expect(call?.[0]).toBe(base + "/api/merge/v1");
  expect(call?.[1].method).toBe("POST");
  expect(new Headers(call?.[1].headers).get("Origin")).toBe(base);
  expect(new Headers(call?.[1].headers).has("Authorization")).toBe(false);
  expect(payload(call?.[1].body)).toEqual({
    mode: "single",
    incidentId: "INC-1",
    requestId,
    members,
  });
  await expect(
    runMerge({ ...options, head: "f".repeat(40) }, runtime),
  ).rejects.toThrow("head changed");
  expect(request).toHaveBeenCalledTimes(1);
});

test("concurrent waiters do not consume an event or issue mutations", async () => {
  const prior = batch({ needsAction: true, state: "needs-action" });
  const next = batch({ ...prior, attempt: 3 });
  const request = vi
    .fn((_url: string, _init: RequestInit) =>
      Promise.resolve(Response.json(next)),
    )
    .mockResolvedValueOnce(Response.json(prior))
    .mockResolvedValueOnce(Response.json(prior));
  const client = new MergeClient(base, request);
  const results = await Promise.all([
    waitForMerge(client, id, 2, signal),
    waitForMerge(client, id, 2, signal),
  ]);
  expect(results).toEqual([next, next]);
  expect(request.mock.calls).toHaveLength(4);
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe(base + "/api/merge/v1/MB-123?after=2");
    expect(init.body).toBeUndefined();
    expect(init.method ?? "GET").toBe("GET");
  }
});

test("passive waits resume a broken connection and never hide terminal states", async () => {
  const done = batch({ terminal: true, state: "cancelled" });
  const request = vi
    .fn(() => Promise.resolve(Response.json(done)))
    .mockRejectedValueOnce(new Error("reset"));
  expect(
    await waitForMerge(new MergeClient(base, request), id, 10, signal),
  ).toEqual(done);
  expect(request).toHaveBeenCalledTimes(2);
  expect(reportMerge(done, false, false, true).exit).toBe(1);
});

test("a retry refreshes pinned heads in order, cancel does not touch GitHub", async () => {
  const request = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(Response.json(batch())),
  );
  const newMembers = [{ pr: 6501, headSha: "b".repeat(40) }];
  const runtime = {
    client: new MergeClient(base, request),
    signal,
    members: vi.fn(() => Promise.resolve(newMembers)),
  };
  await expect(
    runMerge(
      parseMergeOptions("cancel", [id, "--expected-attempt", "1"]),
      runtime,
    ),
  ).rejects.toThrow("attempt");
  await runMerge(parseMergeOptions("cancel", [id]), runtime);
  expect(runtime.members).not.toHaveBeenCalled();
  await runMerge(
    parseMergeOptions("retry", [id, "--request-id", requestId]),
    runtime,
  );
  const call = request.mock.calls.at(-1);
  expect(call?.[0]).toBe(base + "/api/merge/v1/MB-123/retry");
  expect(payload(call?.[1].body)).toEqual({
    requestId,
    expectedAttempt: 2,
    members: newMembers,
  });
  runtime.members.mockResolvedValue([{ pr: 7, headSha }]);
  await expect(
    runMerge(parseMergeOptions("retry", [id]), runtime),
  ).rejects.toThrow("ordered PRs");
});

test("pr land compatibility submits once, waits for the same ID and emits a safe receipt", async () => {
  const done = batch({
    terminal: true,
    state: "merged",
    commits: [headSha],
    reason: "TOKEN=secret-value",
  });
  const request = vi
    .fn(() => Promise.resolve(Response.json(done)))
    .mockResolvedValueOnce(Response.json(batch()));
  const result = await runMerge(parseMergeOptions("submit", ["6501"], true), {
    client: new MergeClient(base, request),
    signal,
    members: () => Promise.resolve(members),
  });
  expect(request).toHaveBeenCalledTimes(2);
  const report = reportMerge(result, true, true, true);
  expect(report.exit).toBe(0);
  expect(JSON.parse(report.text)).toMatchObject({
    id,
    mergeCommitSha: headSha,
    outcome: "merged",
    ready: true,
  });
  expect(report.text).not.toContain("secret-value");
});

test("a mismatched response never completes another batch and service credentials stay private", async () => {
  const wrong = new MergeClient(base, () =>
    Promise.resolve(Response.json(batch({ id: "MB-4" }))),
  );
  await expect(wrong.status(id, signal)).rejects.toThrow("identity");
  const denied = new MergeClient(base, () =>
    Promise.resolve(
      Response.json({ error: "Bearer something-sensitive" }, { status: 403 }),
    ),
  );
  await expect(denied.status(id, signal)).rejects.toThrow("Bearer [REDACTED]");
});
test("landed is terminal before CI, and multiple pipelines remain visible in a merged receipt", () => {
  const landed = batch({ state: "landed", terminal: true, commits: [headSha] });
  expect(reportMerge(landed, true, true, true).exit).toBe(0);
  const settled = batch({
    ...landed,
    state: "merged",
    needsAction: true,
    mainPipeline: {
      status: "ambiguous",
      reason: "Two pipelines",
      duplicateCount: 1,
      urls: [base + "/a", base + "/b"],
    },
  });
  const report = reportMerge(settled, false, false, true);
  expect(report.exit).toBe(0);
  expect(report.text).toContain("Two pipelines");
  expect(report.text).toContain(base + "/b");
});

test("timing is read only and service selection is explicit", async () => {
  expect(
    parseMergeOptions("timing", [
      id,
      "--service",
      "agents",
      "--component",
      "image:agents",
    ]),
  ).toMatchObject({ service: "agents", component: "image:agents" });
  expect(() =>
    parseMergeOptions("timing", [id, "--component", "image"]),
  ).toThrow();
  const timing = { id, attempts: [] };
  const request = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(Response.json(timing)),
  );
  const runtime = {
    client: new MergeClient(base, request),
    signal,
    members: () => Promise.resolve(members),
  };
  expect(await runMerge(parseMergeOptions("timing", [id]), runtime)).toEqual(
    timing,
  );
  expect(request.mock.calls[0]?.[0]).toBe(base + "/api/merge/v1/MB-123/timing");
  expect(parseMergeOptions("timing", [id, "--service", "api"])).toMatchObject({
    service: "api",
  });
  expect(() =>
    parseMergeOptions("timing", [id, "--service", "api/beta"]),
  ).toThrow();
  expect(() => parseMergeOptions("wait", [id, "--service", "api"])).toThrow();
});

test("trains parses without a batch ID, calls Hub /trains, and formats train + batch output cleanly", async () => {
  expect(parseMergeOptions("trains", [])).toMatchObject({
    command: "trains",
    target: undefined,
  });
  expect(parseMergeOptions("trains", ["--json"])).toMatchObject({
    command: "trains",
  });
  expect(() => parseMergeOptions("trains", [id])).toThrow();
  expect(() => parseMergeOptions("trains", ["--needs-action"])).toThrow();
  expect(() => parseMergeOptions("trains", ["--incident", "INC-5"])).toThrow();

  const now = new Date().toISOString();
  const trainList = {
    items: [
      {
        id: "MT-7",
        attempt: 1,
        revision: 2,
        flakeRetries: 0,
        incidentId: "INC-5",
        state: "verifying" as const,
        baseSha: "b".repeat(40),
        branchName: "merge-train/MT-7-a1",
        trainSha: "c".repeat(40),
        parentTrainId: null,
        members: [
          {
            batchId: id,
            members,
            status: "included" as const,
            expectedTreeSha: "d".repeat(40),
            githubRequestId: null,
            landedCommits: [],
          },
        ],
        reason: "Running combined Merge Train CI",
        terminal: false,
        needsAction: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
  const request = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(Response.json(trainList)),
  );
  const result = await runMerge(parseMergeOptions("trains", []), {
    client: new MergeClient(base, request),
    signal,
    members: () => Promise.resolve(members),
  });
  expect(request.mock.calls[0]?.[0]).toBe(base + "/api/merge/v1/trains");
  expect(result).toEqual(trainList);

  const humanTrains = reportMerge(result, false, false, false);
  expect(humanTrains.exit).toBe(0);
  expect(humanTrains.text).toContain("MT-7 attempt 1 verifying");
  expect(humanTrains.text).toContain("Incident INC-5");
  expect(JSON.parse(reportMerge(result, true, false, false).text)).toEqual(
    trainList,
  );

  const withTrain = batch({ trainId: "MT-7" });
  const humanBatch = reportMerge(withTrain, false, false, false);
  expect(humanBatch.text).toContain("Train MT-7");
  expect(JSON.parse(reportMerge(withTrain, true, false, false).text)).toEqual(
    withTrain,
  );
});

test("merge submit and wait auto-claim every PR member once", async () => {
  const stackMembers = [
    { pr: 6501, headSha },
    { pr: 6502, headSha },
  ];
  const claims: { prs: readonly number[]; source: string }[] = [];
  const submitBatch = batch({ mode: "atomic", members: stackMembers });
  const request = vi
    .fn((_url: string, _init: RequestInit) =>
      Promise.resolve(
        Response.json(
          batch({
            mode: "atomic",
            members: stackMembers,
            terminal: true,
            state: "merged",
          }),
        ),
      ),
    )
    .mockResolvedValueOnce(Response.json(submitBatch))
    .mockResolvedValueOnce(Response.json(submitBatch));

  const runtime = {
    client: new MergeClient(base, request),
    signal,
    members: () => Promise.resolve(stackMembers),
    claimPrs: async (prs: readonly number[], source: string) => {
      claims.push({ prs, source });
    },
  };

  await runMerge(parseMergeOptions("submit", ["--stack", "--atomic"]), runtime);
  await runMerge(parseMergeOptions("wait", [id, "--after", "1"]), runtime);

  expect(claims).toEqual([
    { prs: [6501, 6502], source: "toolkit:merge-submit" },
    { prs: [6501, 6502], source: "toolkit:merge-wait" },
  ]);
});
