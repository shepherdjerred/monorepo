import { expect, test } from "vitest";
import { FilePlanSchema } from "#automation/files/types.ts";
import { lockPublicationSnapshots } from "./locked-snapshots.ts";
import { readLockedPublicationSnapshot } from "./queried-snapshots.ts";
import { publicationProofTestHarness } from "./test-support.ts";

const harness = publicationProofTestHarness();

test("queried publication snapshots require their live transaction and exact locked assets", async () => {
  const { db, f, acquired } = await harness.stageFixture({ publish: true });
  const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: acquired.attempt.id },
  });
  const plan = FilePlanSchema.parse(attempt.filePlan);
  const entry = plan[0];
  if (entry === undefined)
    throw new Error("Actual publication omitted its plan");
  const scope = {
    attemptId: attempt.id,
    mediaIds: attempt.mediaIds,
    entries: plan.map((item) => ({ entry: item })),
  };
  const completed = await db.$transaction(async (tx) => {
    const token = await lockPublicationSnapshots(tx, scope);
    const first = await readLockedPublicationSnapshot(tx, entry.assetId, token);
    expect(first.coverage).toEqual([
      { mediaId: f.media.id, edition: "default", current: true },
    ]);
    const coverage = first.coverage[0];
    if (coverage === undefined)
      throw new Error("Actual snapshot omitted coverage");
    coverage.current = false;
    const repeated = await readLockedPublicationSnapshot(
      tx,
      entry.assetId,
      token,
    );
    expect(repeated.coverage[0]?.current).toBe(true);
    await expect(
      readLockedPublicationSnapshot(tx, crypto.randomUUID(), token),
    ).rejects.toThrow("another transaction, allowance or locked scope");
    await expect(
      readLockedPublicationSnapshot(tx, entry.assetId, {
        transaction: tx,
      }),
    ).rejects.toThrow("another transaction, allowance or locked scope");
    await db.$transaction((other) =>
      expect(
        readLockedPublicationSnapshot(other, entry.assetId, token),
      ).rejects.toThrow("another transaction, allowance or locked scope"),
    );
    return { tx, token };
  });
  await expect(
    readLockedPublicationSnapshot(completed.tx, entry.assetId, completed.token),
  ).rejects.toThrow();
}, 60_000);
