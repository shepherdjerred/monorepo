import { expect, test } from "vitest";
import { MergeWorkSchema } from "@shepherdjerred/ops-model/merge.ts";
import { runMergeWork } from "#lib/merge/adapter.ts";
import { pullPath, resolveMembers } from "#lib/git-spice/merge-stack.ts";
import { sizedStack, UUID } from "./fixtures.ts";

test.each([5, 10, 15])(
  "verified %i-PR stack sends one top request and reconciles every ordered squash",
  async (size) => {
    const { work, io, top, commits, confirm } = sizedStack(size);
    const submitted = await resolveMembers(top.pr, true, io.read);
    expect(submitted).toStrictEqual(work.members);
    expect(submitted).toHaveLength(size);
    const proof = await runMergeWork(MergeWorkSchema.parse(work), io);
    expect(proof.kind).toBe("ready");
    if (proof.kind !== "ready") throw new Error("Stack verification failed");
    expect(io.put).not.toHaveBeenCalled();
    const dispatch = MergeWorkSchema.parse({
      ...work,
      kind: "dispatch",
      prepared: proof.prepared,
      revision: work.revision + 1,
    });
    expect(await runMergeWork(dispatch, io)).toEqual({
      kind: "submitted",
      githubRequestId: UUID,
    });
    expect(io.snapshot.mock.calls.map(([pr]) => pr)).toEqual(
      [...submitted, ...submitted].map((member) => member.pr),
    );
    expect(io.put.mock.calls).toEqual([
      [`${pullPath(top.pr)}/merge-async`, expect.stringContaining(top.headSha)],
    ]);
    confirm();
    const reconciliation = MergeWorkSchema.parse({
      ...dispatch,
      kind: "reconcile",
      githubRequestId: UUID,
      revision: dispatch.revision + 1,
    });
    const result = await runMergeWork(reconciliation, io);
    expect(result).toStrictEqual({ kind: "merged", commits });
    expect(new Set(commits).size).toBe(size);
    expect(io.put).toHaveBeenCalledTimes(1);
  },
);

test("a sixteenth member is refused at submission and at the worker boundary", async () => {
  const { io, work, top } = sizedStack(16);
  await expect(resolveMembers(top.pr, true, io.read)).rejects.toThrow("2–15");
  expect(MergeWorkSchema.safeParse(work).success).toBe(false);
  expect(io.put).not.toHaveBeenCalled();
});

test("a middle member moving between prepare and dispatch blocks the entire stack", async () => {
  const { io, work, snapshots } = sizedStack(15);
  const proof = await runMergeWork(work, io);
  if (proof.kind !== "ready") throw new Error("Stack verification failed");
  const middle = work.members.at(7);
  if (!middle) throw new Error("Expected PR");
  const snapshot = snapshots.get(middle.pr);
  if (!snapshot) throw new Error("Expected verification");
  snapshot.pr.head.sha = "e".repeat(40);
  const result = await runMergeWork(
    { ...work, kind: "dispatch", prepared: proof.prepared },
    io,
  );
  expect(result).toMatchObject({ kind: "needs-action", affectedPr: middle.pr });
  expect(io.put).not.toHaveBeenCalled();
});
