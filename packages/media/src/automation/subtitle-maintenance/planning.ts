import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import {
  subtitleAccepted,
  type SubtitleTarget,
} from "#domain/subtitle-quality.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import { hasUnresolvedSubtitleClaim } from "#automation/subtitles/claims.ts";
import {
  currentSubtitleUpgradeScoreV1,
  subtitleSearchDueV1,
} from "#domain/subtitle-maintenance/policy.ts";
import {
  nativeSubtitleKey,
  targetKey,
} from "#automation/subtitles/authority.ts";
import {
  SubtitleMaintenanceJobV1Schema,
  type SubtitleMaintenanceModeV1,
  type SubtitleMaintenanceJobV1,
} from "#shared/subtitle-maintenance/activities.ts";
import type { maintenanceWorkV1, maintenanceScopeV1 } from "./work.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

export function nativeSubtitleMaintenanceInputV1(
  job: SubtitleMaintenanceJobV1,
) {
  return job;
}

type PlanInput = {
  work: Awaited<ReturnType<typeof maintenanceWorkV1>>;
  resolved: Awaited<ReturnType<typeof maintenanceScopeV1>>;
  target: SubtitleTarget;
  mode: SubtitleMaintenanceModeV1;
  now: Date;
};
function currentCaptions(input: PlanInput) {
  return input.work.asset.subtitles.filter((subtitle) =>
    subtitleAccepted({
      subtitle,
      asset: input.work.asset,
      target: input.target,
    }),
  );
}
function upgradeCaption(input: PlanInput) {
  return input.mode === "upgrade"
    ? currentCaptions(input)
        .filter(
          (subtitle) =>
            subtitle.storageKind === "sidecar" && subtitle.checksum !== null,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
    : undefined;
}
const DownloadClaim = z.object({ subtitleDownload: z.unknown() });

async function unresolvedDownload(
  tx: Prisma.TransactionClient,
  previous: { id: string; status: string; result: unknown } | null,
  assetId: string,
) {
  if (previous === null) return false;
  if (previous.status === "reconciling") return true;
  if (!DownloadClaim.safeParse(previous.result).success) return false;
  return (
    (await tx.subtitleAsset.count({
      where: {
        assetId,
        qualityStatus: "rejected",
        matchingEvidence: { path: ["operationId"], equals: previous.id },
      },
    })) === 0
  );
}
async function wantedTargetCovered(
  tx: Prisma.TransactionClient,
  input: PlanInput,
) {
  const { work, target } = input;
  if (currentCaptions(input).length > 0) return true;
  // Native acquisition polls independently. Its journal predates maintenance history.
  const idempotencyKey = nativeSubtitleKey(
    "acquire_subtitles",
    work.asset.id,
    target,
    work.authority,
  );
  const native = await tx.operation.findUnique({
    where: { idempotencyKey },
    select: { id: true, status: true, result: true },
  });
  if (native?.status === "queued" || native?.status === "running") return true;
  // The native job may have stopped before it made any claim.
  if (
    native !== null &&
    DownloadClaim.safeParse(native.result).success &&
    (await unresolvedDownload(tx, native, work.asset.id))
  )
    return true;
  return hasUnresolvedSubtitleClaim(tx, work.asset.id, {
    target,
  });
}

function maintenanceKey(
  input: PlanInput,
  old: ReturnType<typeof upgradeCaption>,
) {
  const { work, mode, target } = input;
  return snapshotHash({
    assetId: work.asset.id,
    version: work.asset.version,
    checksum: work.asset.checksum,
    // Keeps the keys of jobs planned before the markers were removed.
    epoch: 0,
    authority: work.authority,
    target: targetKey(target),
    mode,
    oldId: old?.id ?? null,
    oldVersion: old?.version ?? null,
  });
}
function maintenanceJob(
  input: PlanInput,
  old: ReturnType<typeof upgradeCaption>,
  score: ReturnType<typeof currentSubtitleUpgradeScoreV1>,
) {
  return SubtitleMaintenanceJobV1Schema.parse({
    operationId: crypto.randomUUID(),
    assetId: input.work.asset.id,
    ...input.target,
    ...legacyRecoveryEpoch,
    targetAuthority: input.work.authority,
    ...(old === undefined || score === null
      ? {}
      : {
          upgradeV1: {
            oldSubtitleId: old.id,
            oldVersion: old.version,
            oldChecksum: old.checksum,
            minimumScore: score,
          },
        }),
  });
}
export async function planSubtitleTargetV1(
  tx: Prisma.TransactionClient,
  input: PlanInput,
) {
  const { work, mode, now, target } = input;
  if (mode === "wanted" && (await wantedTargetCovered(tx, input))) return null;
  const old = upgradeCaption(input);
  const score =
    old === undefined ? null : currentSubtitleUpgradeScoreV1({ ...old, now });
  if (mode === "upgrade" && (old === undefined || score === null)) return null;
  const key = maintenanceKey(input, old);
  const historyWhere = {
    kind: "subtitle_maintenance_search",
    payload: { path: ["key"], equals: key },
  };
  const first = await tx.applicationEvent.findFirst({
    where: historyWhere,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const last = await tx.applicationEvent.findFirst({
    where: historyWhere,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const previous =
    last === null
      ? null
      : await tx.operation.findUniqueOrThrow({
          where: {
            id: z.object({ operationId: z.uuid() }).parse(last.payload)
              .operationId,
          },
        });
  if (previous !== null && ["queued", "running"].includes(previous.status))
    return SubtitleMaintenanceJobV1Schema.parse(
      z.object({ job: SubtitleMaintenanceJobV1Schema }).parse(previous.payload)
        .job,
    );
  if (await unresolvedDownload(tx, previous, work.asset.id)) return null;
  if (
    !subtitleSearchDueV1({
      mode,
      now,
      firstAttempt: first?.createdAt ?? null,
      lastAttempt: last?.createdAt ?? null,
    })
  )
    return null;
  const job = maintenanceJob(input, old, score);
  const operationId = job.operationId;
  const kind = "acquire_subtitles";
  await tx.operation.create({
    data: {
      id: operationId,
      kind,
      targetId: job.assetId,
      idempotencyKey: `subtitle-maintenance-v1:${key}:${previous?.id ?? "initial"}`,
      payload: z
        .record(z.string(), z.json())
        .parse({ ...nativeSubtitleMaintenanceInputV1(job), kind, job }),
      createdAt: now,
    },
  });
  await tx.applicationEvent.create({
    data: {
      kind: "subtitle_maintenance_search",
      payload: {
        schemaVersion: 1,
        key,
        mode,
        operationId,
        assetId: job.assetId,
        target: targetKey(target),
      },
      createdAt: now,
    },
  });
  return job;
}
