import { vi } from "vitest";
import type { MergeWork } from "@shepherdjerred/ops-model/merge.ts";
import { stackReceiptName } from "@shepherdjerred/ops-model/merge-stack.ts";
import { REPOSITORY } from "#lib/ci/github.ts";
import { commitPath, comparisonPath } from "#lib/merge/preflight.ts";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { CI_HEAD, CI_BASE, ciFixture } from "#test/lib/ci/fixtures.ts";

export const TOP = "c".repeat(40);
export const TREE = "d".repeat(40);
export const FIRST = "e".repeat(40);
export const LAST = "f".repeat(40);
export const UUID = crypto.randomUUID();

function branch(ref: string, sha: string) {
  return { ref, sha, repo: { id: 15, full_name: REPOSITORY } };
}
export function trainOpenPull(
  pr: number,
  headSha: string,
  baseSha: string,
  mergeable: boolean | null = true,
) {
  return {
    number: pr,
    state: "open",
    merged: false,
    mergeable,
    head: {
      ref: `feat-${String(pr)}`,
      sha: headSha,
      repo: { full_name: REPOSITORY },
    },
    base: {
      ref: "main",
      sha: baseSha,
      repo: { full_name: REPOSITORY },
    },
    merge_commit_sha: null,
    stack: null,
  };
}
export function pending(head: string) {
  return {
    status: "pending",
    details: {
      uuid: UUID,
      merge_method: "squash",
      merge_action: "direct_merge",
      expected_head_sha: head,
      bypass_rules: true,
    },
  };
}
function green() {
  const snapshot = ciFixture();
  snapshot.githubFresh = true;
  snapshot.main.state = "green";
  snapshot.rules.checks.push({ name: "ci/code-review", appId: null });
  snapshot.checks.push({
    name: "ci/code-review",
    appId: null,
    url: null,
    state: "pass",
  });
  if (snapshot.pipeline === null) throw new Error("Missing test pipeline");
  snapshot.pipeline.finished = 12;
  return snapshot;
}
function pair(sha: string) {
  return { status: "ahead", base_commit: { sha }, merge_base_commit: { sha } };
}

function revision(index: number) {
  return index.toString(16).padStart(40, "0");
}

/** Each member has its own input tree, PR verification, and resulting squash.
 * Only the top additionally has the integrated workflow receipt. */
export function sizedStack(size: number) {
  const { work, io, routes, native, bottom } = candidate(true);
  const snapshots = new Map<number, ReturnType<typeof green>>();
  const pulls: (typeof bottom)[] = [];
  const commits: string[] = [];
  const members = Array.from({ length: size }, (_, i) => ({
    pr: 6501 + i,
    headSha: revision(100 + i),
  }));
  const top = members.at(-1);
  if (!top) throw new Error("Expected a nonempty stack");
  const trunk = branch("main", CI_BASE);
  let parent = trunk;
  for (const [index, member] of members.entries()) {
    const { pr, headSha } = member;
    const head = branch("branch-" + String(pr), headSha);
    const pull = {
      ...bottom,
      number: pr,
      head,
      base: parent,
      stack: { number: native.number, size, position: index + 1, base: trunk },
    };
    pulls.push(pull);
    const snapshot = green();
    snapshot.pr.number = pr;
    snapshot.pr.head = { sha: headSha };
    snapshot.pr.base = { ref: parent.ref, sha: parent.sha };
    if (!snapshot.pipeline) throw new Error("Missing test pipeline");
    snapshot.pipeline.commit = headSha;
    snapshot.pipeline.ref = `refs/pull/${String(pr)}/merge`;
    if (pr === top.pr)
      snapshot.pipeline.workflows.push({
        name: stackReceiptName(CI_BASE, members),
        state: "success",
      });
    snapshots.set(pr, snapshot);
    const tree = { sha: revision(200 + index) };
    const sha = revision(300 + index);
    routes.set(pullPath(pr), pull);
    routes.set(comparisonPath(parent.sha, headSha), pair(parent.sha));
    routes.set(commitPath(headSha), { sha: headSha, tree });
    routes.set(commitPath(sha), {
      sha,
      tree,
      parents: [{ sha: commits.at(-1) ?? CI_BASE }],
    });
    commits.push(sha);
    parent = head;
  }
  routes.set(`/repos/${REPOSITORY}/stacks/${String(native.number)}`, {
    ...native,
    pull_requests: pulls,
  });
  work.members = members;
  work.kind = "prepare";
  work.prepared = null;
  io.snapshot.mockImplementation((pr) => {
    const snapshot = snapshots.get(pr);
    if (!snapshot) throw new Error("Unexpected PR");
    return Promise.resolve(snapshot);
  });
  io.put.mockResolvedValue(
    Response.json(pending(top.headSha), { status: 202 }),
  );
  const confirm = () => {
    for (const [index, pull] of pulls.entries()) {
      routes.set(pullPath(pull.number), {
        ...pull,
        state: "closed",
        merged: true,
        merge_commit_sha: commits[index],
      });
    }
    io.main.mockResolvedValue(revision(300 + size - 1));
    routes.set(`${pullPath(top.pr)}/merge-async/${UUID}`, {
      status: "merged",
      details: { sha: commits.at(-1) },
    });
  };
  return { work, io, top, commits, confirm, snapshots };
}

