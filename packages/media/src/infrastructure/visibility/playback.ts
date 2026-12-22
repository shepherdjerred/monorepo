import type { MediaItem, Prisma } from "#generated/prisma/client.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";

type VisiblePlaybackItem = Pick<MediaItem, "id" | "kind" | "availability">;
type PlaybackAsset = Prisma.LibraryAssetGetPayload<{
  include: {
    coverage: {
      include: {
        media: { select: { id: true; kind: true; availability: true } };
      };
    };
  };
}>;
const unavailable = new Set(["importing", "quarantined", "removed"]);

async function ownedPlaybackGroup(
  tx: Prisma.TransactionClient,
  asset: PlaybackAsset,
  shown: PlaybackAsset["coverage"],
  access: PlexAccess,
) {
  const blocked = asset.coverage.some((row) =>
    unavailable.has(row.media.availability),
  );
  if (blocked) {
    return {
      playable: [],
      association: {
        legacyUnverifiedItems: 0,
        reconciliationRequiredItems: shown.length,
      },
    };
  }
  const bindings = await findPlexBindingsForMediaIds(
    tx,
    asset.coverage.map((row) => row.mediaId),
    access.serverMachineId,
  );
  const boundIds = new Set(
    bindings
      .filter(
        (binding) =>
          binding.assetId === asset.id &&
          binding.sectionKey === access.sectionId,
      )
      .map((binding) => binding.mediaId),
  );
  if (asset.coverage.every((row) => boundIds.has(row.mediaId))) {
    return {
      playable: shown.map((row) => ({
        mediaId: row.mediaId,
        asset: { id: asset.id, version: asset.version },
      })),
      association: {
        legacyUnverifiedItems: 0,
        reconciliationRequiredItems: 0,
      },
    };
  }
  return {
    playable: [],
    association: {
      legacyUnverifiedItems: 0,
      reconciliationRequiredItems: shown.length,
    },
  };
}

/** Resolve visible playable items from current assets and their PlexBindings. */
export async function visiblePlayback(
  tx: Prisma.TransactionClient,
  visible: readonly VisiblePlaybackItem[],
  access: PlexAccess,
) {
  const coverage = await tx.assetCoverage.findMany({
    where: {
      mediaId: { in: visible.map((item) => item.id) },
      edition: "default",
      current: true,
    },
    include: {
      asset: {
        include: {
          coverage: {
            where: { current: true },
            take: 10_001,
            include: {
              media: { select: { id: true, kind: true, availability: true } },
            },
            orderBy: { mediaId: "asc" },
          },
        },
      },
    },
    orderBy: [{ assetId: "asc" }, { mediaId: "asc" }],
  });
  if (new Set(coverage.map((row) => row.mediaId)).size !== coverage.length)
    throw new Error("Visible media has multiple current default assets");
  const groups = new Map(coverage.map((row) => [row.assetId, row.asset]));
  const visibleIds = new Set(visible.map((item) => item.id));
  const playable: {
    mediaId: string;
    asset: { id: string; version: number };
  }[] = [];
  const association = {
    legacyUnverifiedItems: 0,
    reconciliationRequiredItems: 0,
  };
  const runtime = await tx.mediaRuntimeState.findUnique({
    where: { id: "singleton" },
    select: { recoveryEpoch: true },
  });
  const recoveryEpoch = runtime?.recoveryEpoch ?? 0;
  for (const asset of groups.values()) {
    const shown = asset.coverage.filter((row) => visibleIds.has(row.mediaId));
    if (asset.coverage.length > 10_000) {
      association.reconciliationRequiredItems += coverage.filter(
        (row) => row.assetId === asset.id,
      ).length;
      continue;
    }
    if (!asset.owned || asset.ownershipEpoch !== recoveryEpoch) {
      association.reconciliationRequiredItems += shown.length;
      continue;
    }
    const owned = await ownedPlaybackGroup(tx, asset, shown, access);
    playable.push(...owned.playable);
    association.legacyUnverifiedItems +=
      owned.association.legacyUnverifiedItems;
    association.reconciliationRequiredItems +=
      owned.association.reconciliationRequiredItems;
  }
  return {
    playable,
    association,
    externalAvailableItems: 0,
  };
}
