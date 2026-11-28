import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { MediaOperation } from "#shared/automation.ts";
import type { CapturedSeriesPackV1 } from "#shared/acquisition/series-pack-v1.ts";
import { parseSeriesSeasonSetV1 } from "#domain/acquisition-identity/series-season-set.ts";
import { recordSeriesPackSelectionV1 } from "#infrastructure/acquisition-identity/series-pack/selection.ts";
import { canClaimCoverage } from "#automation/acquisition-management/reservation-coverage.ts";
import { assessSeriesPackV1 } from "./assessment.ts";

export class RankedCandidateUnavailable extends Error {}

/** Undefined preserves selected-source behavior. Null is a ranked non-pack release. */
export type RankedPack = CapturedSeriesPackV1 | null | undefined;

export async function previewRankedPack(
  context: MediaAutomationContext,
  input: MediaOperation,
  releaseId: string,
) {
  const release = await context.db.releaseCandidate.findUniqueOrThrow({
    where: { id: releaseId },
    select: { title: true },
  });
  const syntax = parseSeriesSeasonSetV1(release.title);
  if (syntax.status === "not_applicable") return null;
  if (syntax.status !== "resolved")
    throw new RankedCandidateUnavailable(
      "Ranked pack has no unique season range",
    );
  const parent = await assessSeriesPackV1(context, {
    releaseId,
    primaryMediaId: input.mediaId,
  });
  return parent.captured;
}

export async function assertRankedPackCoverage(
  tx: Prisma.TransactionClient,
  pack: RankedPack,
  coverage: Parameters<typeof canClaimCoverage>[1],
) {
  if (pack != null && !(await canClaimCoverage(tx, coverage)))
    throw new RankedCandidateUnavailable("Pack coverage cannot be claimed");
}

export async function recordRankedPackSelection(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  input: MediaOperation,
  pack: RankedPack,
) {
  if (pack == null) return;
  const invocation = context.libraryManagement;
  if (invocation === undefined)
    throw new Error("Ranked pack needs its original acquisition invocation");
  await recordSeriesPackSelectionV1(
    tx,
    {
      operationId: input.operationId,
      primaryMediaId: input.mediaId,
      generation: input.generation,
      captured: pack,
    },
    invocation,
  );
}
