import nodePath from "node:path";
import { defaultScope, assertDefaultEdition } from "#shared/editions/scope.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { validatedSubtitleContent } from "./subtitles/validated-content.ts";
import { lockSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import {
  assetOrIntentsChanged,
  currentSubtitleWork,
  SubtitleWorkSchema,
} from "./subtitles/authority.ts";
import {
  claimedSubtitleDownload,
  hasUnsettledQuotaClaim,
} from "./subtitles/claims.ts";
import type { SubtitleTarget } from "#domain/subtitle-quality.ts";
import { z } from "zod";
import { recordsOwned } from "#infrastructure/runtime/record-ownership.ts";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import { isMachineLabelled } from "#integrations/subtitle-validation.ts";
import { evaluateSubtitle } from "#domain/subtitles.ts";
import type { MediaAutomationContext } from "./context.ts";
import {
  subtitleVersionMatches,
  subtitleMetadataMatches,
  regularDialogueRequirement,
} from "./subtitle-sources.ts";
import type {
  AssrtLookupInvocation,
  SubtitleSearch,
  SubtitleSource,
} from "#domain/subtitle-maintenance/provider.ts";
import {
  defaultSources,
  searchSubtitleProviders,
  validateProviderSubtitle,
  type SubtitleSourceLoader as Source,
} from "./subtitles/providers.ts";
import { serializable } from "./store.ts";
import type { SubtitleUpgradeV1 } from "#shared/subtitle-maintenance/score.ts";
import {
  findReusableSubtitleV1,
  subtitleCandidateWorkCurrentV1,
  subtitleScoreEvidenceV1,
  rejectedSubtitleChecksumsV1,
  assertSubtitleUpgradeOperationV1,
} from "./subtitles/upgrade.ts";
import { subtitleScoreReferenceV1 } from "#infrastructure/subtitle-maintenance/reference.ts";
import {
  subtitleSourceDecisionV1,
  recordSubtitleSourceRejectionV1,
  recordPostClaimSubtitleRejection,
} from "./subtitle-maintenance/source-policy.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

type Result = Awaited<ReturnType<MediaNetworkActivities["findMediaSubtitles"]>>;
type SubtitleAsset = Awaited<ReturnType<typeof loadAsset>>;
const blocked = (reason: string): Result => ({
  status: "blocked",
  subtitleId: null,
  reason,
});
const waiting = (reason: string): Result => ({
  status: "waiting",
  subtitleId: null,
  reason,
});
const obsolete = (reason: string): Result => ({
  status: "obsolete",
  subtitleId: null,
  reason,
});

async function loadAsset(context: MediaAutomationContext, assetId: string) {
  const asset = await context.db.libraryAsset.findUniqueOrThrow({
    where: { id: assetId },
    include: {
      coverage: {
        where: { current: true },
        include: {
          media: {
            include: {
              intents: { where: { edition: "default" } },
              parent: { include: { parent: true } },
            },
          },
        },
      },
    },
  });
  assertDefaultEdition(asset.edition);
  for (const coverage of asset.coverage) assertDefaultEdition(coverage.edition);
  return asset;
}

function recordRejection(
  context: MediaAutomationContext,
  input: Parameters<typeof recordPostClaimSubtitleRejection>[1],
) {
  return serializable(context.db, (tx) =>
    recordPostClaimSubtitleRejection(tx, input),
  );
}

async function persist(
  context: MediaAutomationContext,
  asset: SubtitleAsset,
  source: SubtitleSource,
  selection: SubtitleTarget & {
    providerId: string;
    targetAuthority: string;
    operationId: string;
    upgradeV1?: SubtitleUpgradeV1;
  },
): Promise<Result> {
  const { providerId, language } = selection;
  const query = searchInput(asset, selection);
  if (query === null) return blocked("source_identity_missing");
  const reject = async (reason: string) => {
    await recordRejection(context, {
      asset,
      providerId,
      language,
      operationId: selection.operationId,
      reason,
      scoreReferenceV1: query.scoreReferenceV1,
      filename: source.filename,
      description: source.description,
      forced: source.forced,
      hearingImpaired: source.hearingImpaired,
    });
    return waiting(reason);
  };
  if (!subtitleMetadataMatches(selection, source, true))
    return reject("subtitle_target_metadata_unproven");
  const validated = validateProviderSubtitle(
    source,
    ["zh-CN", "zh-Hans"].includes(language),
  );
  if (validated === null) return reject("subtitle_content_requires_review");
  const evaluation = evaluateSubtitle({
    requestedLanguage: language,
    actualLanguage: source.actualLanguage,
    exactMediaMatch: asset.owned && asset.coverage.length > 0,
    videoVersionMatch: subtitleVersionMatches(
      source.filename,
      asset.sourcePath ?? "",
    ),
    machineLabelled: isMachineLabelled(source.description),
    traditionalOnlyCharacters: validated.traditionalEvidence,
    simplifiedOnlyCharacters: validated.simplifiedEvidence,
    minimumSimplifiedEvidence: 5,
  });
  if (!evaluation.accepted) return reject(evaluation.reasons.join(","));
  return await serializable(context.db, async (tx) => {
    const ids = asset.coverage.map((coverage) => coverage.mediaId).sort();
    await lockDefaultScopes(
      tx,
      ids.map((id) => defaultScope(id)),
      { createMissing: false },
    );
    await lockEffectiveRequests(tx, ids);
    await lockSubtitlePolicies(tx);
    const work = await currentSubtitleWork(tx, asset.id);
    if (
      !subtitleCandidateWorkCurrentV1(
        work,
        selection,
        selection.targetAuthority,
        selection.upgradeV1,
      )
    )
      return obsolete("subtitle_target_changed");
    const existing = findReusableSubtitleV1(
      work,
      selection,
      selection.upgradeV1,
    );
    if (existing !== undefined)
      return { status: "found", subtitleId: existing.id, reason: null };
    const decision = subtitleSourceDecisionV1(source, {
      ...query,
      excludedChecksumsV1: rejectedSubtitleChecksumsV1(
        work,
        query.scoreReferenceV1,
      ),
    });
    if (!decision.accepted) {
      await recordSubtitleSourceRejectionV1(tx, {
        operationId: selection.operationId,
        asset: work.asset,
        providerId,
        language,
        source,
        decision,
      });
      const rejectionReason = z.string().parse(decision.reason);
      return decision.definitive
        ? waiting(rejectionReason)
        : blocked(rejectionReason);
    }
    const current = await tx.libraryAsset.findUniqueOrThrow({
      where: { id: asset.id },
      include: { coverage: { where: { current: true } } },
    });
    const intents = await tx.mediaIntent.findMany({
      where: { mediaId: { in: ids }, edition: "default" },
    });
    const changed = assetOrIntentsChanged(current, intents, asset, ids);
    if (changed !== null) return obsolete(changed);
    const claim = await claimedSubtitleDownload(
      tx,
      selection.operationId,
      providerId,
    );
    const subtitle = await tx.subtitleAsset.create({
      data: {
        assetId: asset.id,
        language,
        providerId,
        state: "validated",
        qualityStatus: "accepted",
        storageKind: "sidecar",
        ...validatedSubtitleContent(source, validated),
        videoChecksum: asset.checksum,
        videoVersion: asset.version,
        matchingEvidence: {
          operationId: selection.operationId,
          ...claim,
          ...subtitleScoreEvidenceV1(source),
          ...regularDialogueRequirement(selection, source),
          assetVersion: asset.version,
          ...(source.catalogEvidenceV1 === undefined
            ? {}
            : { catalogEvidenceV1: source.catalogEvidenceV1 }),
          assetChecksum: asset.checksum,
          exactMediaMatch: true,
          videoVersionMatch: true,
          ...legacyRecoveryEpoch,
          targetAuthority: selection.targetAuthority,
          target: {
            language,
            ...(selection.forced === undefined
              ? {}
              : { forced: selection.forced }),
            ...(selection.hearingImpaired === undefined
              ? {}
              : { hearingImpaired: selection.hearingImpaired }),
          },
          generations: Object.fromEntries(
            intents.map((intent) => [intent.mediaId, intent.generation]),
          ),
        },
      },
    });
    return { status: "found", subtitleId: subtitle.id, reason: null };
  });
}

function searchInput(
  asset: SubtitleAsset,
  input: SubtitleTarget & {
    operationId: string;
    upgradeV1?: SubtitleUpgradeV1;
  },
): SubtitleSearch | null {
  const media = asset.coverage[0]?.media;
  if (media === undefined || asset.sourcePath === null) return null;
  const scoreReference = subtitleScoreReferenceV1(asset);
  return {
    operationId: input.operationId,
    assetIdV1: asset.id,
    sourceFilename: nodePath.basename(asset.sourcePath),
    query: media.title,
    ...(input.upgradeV1 === undefined ? {} : { upgradeV1: input.upgradeV1 }),
    ...(scoreReference === null ? {} : { scoreReferenceV1: scoreReference }),
    language: input.language,
    ...(input.forced === undefined ? {} : { forced: input.forced }),
    ...(input.hearingImpaired === undefined
      ? {}
      : { hearingImpaired: input.hearingImpaired }),
    ...(media.seasonNumber === null ? {} : { season: media.seasonNumber }),
    ...(media.episodeNumber === null ? {} : { episode: media.episodeNumber }),
  };
}

async function search(
  context: MediaAutomationContext,
  asset: SubtitleAsset,
  input: SubtitleTarget & {
    operationId: string;
    assetId: string;
    language: string;
    targetAuthority: string;
    upgradeV1?: SubtitleUpgradeV1;
    assrtLookupInvocation: AssrtLookupInvocation;
  },
  sources: Readonly<Record<string, Source>>,
): Promise<Result> {
  const { assrtLookupInvocation, ...selection } = input;
  const query = searchInput(asset, selection);
  return query === null
    ? blocked("source_identity_missing")
    : searchSubtitleProviders(
        context,
        { ...query, assrtLookupInvocation },
        sources,
        {
          persist: (source, providerId) =>
            persist(context, asset, source, { ...selection, providerId }),
          onRejected: async (rejection) => {
            await recordRejection(context, {
              asset,
              language: selection.language,
              operationId: selection.operationId,
              scoreReferenceV1: query.scoreReferenceV1,
              ...rejection,
            });
          },
        },
      );
}

export function createSubtitleActivities(
  context: MediaAutomationContext,
  sources: Readonly<Record<string, Source>> = defaultSources,
): Pick<MediaNetworkActivities, "findMediaSubtitles"> {
  return {
    async findMediaSubtitles(input) {
      const execution = context.watchExecution();
      const assrtLookupInvocation = {
        signal: execution.signal,
        observed: { wall: Date.now(), monotonic: performance.now() },
      };
      z.string()
        .regex(/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/u)
        .parse(input.language);
      if (!(await context.gates.acquisition()))
        return blocked("acquisition_disabled");
      const asset = await loadAsset(context, input.assetId);
      if (
        !(await recordsOwned(context.db, {
          mediaIds: asset.coverage.map((item) => item.mediaId),
          assetIds: [asset.id],
        }))
      )
        return blocked("record_ownership_unconfirmed");
      if (
        !asset.owned ||
        asset.checksum === null ||
        asset.state !== "published" ||
        asset.coverage.length === 0
      )
        return obsolete("asset_not_current");
      SubtitleWorkSchema.parse(input);
      const target: SubtitleTarget = {
        language: input.language,
        ...(input.forced === undefined ? {} : { forced: input.forced }),
        hearingImpaired: input.hearingImpaired ?? "any",
      };
      const work = await currentSubtitleWork(context.db, asset.id);
      if (work.protectedReasons.length > 0)
        return blocked(work.protectedReasons.join(","));
      if (
        !subtitleCandidateWorkCurrentV1(
          work,
          target,
          input.targetAuthority ?? work.authority,
          input.upgradeV1,
        )
      )
        return obsolete("subtitle_target_changed");
      const operation = await context.db.operation.findUniqueOrThrow({
        where: { id: input.operationId },
      });
      assertSubtitleUpgradeOperationV1(operation.payload, input);
      const accepted = findReusableSubtitleV1(work, target, input.upgradeV1);
      if (accepted !== undefined)
        return { status: "found", subtitleId: accepted.id, reason: null };
      return (await hasUnsettledQuotaClaim(
        context.db,
        operation,
        target.language,
      ))
        ? blocked("subtitle_download_outcome_unknown")
        : await search(
            context,
            asset,
            {
              ...input,
              ...target,
              targetAuthority: work.authority,
              assrtLookupInvocation,
            },
            sources,
          );
    },
  };
}
