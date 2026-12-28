import type { MediaItem, PlexBinding } from "#generated/prisma/client.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import {
  findPlexBindingsForMediaIds,
  type PlexBindingClient,
} from "#infrastructure/plex-binding/store.ts";

type VisiblePlaybackItem = Pick<MediaItem, "id" | "kind" | "availability">;
type PlaybackAsset = {
  id: string;
  version: number;
  owned: boolean;
  coverage: {
    mediaId: string;
    media: VisiblePlaybackItem;
  }[];
};
type PlaybackCoverageRow = {
  mediaId: string;
  assetId: string;
  asset: PlaybackAsset;
};
type PlaybackClient = PlexBindingClient & {
  assetCoverage: {
    findMany: (args: {
      where: {
        mediaId: { in: string[] };
        edition: "default";
        current: true;
      };
      include: {
        asset: {
          include: {
            coverage: {
              where: { current: true };
              take: 10_001;
              include: {
                media: { select: { id: true; kind: true; availability: true } };
              };
              orderBy: { mediaId: "asc" };
            };
          };
        };
      };
      orderBy: [{ assetId: "asc" }, { mediaId: "asc" }];
    }) => PromiseLike<PlaybackCoverageRow[]>;
  };
};
const unavailable = new Set(["importing", "quarantined", "removed"]);

async function loadBindingsByMediaId(
  tx: PlexBindingClient,
  groups: ReadonlyMap<string, PlaybackAsset>,
  serverMachineId: string,
): Promise<Map<string, PlexBinding[]>> {
  const allMediaIds = new Set<string>();
  for (const asset of groups.values()) {
    if (
      asset.coverage.length > 10_000 ||
      !asset.owned ||
      asset.coverage.some((row) => unavailable.has(row.media.availability))
    )
      continue;
    for (const row of asset.coverage) allMediaIds.add(row.mediaId);
  }
  const byMediaId = new Map<string, PlexBinding[]>();
  const bindings = await findPlexBindingsForMediaIds(
    tx,
    [...allMediaIds],
    serverMachineId,
  );
  for (const binding of bindings) {
    const existing = byMediaId.get(binding.mediaId);
    if (existing === undefined) byMediaId.set(binding.mediaId, [binding]);
    else existing.push(binding);
  }
  return byMediaId;
}

function ownedPlaybackGroup(
  asset: PlaybackAsset,
  shown: PlaybackAsset["coverage"],
  access: PlexAccess,
  bindingsByMediaId: ReadonlyMap<string, readonly PlexBinding[]>,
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
  const allBound = asset.coverage.every((row) =>
    (bindingsByMediaId.get(row.mediaId) ?? []).some(
      (binding) =>
        binding.assetId === asset.id && binding.sectionKey === access.sectionId,
    ),
  );
  if (allBound) {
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
  tx: PlaybackClient,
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
  const bindingsByMediaId = await loadBindingsByMediaId(
    tx,
    groups,
    access.serverMachineId,
  );
  const playable: {
    mediaId: string;
    asset: { id: string; version: number };
  }[] = [];
  const association = {
    legacyUnverifiedItems: 0,
    reconciliationRequiredItems: 0,
  };
  for (const asset of groups.values()) {
    const shown = asset.coverage.filter((row) => visibleIds.has(row.mediaId));
    if (asset.coverage.length > 10_000) {
      association.reconciliationRequiredItems += coverage.filter(
        (row) => row.assetId === asset.id,
      ).length;
      continue;
    }
    if (!asset.owned) {
      association.reconciliationRequiredItems += shown.length;
      continue;
    }
    const owned = ownedPlaybackGroup(asset, shown, access, bindingsByMediaId);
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
