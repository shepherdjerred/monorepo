import { expect, test } from "vitest";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { settleReplacedRollback } from "./terminal-subtitle-test-support.ts";
import {
  applySecondNativeRecovery,
  prepareSecondRestore,
  removedNativeRecoveryHarness,
} from "./terminal-test-support.ts";
import { nativeLocalPath, prepareNativeFiles } from "./files.ts";
import { applyPreparedNative } from "./apply.ts";

const { harness, fixture: runFixture } = removedNativeRecoveryHarness();
function fixture(cleanup = false) {
  return runFixture(
    settleReplacedRollback(
      harness.database(),
      harness.context().cipher,
      cleanup,
    ),
  );
}

test.each([false, true])(
  "actual rollback then validated replacement permits native restoration without adopting its archive (cleaned=%s)",
  async (cleanup) => {
    const f = await fixture(cleanup);
    const db = harness.database();
    const row = await db.subtitleReplacement.findFirstOrThrow({
      where: { assetId: f.asset.id },
      include: { receipt: true },
    });
    const historical = await db.subtitleAsset.findUniqueOrThrow({
      where: { id: row.oldSubtitleId },
    });
    const approval = await f.review();
    await f.observe();
    await f.activities.applyNativeRecoveryFiles({
      planId: f.planId,
      operationId: z.uuid().parse(approval.operationId),
    });
    expect(
      await db.subtitleAsset.findUniqueOrThrow({
        where: { id: row.oldSubtitleId },
      }),
    ).toEqual(historical);
    expect(
      await db.subtitleAsset.findUniqueOrThrow({
        where: { id: row.candidateSubtitleId },
      }),
    ).toMatchObject({
      state: "installed",
      qualityStatus: "accepted",
      ownershipEpoch: 1,
    });
    expect(
      await db.subtitleReplacement.findUniqueOrThrow({
        where: { id: row.id },
        include: { receipt: true },
      }),
    ).toEqual(row);
  },
);

test("a replaced rollback subtitle archive mutated after proof prevents native authority", async () => {
  const f = await fixture();
  const db = harness.database();
  const approval = await f.review();
  await f.observe();
  const prepared = await prepareNativeFiles(f.context, {
    planId: f.planId,
    operationId: z.uuid().parse(approval.operationId),
  });
  const replacement = await db.subtitleReplacement.findFirstOrThrow({
    where: { assetId: f.asset.id },
  });
  const old = await db.subtitleAsset.findUniqueOrThrow({
    where: { id: replacement.oldSubtitleId },
  });
  await writeFile(
    nativeLocalPath(f.context, z.string().parse(old.path)),
    "changed retained caption bytes",
  );
  await expect(
    applyPreparedNative(
      f.context,
      { planId: f.planId, operationId: z.uuid().parse(approval.operationId) },
      prepared,
    ),
  ).rejects.toThrow("Media file identity changed after verification");
  expect(
    await db.nativeRecoveryReceipt.count({ where: { planId: f.planId } }),
  ).toBe(0);
  expect(
    await db.subtitleAsset.findUniqueOrThrow({
      where: { id: replacement.candidateSubtitleId },
    }),
  ).toMatchObject({ ownershipEpoch: 0 });
});

test("replacement quality and exact subtitle bindings survive another native restore", async () => {
  const f = await fixture();
  const db = harness.database();
  const first = await f.review();
  await f.observe();
  await f.activities.applyNativeRecoveryFiles({
    planId: f.planId,
    operationId: z.uuid().parse(first.operationId),
  });
  const replacement = await db.subtitleReplacement.findFirstOrThrow({
    where: { assetId: f.asset.id },
  });
  const firstSubtitle = await db.subtitleAsset.findUniqueOrThrow({
    where: { id: replacement.candidateSubtitleId },
  });
  const archive = await db.subtitleAsset.findUniqueOrThrow({
    where: { id: replacement.oldSubtitleId },
  });
  const { restore, runtime } = await prepareSecondRestore(db, f, {
    reason: "Repeated restore after exact caption replacement",
    serverMachineId: z.string().parse(f.file.context.serverMachineId),
  });
  await applySecondNativeRecovery(f, restore.id, runtime.version);
  expect(
    await db.subtitleAsset.findUniqueOrThrow({
      where: { id: replacement.candidateSubtitleId },
    }),
  ).toMatchObject({
    state: "installed",
    ownershipEpoch: 2,
    version: firstSubtitle.version + 1,
    videoVersion: z.int().parse(firstSubtitle.videoVersion) + 1,
    qualityStatus: firstSubtitle.qualityStatus,
    provenance: firstSubtitle.provenance,
    checksum: firstSubtitle.checksum,
  });
  expect(
    await db.subtitleAsset.findUniqueOrThrow({
      where: { id: replacement.oldSubtitleId },
    }),
  ).toEqual(archive);
  expect(
    await db.subtitleReplacement.findUniqueOrThrow({
      where: { id: replacement.id },
    }),
  ).toEqual(replacement);
});