export function candidate(stack = false) {
  const lower = { pr: 99, headSha: CI_HEAD };
  const upper = { pr: 100, headSha: TOP };
  const members = stack ? [lower, upper] : [lower];
  const work: MergeWork = {
    id: "MB-5",
    mode: stack ? "atomic" : "single",
    attempt: 2,
    revision: 3,
    kind: "dispatch",
    githubRequestId: null,
    members,
    prepared: {
      baseSha: CI_BASE,
      treeSha: TREE,
      stackNumber: stack ? 12 : null,
    },
  };
  const base = branch("main", CI_BASE);
  const identity = { base, number: 12, size: 3 };
  const bottom = {
    state: "open",
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    user: { login: "owner" },
    number: 99,
    base,
    head: branch("one", CI_HEAD),
    stack: stack ? { ...identity, position: 2 } : null,
  };
  const top = {
    ...bottom,
    number: 100,
    base: bottom.head,
    head: branch("two", TOP),
    stack: { ...identity, position: 3 },
  };
  const historical = {
    ...bottom,
    number: 97,
    state: "closed",
    merged_at: "earlier",
  };
  const native = {
    open: true,
    number: 12,
    base,
    pull_requests: [historical, bottom, top],
  };
  const first = green();
  const second = green();
  second.pr.number = 100;
  second.pr.head.sha = TOP;
  second.pr.base = bottom.head;
  if (second.pipeline === null) throw new Error("Missing test pipeline");
  second.pipeline.commit = TOP;
  second.pipeline.ref = "refs/pull/100/merge";
  second.pipeline.workflows.push({
    name: stackReceiptName(CI_BASE, members),
    state: "success",
  });
  const routes = new Map<string, unknown>([
    [`/repos/${REPOSITORY}/stacks/12`, native],
    [pullPath(99), bottom],
    [pullPath(100), top],
    [comparisonPath(CI_BASE, CI_HEAD), pair(CI_BASE)],
    [comparisonPath(CI_HEAD, TOP), pair(CI_HEAD)],
    [commitPath(TOP), { sha: TOP, tree: { sha: TREE } }],
    [commitPath(CI_HEAD), { sha: CI_HEAD, tree: { sha: TREE } }],
  ]);
  const io = {
    read: vi.fn((path: string) => Promise.resolve(routes.get(path))),
    snapshot: vi.fn((pr: number) =>
      Promise.resolve(pr === 99 ? first : second),
    ),
    main: vi.fn(() => Promise.resolve(CI_BASE)),
    put: vi.fn((_path: string, _body: string) =>
      Promise.resolve(
        Response.json(pending(stack ? TOP : CI_HEAD), { status: 202 }),
      ),
    ),
  };
  return { work, io, routes, first, second, top, bottom, native };
}

export function landed() {
  const fixture = candidate(true);
  const { work, routes, bottom, top, io } = fixture;
  work.kind = "reconcile";
  routes.set(pullPath(99), {
    ...bottom,
    merged: true,
    state: "closed",
    merge_commit_sha: FIRST,
  });
  routes.set(pullPath(100), {
    ...top,
    merged: true,
    state: "closed",
    merge_commit_sha: LAST,
  });
  routes.set(commitPath(FIRST), {
    sha: FIRST,
    tree: { sha: TREE },
    parents: [{ sha: CI_BASE }],
  });
  routes.set(commitPath(LAST), {
    sha: LAST,
    tree: { sha: TREE },
    parents: [{ sha: FIRST }],
  });
  io.main.mockResolvedValue(LAST);
  return fixture;
}
