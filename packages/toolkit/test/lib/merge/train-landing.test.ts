import type {
  MergeTrainDispatch,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { REPOSITORY } from "#lib/ci/github.ts";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { commitPath } from "#lib/merge/preflight.ts";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import {
  recordThroughParent,
  runMergeTrainWork,
} from "#lib/merge/train-worker.ts";
import { trainOpenPull } from "./fixtures.ts";

const BASE = "a".repeat(40);
const MOVED = "b".repeat(40);
const TREE = "c".repeat(40);
const REFUSED = "2 of 2 required status checks are expected.";
const PRS = [101, 102, 103];
const STACK = `/repos/${REPOSITORY}/stacks/7241`;
const head = (pr: number) => String(pr % 10).repeat(40);
const landedSha = (pr: number) => String(pr).padEnd(40, "f");
const uuid = (n: number) =>
  `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;

type Step = Omit<MergeTrainDispatch, "kind">;
type Answer = "merge" | "refuse" | "decline" | "conflict" | "lost";

function work(
  kind: "land" | "reconcile",
  overrides: Partial<MergeTrainWork> = {},
): MergeTrainWork {
  return {
    id: "MT-7",
    attempt: 1,
    revision: 5,
    kind,
    baseSha: BASE,
    branchName: "merge-train/MT-7-a1",
    trainSha: "8".repeat(40),
    members: PRS.map((pr, index) => ({
      batchId: `MB-${String(index + 1)}`,
      members: [{ pr, headSha: head(pr) }],
      status: "included",
      expectedTreeSha: TREE,
      githubRequestId: null,
      landedCommits: [],
    })),
    ...overrides,
  };
}

/** One batch of two stacked PRs. */
function stackedWork() {
  const [first] = work("land").members;
  if (first === undefined) throw new Error("Expected a member");
  const members = [101, 102].map((pr) => ({ pr, headSha: head(pr) }));
  return work("land", { members: [{ ...first, members }] });
}

/** GitHub as the lander sees it. Each merge request takes the next answer. */
function github(answers: Answer[] = []) {
  const routes = new Map<string, unknown>();
  const events: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  let main = BASE;
  let requests = 0;
  const setPull = (pr: number, change: Record<string, unknown> = {}) =>
    routes.set(pullPath(pr), {
      ...trainOpenPull(pr, head(pr), BASE, true),
      ...change,
    });
  const setChecks = (pr: number, review = "success") =>
    routes.set(`/repos/${REPOSITORY}/commits/${head(pr)}/status?per_page=100`, {
      sha: head(pr),
      statuses: [
        { context: "ci/code-review", state: review },
        { context: "ci/merge-conflict", state: "success" },
        { context: "ci/woodpecker/pr/draft-preflight", state: "error" },
      ],
    });
  for (const pr of PRS) {
    setPull(pr);
    setChecks(pr);
  }
  /** Register the PRs, lowest first, as one GitHub native stack. */
  const stackPulls = (
    prs: readonly number[],
    { trunk = "main", movedHead }: { trunk?: string; movedHead?: number } = {},
  ) => {
    const rows = prs.map((pr, index) => {
      const below = prs[index - 1];
      const { head: ref, base } = trainOpenPull(pr, head(pr), BASE);
      const row = {
        head: { ...ref, sha: pr === movedHead ? MOVED : ref.sha },
        base: {
          ...base,
          ref: below === undefined ? trunk : `feat-${String(below)}`,
        },
      };
      setPull(pr, { ...row, stack: { number: 7241 } });
      return { ...row, number: pr, state: "open" };
    });
    routes.set(STACK, { number: 7241, pull_requests: rows });
  };
  const merge = (pr: number) => {
    setPull(pr, {
      merged: true,
      state: "closed",
      merge_commit_sha: landedSha(pr),
    });
    routes.set(commitPath(landedSha(pr)), {
      sha: landedSha(pr),
      tree: { sha: TREE },
      parents: [{ sha: main }],
    });
    main = landedSha(pr);
  };
  const io: TrainLandIO = {
    main: vi.fn(async () => main),
    mainStatus: vi.fn(async () => ({
      headSha: main,
      latest: null,
      lastVerdict: null,
      state: "green" as const,
      url: null,
    })),
    mergeCommit: vi.fn(async () => null),
    trainPipeline: vi.fn(async () => null),
    send: vi.fn(async () => new Response(null, { status: 204 })),
    sleep: vi.fn(() => Promise.resolve()),
    record: vi.fn(async (step: Step) => {
      events.push(
        `record ${step.batchId} ${step.githubRequestId === null ? "dispatch" : "accepted"}`,
      );
      return true;
    }),
    read: vi.fn(async (path: string) => {
      if (path.includes("/merge-async/")) events.push("poll");
      const value = routes.get(path);
      if (value === undefined) throw new Error("GitHub read failed " + path);
      return value;
    }),
    put: vi.fn(async (path: string, body: string) => {
      const pr = Number(/pulls\/(?<pr>\d+)/u.exec(path)?.groups?.["pr"]);
      const answer = answers[requests] ?? "merge";
      requests += 1;
      const id = uuid(requests);
      events.push(`put ${String(pr)}`);
      bodies.push(z.record(z.string(), z.unknown()).parse(JSON.parse(body)));
      if (answer === "lost") throw new Error("socket closed");
      if (answer === "decline") {
        return Response.json({ message: REFUSED }, { status: 422 });
      }
      if (answer === "merge") merge(pr);
      routes.set(
        `${pullPath(pr)}/merge-async/${id}`,
        answer === "merge"
          ? { status: "merged", details: { sha: landedSha(pr) } }
          : {
              status: "failed",
              details: {
                message:
                  answer === "refuse" ? REFUSED : "Base branch was modified.",
              },
            },
      );
      return Response.json(
        {
          status: "pending",
          details: {
            uuid: id,
            merge_method: "squash",
            merge_action: "direct_merge",
            expected_head_sha: head(pr),
          },
        },
        { status: 202 },
      );
    }),
  };
  return {
    io,
    routes,
    events,
    bodies,
    merge,
    setPull,
    setChecks,
    stackPulls,
    setMain: (sha: string) => {
      main = sha;
    },
  };
}

function results(outcome: Awaited<ReturnType<typeof runMergeTrainWork>>) {
  return "memberResults" in outcome ? (outcome.memberResults ?? []) : [];
}

describe("landing record", () => {
  test("records each dispatch before the request and its ID before polling", async () => {
    const hub = github();
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(results(outcome).map((item) => item.status)).toEqual([
      "landed",
      "landed",
      "landed",
    ]);
    expect(hub.events.slice(0, 5)).toEqual([
      "record MB-1 dispatch",
      "put 101",
      "record MB-1 accepted",
      "poll",
      "record MB-2 dispatch",
    ]);
  });

  test("sends nothing when the first dispatch cannot be recorded, and keeps the verified train", async () => {
    const hub = github();
    hub.io.record = vi.fn(async () => false);
    expect(await runMergeTrainWork(work("land"), hub.io)).toMatchObject({
      kind: "pending",
      reason: expect.stringContaining("Not sent to GitHub"),
    });
    expect(hub.io.put).not.toHaveBeenCalled();
    expect(hub.io.send).not.toHaveBeenCalled();
  });

  test("returns the rest to the queue when a later dispatch cannot be recorded", async () => {
    const hub = github();
    hub.io.record = vi.fn(async (step: Step) => step.batchId === "MB-1");
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(outcome.kind).toBe("landed");
    expect(results(outcome).map((item) => item.status)).toEqual([
      "landed",
      "aborted",
      "aborted",
    ]);
    expect(hub.io.put).toHaveBeenCalledTimes(1);
  });

  test("keeps waiting for an accepted request when only its ID cannot be recorded", async () => {
    const hub = github();
    hub.io.record = vi.fn(async (step: Step) => step.githubRequestId === null);
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(results(outcome)).toMatchObject([
      { status: "landed", githubRequestId: uuid(1) },
      { status: "landed" },
      { status: "landed" },
    ]);
  });

  test("a closed pipe, an empty line or a refusal from the parent is never a yes", async () => {
    const step: Step = { batchId: "MB-1", githubRequestId: null };
    const answer = async (value: IteratorResult<string>) => {
      const sent: string[] = [];
      const recorded = await recordThroughParent(
        step,
        { next: () => Promise.resolve(value) },
        (line) => sent.push(line),
      );
      expect(sent).toEqual([JSON.stringify({ kind: "dispatch", ...step })]);
      return recorded;
    };
    expect(await answer({ done: false, value: '{"recorded":true}' })).toBe(
      true,
    );
    expect(await answer({ done: false, value: '{"recorded":false}' })).toBe(
      false,
    );
    expect(await answer({ done: false, value: "" })).toBe(false);
    expect(await answer({ done: true, value: undefined })).toBe(false);
  });
});

describe("native stack before the first request", () => {
  type Hub = ReturnType<typeof github>;

  test.each<[string, (hub: Hub) => void, string]>([
    [
      "a PR was inserted below",
      (hub) => {
        hub.stackPulls([101, 104, 102]);
      },
      "PR #104 is now below #102",
    ],
    [
      "a lower PR has a new head",
      (hub) => {
        hub.stackPulls([101, 102], { movedHead: 101 });
      },
      "PR #101 has a new head",
    ],
    [
      "a verified PR left the stack",
      (hub) => {
        hub.stackPulls([102]);
      },
      "PR #101 is no longer in its place",
    ],
    [
      "the lowest PR does not target main",
      (hub) => {
        hub.stackPulls([101, 102], { trunk: "release" });
      },
      "PR #101 targets release instead of main",
    ],
    [
      "the stack is gone",
      (hub) => {
        hub.setPull(102, { base: { ...trainOpenPull(102, MOVED, BASE).base } });
      },
      "the batch ending at PR #102 is no longer a GitHub stack",
    ],
  ])("sends and records nothing when %s", async (_name, change, reason) => {
    const hub = github();
    change(hub);
    const outcome = await runMergeTrainWork(stackedWork(), hub.io);
    expect(outcome.kind).toBe("landed");
    expect(results(outcome)).toMatchObject([
      {
        status: "needs_action",
        githubRequestId: null,
        reason: expect.stringMatching(
          /^Not sent to GitHub: .*; restack and resubmit/u,
        ),
      },
    ]);
    expect(results(outcome)[0]?.reason).toContain(reason);
    expect(hub.events).toEqual([]);
    expect(hub.io.sleep).not.toHaveBeenCalled();
  });

  test("a stack that reads on the second look lands", async () => {
    const hub = github();
    hub.stackPulls([101, 102]);
    const stack = hub.routes.get(STACK);
    hub.routes.delete(STACK);
    hub.io.sleep = vi.fn(async () => {
      hub.routes.set(STACK, stack);
      // Merging the top PR of a stack merges the ones below it.
      if (!hub.events.includes("put 102")) hub.merge(101);
    });
    const outcome = await runMergeTrainWork(stackedWork(), hub.io);
    expect(hub.io.sleep).toHaveBeenCalledExactlyOnceWith(2000);
    expect(results(outcome)).toMatchObject([{ status: "landed" }]);
  });

  test("a stack unreadable three times sends nothing and keeps the verified train", async () => {
    const hub = github();
    hub.stackPulls([101, 102]);
    hub.routes.delete(STACK);
    expect(await runMergeTrainWork(stackedWork(), hub.io)).toMatchObject({
      kind: "pending",
      reason: expect.stringContaining("could not be read"),
    });
    expect(hub.events).toEqual([]);
    expect(hub.io.sleep).toHaveBeenCalledTimes(2);
  });

  test("a PR in no stack is read once and sent as before", async () => {
    const hub = github();
    await runMergeTrainWork(work("land"), hub.io);
    expect(hub.bodies.map((body) => body["bypass_rules"])).toEqual([
      true,
      true,
      true,
    ]);
    const reads = vi.mocked(hub.io.read).mock.calls.map(([path]) => path);
    expect(reads).not.toContain(STACK);
    expect(reads[0]).toBe(pullPath(101));
    expect(reads[1]).toContain("/merge-async/");
  });

  test.each([
    ["merged", "closed", "main", "landed"],
    ["still open", "open", "main", "landed"],
    // Not blamed on the PR: GitHub has yet to move it onto main.
    ["still its base", "closed", "feat-101", "aborted"],
    ["its base for one more read", "closed", "feat-101", "landed"],
  ])(
    "a PR this train landed is not unexpected when GitHub lists it as %s",
    async (_name, state, ref, status) => {
      const hub = github();
      hub.stackPulls([101, 102]);
      const { put } = hub.io;
      hub.io.put = vi.fn(async (path: string, body: string) => {
        const response = await put(path, body);
        hub.routes.set(STACK, {
          number: 7241,
          pull_requests: [
            {
              number: 101,
              state,
              head: { sha: head(101) },
              base: { ref: "main" },
            },
            {
              number: 102,
              state: "open",
              head: { sha: head(102) },
              base: { ref },
            },
          ],
        });
        return response;
      });
      const retargets = ref !== "main" && status === "landed";
      hub.io.sleep = vi.fn(async () => {
        if (retargets) hub.stackPulls([102]);
      });
      const train = work("land");
      const outcome = await runMergeTrainWork(
        { ...train, members: train.members.slice(0, 2) },
        hub.io,
      );
      expect(results(outcome).map((item) => item.status)).toEqual([
        "landed",
        status,
      ]);
      expect(hub.events.filter((event) => event.includes("MB-2"))).toHaveLength(
        status === "landed" ? 2 : 0,
      );
    },
  );
});

describe("false required-check refusals", () => {
  test("retries an unstacked PR with the same request and lands the rest", async () => {
    const hub = github(["refuse"]);
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(results(outcome).map((item) => item.status)).toEqual([
      "landed",
      "landed",
      "landed",
    ]);
    expect(hub.bodies[1]).toEqual(hub.bodies[0]);
    expect(hub.bodies[1]).toMatchObject({ bypass_rules: true });
    expect(results(outcome)[0]?.reason).toBe(
      `Try 1 (bypass_rules sent): GitHub rejected Merge Train landing (${REFUSED}); Try 2 (bypass_rules sent, no native stack): landed`,
    );
    expect(hub.events.slice(0, 7)).toEqual([
      "record MB-1 dispatch",
      "put 101",
      "record MB-1 accepted",
      "poll",
      "record MB-1 dispatch",
      "put 101",
      "record MB-1 accepted",
    ]);
  });

  test("retries a natively stacked PR without the rule bypass, after a first try that still sends it", async () => {
    const hub = github(["decline"]);
    hub.stackPulls([101, 104]);
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(results(outcome)[0]).toMatchObject({
      status: "landed",
      reason: expect.stringContaining(
        "Try 2 (bypass_rules not sent, native stack 7241): landed",
      ),
    });
    expect(hub.bodies[0]).toHaveProperty("bypass_rules", true);
    expect(hub.bodies[1]).not.toHaveProperty("bypass_rules");
  });

  test("stops after two retries, reports every try, and returns the rest to the queue", async () => {
    const hub = github(["refuse", "refuse", "refuse"]);
    hub.stackPulls([101, 104]);
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(hub.io.put).toHaveBeenCalledTimes(3);
    expect(results(outcome).map((item) => item.status)).toEqual([
      "needs_action",
      "aborted",
      "aborted",
    ]);
    const reason = results(outcome)[0]?.reason ?? "";
    expect(reason.match(/Try \d/gu)).toHaveLength(3);
    expect(reason).toContain("no tries left");
    expect(results(outcome)[0]?.githubRequestId).toBe(uuid(3));
  });

  test.each([
    [
      "main moved",
      (hub: ReturnType<typeof github>) => {
        hub.setMain(MOVED);
      },
      "main moved",
    ],
    [
      "a required check is not green",
      (hub: ReturnType<typeof github>) => {
        hub.setChecks(101, "pending");
      },
      "required checks are not green",
    ],
    [
      "the PR has a new head",
      (hub: ReturnType<typeof github>) => {
        hub.setPull(101, {
          head: { ...trainOpenPull(101, MOVED, BASE).head },
        });
      },
      "no longer open at the submitted head",
    ],
    [
      "the PR now sits above one the train never verified",
      (hub: ReturnType<typeof github>) => {
        hub.stackPulls([104, 101]);
        // GitHub may still report the old base while it registers the stack.
        hub.setPull(101, { stack: { number: 7241 } });
      },
      "PR #104 is now below #101",
    ],
    [
      "the PR was retargeted",
      (hub: ReturnType<typeof github>) => {
        hub.stackPulls([104, 101]);
      },
      "PR #101 no longer targets main",
    ],
    [
      "the checks cannot be read",
      (hub: ReturnType<typeof github>) => {
        hub.routes.delete(
          `/repos/${REPOSITORY}/commits/${head(101)}/status?per_page=100`,
        );
      },
      "could not be read",
    ],
  ])("does not retry when %s", async (_name, change, blocker) => {
    const hub = github(["refuse"]);
    hub.io.sleep = vi.fn(async () => {
      change(hub);
    });
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(hub.io.put).toHaveBeenCalledTimes(1);
    expect(results(outcome)[0]).toMatchObject({
      status: "needs_action",
      reason: expect.stringContaining(blocker),
    });
  });

  test.each([
    ["the stack is unchanged", [101, 102]],
    ["another PR joined above it", [101, 102, 104]],
  ])("retries a stacked batch when %s", async (_name, prs) => {
    const hub = github(["refuse", "conflict"]);
    hub.stackPulls(prs);
    const outcome = await runMergeTrainWork(stackedWork(), hub.io);
    // The second answer is an ordinary refusal: only the send matters here.
    expect(hub.io.put).toHaveBeenCalledTimes(2);
    expect(hub.bodies[1]).not.toHaveProperty("bypass_rules");
    expect(results(outcome)[0]?.reason).toContain("native stack 7241");
  });

  test("leaves any other refusal exactly as it was", async () => {
    const hub = github(["conflict"]);
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(hub.io.put).toHaveBeenCalledTimes(1);
    expect(results(outcome)[0]?.reason).toBe(
      "GitHub rejected Merge Train landing (Base branch was modified.)",
    );
  });

  test("a retry with a lost reply is uncertain and drops the older request ID", async () => {
    const hub = github(["refuse", "lost"]);
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(outcome.kind).toBe("unknown");
    expect(results(outcome)).toMatchObject([
      { status: "aborted", githubRequestId: null },
    ]);
    expect(hub.io.put).toHaveBeenCalledTimes(2);
  });

  test("a retry Hub does not record is not sent, and the refusal stands", async () => {
    const hub = github(["refuse"]);
    let dispatches = 0;
    hub.io.record = vi.fn(async (step: Step) => {
      if (step.githubRequestId === null) dispatches += 1;
      return dispatches < 2;
    });
    const outcome = await runMergeTrainWork(work("land"), hub.io);
    expect(hub.io.put).toHaveBeenCalledTimes(1);
    expect(results(outcome)[0]).toMatchObject({
      status: "needs_action",
      reason: expect.stringContaining("the next try was not sent"),
    });
  });
});

function withId(id: string | null) {
  const lost = work("reconcile", { undispatched: ["MB-2", "MB-3"] });
  const first = lost.members[0];
  if (first === undefined) throw new Error("Expected a member");
  first.githubRequestId = id;
  return lost;
}

describe("lost landing", () => {
  test("holds main when a dispatched batch has no request ID", async () => {
    expect(await runMergeTrainWork(withId(null), github().io)).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("no request ID"),
    });
  });

  test("holds main when nothing proves what was sent", async () => {
    expect(
      await runMergeTrainWork(work("reconcile"), github().io),
    ).toMatchObject({ kind: "unknown" });
  });

  test.each([
    ["is missing", undefined],
    ["has an unknown shape", { status: "expired" }],
  ])("holds main when the receipt %s", async (_name, receipt) => {
    const hub = github();
    if (receipt !== undefined) {
      hub.routes.set(`${pullPath(101)}/merge-async/${uuid(1)}`, receipt);
    }
    expect(await runMergeTrainWork(withId(uuid(1)), hub.io)).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("unreadable"),
    });
  });

  test.each([
    ["no request ID", null],
    ["an unreadable receipt", uuid(1)],
  ])("closing the PR releases main after %s", async (_name, id) => {
    const hub = github();
    hub.setPull(101, { state: "closed" });
    const outcome = await runMergeTrainWork(withId(id), hub.io);
    expect(outcome.kind).toBe("landed");
    expect(results(outcome)).toMatchObject([
      {
        status: "needs_action",
        commits: [],
        reason:
          "PR #101 was closed before GitHub merged it. Reopen and resubmit it to land it.",
      },
      { status: "aborted" },
      { status: "aborted" },
    ]);
  });

  test("a pending receipt wins over a closed PR", async () => {
    const hub = github();
    hub.setPull(101, { state: "closed" });
    hub.routes.set(`${pullPath(101)}/merge-async/${uuid(1)}`, {
      status: "pending",
      details: {
        uuid: uuid(1),
        merge_method: "squash",
        merge_action: "direct_merge",
        expected_head_sha: head(101),
      },
    });
    expect(await runMergeTrainWork(withId(uuid(1)), hub.io)).toMatchObject({
      kind: "pending",
    });
  });

  test("a merge receipt wins over a PR that still reads as closed and unmerged", async () => {
    const hub = github();
    hub.setPull(101, { state: "closed" });
    hub.routes.set(`${pullPath(101)}/merge-async/${uuid(1)}`, {
      status: "merged",
      details: { sha: landedSha(101) },
    });
    expect(await runMergeTrainWork(withId(uuid(1)), hub.io)).toMatchObject({
      kind: "unknown",
    });
  });

  test("a merge that completes between the two PR reads holds main, then lands", async () => {
    const hub = github();
    const read = hub.io.read;
    let first = true;
    hub.io.read = async (path) => {
      const value = await read(path);
      if (first) {
        first = false;
        hub.merge(101);
      }
      return value;
    };
    const lost = withId(null);
    expect(await runMergeTrainWork(lost, hub.io)).toMatchObject({
      kind: "unknown",
    });
    const settled = await runMergeTrainWork(lost, hub.io);
    expect(results(settled)[0]).toMatchObject({
      status: "landed",
      commits: [landedSha(101)],
    });
  });

  test("a new head on an open PR does not release main", async () => {
    const hub = github();
    hub.setPull(101, { head: trainOpenPull(101, MOVED, BASE).head });
    expect(await runMergeTrainWork(withId(null), hub.io)).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("close the PR to release main"),
    });
  });

  test("a stack is released by closing its top PR, unless a lower PR merged", async () => {
    const stack = withId(null);
    stack.members = [
      {
        batchId: "MB-1",
        members: [101, 102].map((pr) => ({ pr, headSha: head(pr) })),
        status: "included",
        expectedTreeSha: TREE,
        githubRequestId: null,
        landedCommits: [],
      },
    ];
    const hub = github();
    hub.setPull(101, { state: "closed" });
    expect(await runMergeTrainWork(stack, hub.io)).toMatchObject({
      kind: "unknown",
    });
    hub.setPull(101);
    hub.setPull(102, { state: "closed" });
    expect(
      results(await runMergeTrainWork(stack, hub.io)).map(
        (item) => item.status,
      ),
    ).toEqual(["needs_action"]);
    hub.merge(101);
    expect(await runMergeTrainWork(stack, hub.io)).toMatchObject({
      kind: "unknown",
    });
  });

  test("a definite failure blocks its batch and requeues those never sent", async () => {
    const hub = github();
    hub.routes.set(`${pullPath(101)}/merge-async/${uuid(1)}`, {
      status: "failed",
      details: { message: "Conflict" },
    });
    const outcome = await runMergeTrainWork(withId(uuid(1)), hub.io);
    expect(outcome.kind).toBe("landed");
    expect(results(outcome).map((item) => item.status)).toEqual([
      "needs_action",
      "aborted",
      "aborted",
    ]);
  });

  test("a batch cancelled before assembly holds nothing, while one this train may have sent does", async () => {
    const hub = github();
    hub.setPull(102, { state: "closed" });
    hub.setPull(103, { state: "closed" });
    const lost = work("reconcile");
    const [cancelled] = lost.members;
    if (cancelled === undefined) throw new Error("Expected a member");
    cancelled.status = "aborted";
    // An earlier uncertain result left it aborted, with its tree.
    expect(await runMergeTrainWork(lost, hub.io)).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("PR #101"),
    });
    cancelled.expectedTreeSha = null;
    const outcome = await runMergeTrainWork(lost, hub.io);
    expect(outcome.kind).toBe("landed");
    expect(results(outcome).map((item) => item.batchId)).toEqual([
      "MB-2",
      "MB-3",
    ]);
  });

  test("requeues a whole train that sent nothing without reading GitHub", async () => {
    const hub = github();
    const outcome = await runMergeTrainWork(
      work("reconcile", { undispatched: ["MB-1", "MB-2", "MB-3"] }),
      hub.io,
    );
    expect(results(outcome).map((item) => item.status)).toEqual([
      "aborted",
      "aborted",
      "aborted",
    ]);
    expect(hub.io.read).not.toHaveBeenCalled();
  });
});
