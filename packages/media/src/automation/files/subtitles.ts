import { assertDefaultPhysicalAsset } from "#infrastructure/runtime/default-edition.ts";
import { storedFilePath } from "./paths/locations.ts";
import { z } from "zod";
import {
  FileGuardError,
  GenerationsSchema,
  type FileContext,
  type Transaction,
} from "./types.ts";
import { lockMedia } from "./guards.ts";
import { assertPublicationUnfenced } from "#automation/publication-proof/fence.ts";
import { fileOperations } from "./file-operations.ts";
import { queueLifecycleNotifications } from "#automation/notifications/events.ts";
import { subtitleAccepted } from "#domain/subtitle-quality.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { lockSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import {
  assertSubtitleTarget,
  installedEmbeddedEvidence,
} from "#automation/subtitles/install-authority.ts";
import { subtitleTargetsReady } from "#automation/subtitles/authority.ts";
import { stageSubtitleContent } from "./subtitle-lifecycle/content.ts";
import {
  publicationActiveGuard,
  publicationInvocation,
  requirePublicationExecution,
} from "#automation/publication-proof/invocation.ts";

async function priorSidecarChecksum(
  tx: Transaction,
  assetId: string,
  subtitleId: string,
  storedPath: string,
) {
  const prior = await tx.subtitleAsset.findFirst({
    where: {
      assetId,
      id: { not: subtitleId },
      storageKind: "sidecar",
      path: storedPath,
      state: { in: ["installed", "replaced"] },
      checksum: { not: null },
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    select: { checksum: true },
  });
  return prior?.checksum ?? undefined;
}

async function markSupersededSidecars(
  tx: Transaction,
  assetId: string,
  subtitleId: string,
  storedPath: string,
) {
  await tx.subtitleAsset.updateMany({
    where: {
      assetId,
      id: { not: subtitleId },
      storageKind: "sidecar",
      path: storedPath,
      state: "installed",
    },
    data: { state: "replaced", version: { increment: 1 } },
  });
}

async function notifySubtitleReady(
  tx: Transaction,
  input: {
    operationId: string;
    subtitleId: string;
    assetId: string;
    language: string;
    mediaIds: readonly string[];
    evidence: {
      assetVersion: number;
      assetChecksum: string;
      generations: Readonly<Record<string, number>>;
    };
  },
) {
  const work = await assertSubtitleTarget(tx, {
    operationId: input.operationId,
    subtitleId: input.subtitleId,
  });
  if (work.targets.length === 0 || !subtitleTargetsReady(work)) return;
  await queueLifecycleNotifications(tx, {
    key: `subtitle-installed:${input.subtitleId}:${String(input.evidence.assetVersion)}`,
    kind: "subtitles_ready",
    items: input.mediaIds.map((mediaId) => ({
      mediaId,
      generation: z.number().int().parse(input.evidence.generations[mediaId]),
      assetId: input.assetId,
      assetVersion: input.evidence.assetVersion,
      assetChecksum: input.evidence.assetChecksum,
      subtitleId: input.subtitleId,
      language: input.language,
    })),
  });
}

export async function installSubtitle(
  initialContext: FileContext,
  subtitleId: string,
  operationId: string,
): Promise<void> {
  let context = initialContext;
  const execution = context.publicationExecution?.();
  execution?.signal.throwIfAborted();
  z.string()
    .regex(/^[\w-]{1,100}$/u)
    .parse(subtitleId);
  const subtitle = await context.db.subtitleAsset.findUniqueOrThrow({
    where: { id: subtitleId },
    include: { asset: { include: { coverage: { where: { current: true } } } } },
  });
  if (subtitle.storageKind === "embedded" || subtitle.state === "installed") {
    await context.db.$transaction(async (tx) => {
      const ids = subtitle.asset.coverage.map((item) => item.mediaId);
      await lockMedia(tx, ids);
      await assertPublicationUnfenced(tx, ids, [subtitle.assetId]);
      await lockEffectiveRequests(tx, ids);
      await lockSubtitlePolicies(tx);
      await assertSubtitleTarget(tx, {
        operationId,
        subtitleId,
      });
    });
    return;
  }
  // Safe owned caption installation precedes first Plex publication; no serving prerequisite.
  const invocation = publicationInvocation(
    context,
    requirePublicationExecution(execution),
  );
  context = invocation;
  const evidence = z
    .object({
      assetVersion: z.number().int(),
      assetChecksum: z.string(),
      exactMediaMatch: z.literal(true),
      videoVersionMatch: z.literal(true),
      generations: GenerationsSchema,
    })
    .parse(subtitle.matchingEvidence);
  if (
    !subtitleAccepted({
      subtitle,
      asset: subtitle.asset,
      allowStaged: true,
    })
  )
    throw new FileGuardError("subtitle_quality_unaccepted");
  const { provenance, checksum, location, roots, libraryPath, descriptor } =
    await stageSubtitleContent(invocation, subtitle, operationId);
  await context.db.$transaction(
    async (tx) => {
      const mediaIds = subtitle.asset.coverage.map(
        (coverage) => coverage.mediaId,
      );
      await lockMedia(tx, mediaIds);
      await lockEffectiveRequests(tx, mediaIds);
      await lockSubtitlePolicies(tx);
      const authorize = async () => {
        await assertPublicationUnfenced(tx, mediaIds, [subtitle.assetId]);
        await context.checkpoint("subtitle-authorization");
        if (!(await context.enabled.acquisition()))
          throw new FileGuardError("acquisition_disabled");
        await assertSubtitleTarget(tx, {
          operationId,
          subtitleId,
        });
        const asset = await tx.libraryAsset.findUniqueOrThrow({
          where: { id: subtitle.assetId },
          include: { coverage: { where: { current: true } } },
        });
        await assertDefaultPhysicalAsset(tx, asset.id);
        const currentSubtitle = await tx.subtitleAsset.findUniqueOrThrow({
          where: { id: subtitleId },
        });
        if (
          currentSubtitle.version !== subtitle.version ||
          !subtitleAccepted({
            subtitle: currentSubtitle,
            asset,
            allowStaged: true,
          })
        )
          throw new FileGuardError("subtitle_quality_changed");
        if (
          !asset.owned ||
          asset.version !== evidence.assetVersion ||
          asset.checksum !== evidence.assetChecksum ||
          asset.state !== "published" ||
          asset.coverage.length !== mediaIds.length
        )
          throw new FileGuardError("subtitle_obsolete");
        const intents = await tx.mediaIntent.findMany({
          where: { mediaId: { in: mediaIds }, edition: "default" },
        });
        if (
          intents.length !== mediaIds.length ||
          intents.some(
            (intent) =>
              !intent.desiredPresence ||
              intent.generation !== evidence.generations[intent.mediaId],
          )
        )
          throw new FileGuardError("subtitle_obsolete");
      };
      await authorize();
      const assertActive = publicationActiveGuard(invocation);
      const storedPath = storedFilePath(
        context,
        location.libraryKind,
        "library",
        libraryPath,
      );
      const previousSha256 = await priorSidecarChecksum(
        tx,
        subtitle.assetId,
        subtitleId,
        storedPath,
      );
      await fileOperations(
        context,
        { ...roots, downloads: roots.control },
        authorize,
        assertActive,
      ).importFile({
        ...descriptor,
        ...(previousSha256 === undefined ? {} : { previousSha256 }),
        allowDuplicateTarget: false,
      });
      const installation = {
        operationId,
        subtitleId,
      };
      const currentWork = await assertSubtitleTarget(tx, installation);
      const matchingEvidence = await installedEmbeddedEvidence(
        tx,
        installation,
        currentWork,
      );
      await markSupersededSidecars(
        tx,
        subtitle.assetId,
        subtitleId,
        storedPath,
      );
      await tx.subtitleAsset.update({
        where: { id: subtitleId },
        data: {
          state: "installed",
          path: storedPath,
          provenance: { ...provenance, checksum },
          checksum,
          matchingEvidence,
          version: { increment: 1 },
        },
      });
      await notifySubtitleReady(tx, {
        operationId,
        subtitleId,
        assetId: subtitle.assetId,
        language: subtitle.language,
        mediaIds,
        evidence,
      });
      assertActive();
    },
    { timeout: 60_000 },
  );
}
