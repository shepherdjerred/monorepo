import { z } from "zod";
import { defaultIntent, assertDefaultEdition } from "#shared/editions/scope.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { currentSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import { householdCaptionRequirements } from "#infrastructure/quality-guide/captions.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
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

/** Both native producers and maintenance must identify the same exact caption job. */
export function nativeSubtitleKey(
  assetId: string,
  target: SubtitleTarget,
  authority: string,
) {
  return `subtitle:${assetId}:${targetKey(target)}:${authority}`;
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
) {
  const targets: SubtitleTarget[] = [];
  const reasons: string[] = [];
  for (const policy of policies) {
    reasons.push(...policy.rules.protectedReasons);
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
  const requirements = policyRequirements(policies, audio ?? null);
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
    asset.state !== "published" ||
    asset.checksum === null ||
    ids.length === 0
  )
    reasons.push("subtitle_asset_not_authorized");
  if (
    asset.coverage.some(
      (item) => defaultIntent(item.media.intents)?.desiredPresence !== true,
    )
  )
    reasons.push("subtitle_intent_not_authorized");
  const unique = distinctSubtitleTargets(targets);
  // Both 0 values keep the digests already stored in queued subtitle jobs.
  const authority = snapshotHash({
    assetId,
    version: asset.version,
    checksum: asset.checksum,
    epoch: 0,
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
        epoch: 0,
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
  target: SubtitleTarget,
): boolean {
  if (
    !subtitleAccepted({
      subtitle,
      asset: work.asset,
      target,
      allowStaged: true,
    })
  )
    return false;
  if (subtitle.state === "installed") return true;
  if (reusableEmbeddedSubtitle(subtitle, work.asset)) return true;
  const binding = z
    .object({ targetAuthority: z.literal(work.authority) })
    .safeParse(subtitle.matchingEvidence);
  return binding.success;
}
export function subtitleTargetsReady(work: SubtitleWork): boolean {
  return (
    work.protectedReasons.length === 0 &&
    work.targets.every((target) =>
      work.asset.subtitles.some((subtitle) =>
        subtitleAccepted({ subtitle, asset: work.asset, target }),
      ),
    )
  );
}

export function assetOrIntentsChanged(
  current: {
    version: number;
    checksum: string | null;
    state: string;
    edition: string;
    coverage: readonly { edition: string; mediaId: string }[];
  },
  intents: readonly {
    mediaId: string;
    desiredPresence: boolean;
    generation: number;
  }[],
  asset: {
    version: number;
    checksum: string | null;
    coverage: readonly {
      mediaId: string;
      media: { intents: readonly { edition: string; generation: number }[] };
    }[];
  },
  ids: readonly string[],
): "asset_changed" | "intent_changed" | null {
  if (
    current.version !== asset.version ||
    current.checksum !== asset.checksum ||
    current.state !== "published" ||
    current.edition !== "default" ||
    current.coverage.length !== ids.length ||
    current.coverage.some(
      (c) => c.edition !== "default" || !ids.includes(c.mediaId),
    )
  )
    return "asset_changed";
  const generations = Object.fromEntries(
    asset.coverage.map((c) => [
      c.mediaId,
      defaultIntent(c.media.intents)?.generation,
    ]),
  );
  return intents.length !== ids.length ||
    intents.some(
      (i) => !i.desiredPresence || i.generation !== generations[i.mediaId],
    )
    ? "intent_changed"
    : null;
}
