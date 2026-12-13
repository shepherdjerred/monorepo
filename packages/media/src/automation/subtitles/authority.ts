import { z } from "zod";
import { defaultIntent, assertDefaultEdition } from "#shared/editions/scope.ts";
import { Prisma } from "#generated/prisma/client.ts";
import { currentSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import { householdCaptionRequirements } from "#infrastructure/quality-guide/captions.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import {
  subtitleAccepted,
  type SubtitleQuality,
  type SubtitleTarget,
  type SubtitleVideo,
} from "#domain/subtitle-quality.ts";
import { reusableEmbeddedSubtitle } from "./embedded.ts";
import {
  hasPendingSeriesPackPublicationV1,
  SERIES_PACK_PUBLICATION_PENDING,
} from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";

export const SubtitleTargetSchema = z.object({
  language: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/u),
  forced: z.boolean().optional(),
  hearingImpaired: z.enum(["required", "excluded", "any"]).optional(),
});
export const SubtitleWorkSchema = SubtitleTargetSchema.extend({
  targetAuthority: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
});
export function targetKey(target: SubtitleTarget): string {
  return `${target.language}:${target.forced === undefined ? "any" : target.forced ? "forced" : "regular"}:${target.hearingImpaired ?? "any"}`;
}

function movieSubtitlePrefix(assetId: string, target: SubtitleTarget) {
  return `movie-subtitle-v4:${assetId}:${targetKey(target)}:`;
}

/** Both native producers and maintenance must identify the same exact caption job. */
export function nativeSubtitleKey(
  kind: "acquire_subtitles" | "acquire_movie_subtitles_v4",
  assetId: string,
  target: SubtitleTarget,
  authority: string,
) {
  return kind === "acquire_movie_subtitles_v4"
    ? movieSubtitlePrefix(assetId, target) + authority
    : `subtitle:${assetId}:${targetKey(target)}:${authority}`;
}

/** The generic sweep cannot derive the scoped movie authority. Match the exact
 * file and caption target in this epoch, leaving unrelated languages eligible. */
export async function scopedMovieJobPending(
  tx: Prisma.TransactionClient,
  asset: { id: string; coverage: readonly { media: { kind: string } }[] },
  target: SubtitleTarget,
  epoch: number,
) {
  if (asset.coverage[0]?.media.kind !== "movie") return false;
  const job = await tx.operation.findFirst({
    where: {
      kind: "acquire_movie_subtitles_v4",
      targetId: asset.id,
      idempotencyKey: { startsWith: movieSubtitlePrefix(asset.id, target) },
      payload: { path: ["recoveryEpoch"], equals: epoch },
      OR: [
        { status: { in: ["queued", "running"] } },
        {
          status: { in: ["reconciling", "failed"] },
          result: { path: ["subtitleDownload"], not: Prisma.AnyNull },
        },
      ],
    },
    select: { id: true },
  });
  return job !== null;
}

export type SubtitleWork = {
  asset: SubtitleVideo & {
    properties: unknown;
    subtitles: (SubtitleQuality & {
      id: string;
      providerId: string;
      matchingEvidence: unknown;
    })[];
  };
  targets: SubtitleTarget[];
  authority: string;
  protectedReasons: string[];
};

export function distinctSubtitleTargets(targets: SubtitleTarget[]) {
  const distinct = [
    ...new Map(targets.map((target) => [targetKey(target), target])).values(),
  ];
  return distinct
    .filter(
      (target) =>
        target.forced !== undefined ||
        !distinct.some(
          (other) =>
            other.language === target.language && other.forced !== undefined,
        ),
    )
    .filter(
      (target) =>
        target.hearingImpaired !== "any" ||
        !distinct.some(
          (other) =>
            other.language === target.language &&
            other.forced === target.forced &&
            other.hearingImpaired !== "any",
        ),
    )
    .sort((a, b) => targetKey(a).localeCompare(targetKey(b)));
}

export function policyRequirements(
  policies: Awaited<ReturnType<typeof currentSubtitlePolicies>>,
  audio: string[] | null,
  epoch: number,
) {
  const targets: SubtitleTarget[] = [];
  const reasons: string[] = [];
  for (const policy of policies) {
    reasons.push(...policy.rules.protectedReasons);
    if (policy.recoveryEpoch !== epoch)
      reasons.push("subtitle_policy_epoch_unconfirmed");
    for (const target of policy.rules.targets) {
      if (audio === null && target.audio !== "any") {
        reasons.push("subtitle_audio_evidence_unknown");
        continue;
      }
      const matches = audio?.includes(target.audioLanguage) === true;
      if (
        (matches && target.audio === "exclude_matching") ||
        (!matches && target.audio === "only_matching")
      )
        continue;
      targets.push({
        language: target.language,
        forced: target.forced,
        hearingImpaired: target.hearingImpaired,
      });
    }
  }
  return { targets, reasons };
}

type AssetCoverageItem = Prisma.LibraryAssetGetPayload<{
  include: {
    coverage: {
      include: {
        media: {
          include: {
            intents: { include: { profile: true } };
            parent: { include: { parent: true } };
          };
        };
      };
    };
  };
}>["coverage"][number];

type HouseholdBindingRecord = {
  mediaId: string;
  profileId?: string;
  profileVersion?: number;
  originalLanguage?: string | null;
  enabled?: boolean;
};

