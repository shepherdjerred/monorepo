import type { Prisma } from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { defaultScope } from "#shared/editions/scope.ts";

export type GrabMediaRow = {
  id: string;
  kind: string;
  title: string;
  year: number | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  parent: {
    id: string;
    kind: string;
    parent: { id: string; kind: string } | null;
  } | null;
};

export type InteractiveGrabTx = {
  mediaRuntimeState: {
    findUniqueOrThrow: (args: {
      where: { id: "singleton" };
      select: { recoveryEpoch: true };
    }) => PromiseLike<{ recoveryEpoch: number }>;
  };
  qualityProfileDefault: {
    findUnique: (args: {
      where: { kind: "movie" | "series" };
      select: { profileId: true };
    }) => PromiseLike<{ profileId: string } | null>;
  };
  releaseCandidate: {
    upsert: (args: {
      where: {
        providerId_providerReleaseId: {
          providerId: string;
          providerReleaseId: string;
        };
      };
      create: Prisma.ReleaseCandidateCreateInput;
      update: Record<string, never>;
      select: { id: true };
    }) => PromiseLike<{ id: string }>;
  };
  mediaIntent: {
    findUnique: (args: {
      where: ReturnType<typeof targetWhere>;
      select: { upgradeLocked: true; profileId: true };
    }) => PromiseLike<{
      upgradeLocked: boolean;
      profileId: string | null;
    } | null>;
    upsert: (args: {
      where: ReturnType<typeof targetWhere>;
      create: Prisma.MediaIntentUncheckedCreateInput;
      update: Prisma.MediaIntentUncheckedUpdateInput;
      select: { generation: true; upgradeLocked: true };
    }) => PromiseLike<{ generation: number; upgradeLocked: boolean }>;
  };
  assetCoverage: {
    findMany: (args: {
      where: { mediaId: string; edition: "default"; current: true };
      select: { assetId: true };
    }) => PromiseLike<{ assetId: string }[]>;
  };
  libraryAsset: {
    updateMany: (args: {
      where: { id: { in: string[] } };
      data: { upgradeLocked: true; version: { increment: 1 } };
    }) => PromiseLike<unknown>;
  };
  mediaItem: {
    update: (args: {
      where: { id: string };
      data: { version: { increment: 1 } };
    }) => PromiseLike<unknown>;
  };
  applicationEvent: {
    create: (args: {
      data: Prisma.ApplicationEventUncheckedCreateInput;
    }) => PromiseLike<unknown>;
  };
};

export type InteractiveGrabDb<Tx extends InteractiveGrabTx> = {
  mediaItem: {
    findUnique: (args: {
      where: { id: string };
      include: { parent: { include: { parent: true } } };
    }) => PromiseLike<GrabMediaRow | null>;
    findFirst: (args: {
      where: Prisma.MediaItemWhereInput;
      orderBy?: Prisma.MediaItemOrderByWithRelationInput[];
      include: { parent: { include: { parent: true } } };
    }) => PromiseLike<GrabMediaRow | null>;
  };
  releaseCandidate: {
    findUnique: (args: {
      where: { id: string };
    }) => PromiseLike<{ id: string; evaluation: unknown } | null>;
  };
  $transaction: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
};

export async function resolveConcreteGrabTarget<Tx extends InteractiveGrabTx>(
  db: InteractiveGrabDb<Tx>,
  target: GrabMediaRow,
): Promise<GrabMediaRow> {
  if (target.kind !== "series" && target.kind !== "season") return target;
  const where: Prisma.MediaItemWhereInput =
    target.kind === "season"
      ? {
          kind: "episode",
          OR: [
            { parentId: target.id },
            ...(target.parent !== null && target.seasonNumber !== null
              ? [
                  {
                    parentId: target.parent.id,
                    seasonNumber: target.seasonNumber,
                  },
                ]
              : []),
          ],
        }
      : {
          kind: "episode",
          OR: [{ parentId: target.id }, { parent: { parentId: target.id } }],
        };
  const episode = await db.mediaItem.findFirst({
    where,
    orderBy: [{ seasonNumber: "asc" }, { episodeNumber: "asc" }, { id: "asc" }],
    include: { parent: { include: { parent: true } } },
  });
  if (episode === null) {
    throw new MediaError(
      "episode_target_required",
      "No catalog episodes exist for this series or season yet. Refresh catalog metadata first.",
      409,
    );
  }
  return episode;
}

function resolveRootTarget(target: GrabMediaRow): {
  rootMediaId: string;
  rootKind: "movie" | "series";
} {
  if (target.kind === "movie") {
    return { rootMediaId: target.id, rootKind: "movie" };
  }
  const rootMediaId =
    target.parent?.kind === "series"
      ? target.parent.id
      : (target.parent?.parent?.id ?? target.id);
  return { rootMediaId, rootKind: "series" };
}

export async function ensureGrabIntent(
  tx: InteractiveGrabTx,
  target: GrabMediaRow,
  lockUpgrade: boolean,
): Promise<{ generation: number; upgradeLocked: boolean }> {
  const { rootMediaId, rootKind } = resolveRootTarget(target);
  const [runtime, existingIntent] = await Promise.all([
    tx.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
      select: { recoveryEpoch: true },
    }),
    tx.mediaIntent.findUnique({
      where: targetWhere(defaultScope(target.id)),
      select: { upgradeLocked: true, profileId: true },
    }),
  ]);
  let profileId = existingIntent?.profileId ?? null;
  if (profileId === null) {
    const fallback = await tx.qualityProfileDefault.findUnique({
      where: { kind: rootKind },
      select: { profileId: true },
    });
    if (fallback === null) {
      throw new MediaError(
        "quality_profile_required",
        "Configure a default quality profile before grabbing releases.",
        409,
      );
    }
    profileId = fallback.profileId;
  }
  const nextUpgradeLocked =
    lockUpgrade || existingIntent?.upgradeLocked === true;
  return tx.mediaIntent.upsert({
    where: targetWhere(defaultScope(target.id)),
    create: {
      mediaId: target.id,
      editionRootId: rootMediaId,
      profileId,
      automationEpoch: runtime.recoveryEpoch,
      desiredPresence: true,
      monitoring: true,
      upgradeLocked: nextUpgradeLocked,
      generation: 1,
      version: 1,
    },
    update: {
      desiredPresence: true,
      monitoring: true,
      automationEpoch: runtime.recoveryEpoch,
      ...(existingIntent?.profileId == null ? { profileId } : {}),
      ...(lockUpgrade ? { upgradeLocked: true } : {}),
      generation: { increment: 1 },
      version: { increment: 1 },
    },
    select: { generation: true, upgradeLocked: true },
  });
}