async function readCoverageHouseholdRequirements(
  tx: Prisma.TransactionClient,
  coverage: readonly AssetCoverageItem[],
  targets: SubtitleTarget[],
  reasons: string[],
) {
  const household: HouseholdBindingRecord[] = [];
  for (const { media } of coverage) {
    const series =
      media.parent?.kind === "series" ? media.parent : media.parent?.parent;
    const requirement = await householdCaptionRequirements(
      tx,
      defaultIntent(media.intents)?.profile ?? null,
      media.originalLanguage ?? series?.originalLanguage ?? null,
    );
    targets.push(...requirement.targets);
    reasons.push(...requirement.reasons);
    household.push({ mediaId: media.id, ...requirement.binding });
  }
  return household;
}

/** The digest excludes subtitle progress; one completed target cannot obsolete its sibling. */
export async function currentSubtitleWork(
  tx: Prisma.TransactionClient,
  assetId: string,
  epoch: number,
) {
  const asset = await tx.libraryAsset.findUniqueOrThrow({
    where: { id: assetId },
    include: {
      subtitles: true,
      coverage: {
        where: { current: true },
        include: {
          media: {
            include: {
              intents: {
                where: { edition: "default" },
                include: { profile: true },
              },
              parent: { include: { parent: true } },
            },
          },
        },
      },
    },
  });
  assertDefaultEdition(asset.edition);
  for (const coverage of asset.coverage) assertDefaultEdition(coverage.edition);
  const ids = asset.coverage.map((item) => item.mediaId).sort();
  const policies = await currentSubtitlePolicies(tx, ids);
  const requests = await tx.mediaRequest.findMany({
    where: {
      mediaId: { in: ids },
      ...effectiveRequestWhere,
      edition: "default",
    },
    orderBy: { id: "asc" },
  });
  const properties = z
    .object({ audioLanguages: z.array(z.string()).optional() })
    .parse(asset.properties);
  const languages = properties.audioLanguages ?? [];
  const audio = languages.length > 0 ? languages : null;
  const targets: SubtitleTarget[] = requests.flatMap((request) =>
    request.subtitleLanguages.map((language) => ({
      language,
      hearingImpaired: "any" as const,
    })),
  );
  const requirements = policyRequirements(policies, audio ?? null, epoch);
  const { reasons } = requirements;
  const household = await readCoverageHouseholdRequirements(
    tx,
    asset.coverage,
    targets,
    reasons,
  );
  if (
    await hasPendingSeriesPackPublicationV1(tx, {
      mediaIds: ids,
      assetIds: [assetId],
    })
  )
    reasons.push(SERIES_PACK_PUBLICATION_PENDING);
  targets.push(...requirements.targets);
  if (
    !asset.owned ||
    asset.ownershipEpoch !== epoch ||
    asset.state !== "published" ||
    asset.checksum === null ||
    ids.length === 0
  )
    reasons.push("subtitle_asset_not_authorized");
  if (
    asset.coverage.some(
      (item) =>
        defaultIntent(item.media.intents)?.desiredPresence !== true ||
        defaultIntent(item.media.intents)?.automationEpoch !== epoch,
    )
  )
    reasons.push("subtitle_intent_not_authorized");
  const unique = distinctSubtitleTargets(targets);
  const authority = snapshotHash({
    assetId,
    version: asset.version,
    checksum: asset.checksum,
    epoch,
    audio,
    household: household.sort((a, b) => a.mediaId.localeCompare(b.mediaId)),
    coverage: asset.coverage
      .map((item) => ({
        mediaId: item.mediaId,
        generation: defaultIntent(item.media.intents)?.generation ?? null,
      }))
      .sort((a, b) => a.mediaId.localeCompare(b.mediaId)),
    policies: policies
      .map((policy) => ({
        mediaId: policy.mediaId,
        id: policy.id,
        version: policy.version,
        epoch: policy.recoveryEpoch,
      }))
      .sort((a, b) => a.mediaId.localeCompare(b.mediaId)),
    requests: requests.map((request) => ({
      id: request.id,
      version: request.version,
      languages: request.subtitleLanguages,
    })),
    targets: unique,
    reasons: [...new Set(reasons)].sort(),
  });
  return {
    asset,
    targets: unique,
    authority,
    protectedReasons: [...new Set(reasons)],
  };
}

export function targetRequired(
  work: Pick<SubtitleWork, "targets">,
  target: SubtitleTarget,
): boolean {
  return work.targets.some(
    (required) => targetKey(required) === targetKey(target),
  );
}
export function reusableSubtitle(
  subtitle: Awaited<
    ReturnType<typeof currentSubtitleWork>
  >["asset"]["subtitles"][number],
  work: Pick<SubtitleWork, "asset" | "authority">,
  epoch: number,
  target: SubtitleTarget,
): boolean {
  if (
    !subtitleAccepted({
      subtitle,
      asset: work.asset,
      epoch,
      target,
      allowStaged: true,
    })
  )
    return false;
  if (subtitle.state === "installed") return true;
  if (
    z
      .object({ replacementFor: z.unknown() })
      .safeParse(subtitle.matchingEvidence).success
  )
    return false;
  if (reusableEmbeddedSubtitle(subtitle, work.asset)) return true;
  const binding = z
    .object({ targetAuthority: z.literal(work.authority) })
    .safeParse(subtitle.matchingEvidence);
  return binding.success;
}
export function subtitleTargetsReady(
  work: SubtitleWork,
  epoch: number,
): boolean {
  return (
    work.protectedReasons.length === 0 &&
    work.targets.every((target) =>
      work.asset.subtitles.some((subtitle) =>
        subtitleAccepted({ subtitle, asset: work.asset, epoch, target }),
      ),
    )
  );
}
