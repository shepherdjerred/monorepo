import type { PlexBinding } from "#generated/prisma/client.ts";

export type PlexBindingClient = {
  plexBinding: {
    upsert: (args: {
      where: {
        mediaId_serverMachineId: { mediaId: string; serverMachineId: string };
      };
      create: {
        mediaId: string;
        serverMachineId: string;
        assetId: string | null;
        sectionKey: string;
        ratingKey: string;
        partKey: string | null;
        filePath: string;
        verifiedAt: Date;
      };
      update: {
        assetId: string | null;
        sectionKey: string;
        ratingKey: string;
        partKey: string | null;
        filePath: string;
        verifiedAt: Date;
      };
    }) => PromiseLike<PlexBinding>;
    findUnique: (args: {
      where: {
        mediaId_serverMachineId: { mediaId: string; serverMachineId: string };
      };
    }) => PromiseLike<PlexBinding | null>;
    findFirst: (args: {
      where: {
        mediaId?: string;
        ratingKey?: string;
        serverMachineId?: string;
      };
      orderBy: { verifiedAt: "desc" };
    }) => PromiseLike<PlexBinding | null>;
    findMany: (args: {
      where: {
        mediaId: { in: string[] };
        serverMachineId?: string;
      };
      orderBy: [{ mediaId: "asc" }, { verifiedAt: "desc" }];
    }) => PromiseLike<PlexBinding[]>;
    deleteMany: (args: {
      where: { mediaId?: string; assetId?: string };
    }) => PromiseLike<{ count: number }>;
  };
};

export type UpsertPlexBindingInput = {
  mediaId: string;
  assetId?: string | null | undefined;
  serverMachineId: string;
  sectionKey: string;
  ratingKey: string;
  partKey?: string | null | undefined;
  filePath: string;
  verifiedAt?: Date | undefined;
};

/** Deterministic key identifying the exact Plex association and viewer account. */
export function watchBindingAuthorityKey(input: {
  ratingKey: string;
  sectionKey: string;
  assetId: string | null;
  partKey: string | null;
  filePath: string;
  serverAccountId: string | null;
}): string {
  return JSON.stringify([
    input.ratingKey,
    input.sectionKey,
    input.assetId,
    input.partKey,
    input.filePath,
    input.serverAccountId,
  ]);
}

/** Upsert the current Plex binding for one (mediaId, serverMachineId) pair. */
export async function upsertPlexBinding(
  tx: PlexBindingClient,
  input: UpsertPlexBindingInput,
): Promise<PlexBinding> {
  const verifiedAt = input.verifiedAt ?? new Date();
  const fields = {
    assetId: input.assetId ?? null,
    sectionKey: input.sectionKey,
    ratingKey: input.ratingKey,
    partKey: input.partKey ?? null,
    filePath: input.filePath,
    verifiedAt,
  };
  return tx.plexBinding.upsert({
    where: {
      mediaId_serverMachineId: {
        mediaId: input.mediaId,
        serverMachineId: input.serverMachineId,
      },
    },
    create: {
      mediaId: input.mediaId,
      serverMachineId: input.serverMachineId,
      ...fields,
    },
    update: fields,
  });
}

/** Find the current Plex binding for a single media item. */
export async function findPlexBindingForMedia(
  tx: PlexBindingClient,
  mediaId: string,
  serverMachineId?: string,
): Promise<PlexBinding | null> {
  if (serverMachineId !== undefined) {
    return tx.plexBinding.findUnique({
      where: {
        mediaId_serverMachineId: { mediaId, serverMachineId },
      },
    });
  }
  return tx.plexBinding.findFirst({
    where: { mediaId },
    orderBy: { verifiedAt: "desc" },
  });
}

/** Batch lookup of Plex bindings for a set of media IDs. */
export async function findPlexBindingsForMediaIds(
  tx: PlexBindingClient,
  mediaIds: readonly string[],
  serverMachineId?: string,
): Promise<PlexBinding[]> {
  if (mediaIds.length === 0) return [];
  return tx.plexBinding.findMany({
    where: {
      mediaId: { in: [...mediaIds] },
      ...(serverMachineId === undefined ? {} : { serverMachineId }),
    },
    orderBy: [{ mediaId: "asc" }, { verifiedAt: "desc" }],
  });
}

/** Find a Plex binding by its Plex ratingKey (optionally scoped to a server). */
export async function findPlexBindingByRatingKey(
  tx: PlexBindingClient,
  ratingKey: string,
  serverMachineId?: string,
): Promise<PlexBinding | null> {
  return tx.plexBinding.findFirst({
    where: {
      ratingKey,
      ...(serverMachineId === undefined ? {} : { serverMachineId }),
    },
    orderBy: { verifiedAt: "desc" },
  });
}

/** Delete all Plex bindings for a media item. */
export async function clearPlexBinding(
  tx: PlexBindingClient,
  mediaId: string,
): Promise<number> {
  const result = await tx.plexBinding.deleteMany({
    where: { mediaId },
  });
  return result.count;
}

/** Delete all Plex bindings pointing to a removed or superseded library asset. */
export async function clearPlexBindingsForAsset(
  tx: PlexBindingClient,
  assetId: string,
): Promise<number> {
  const result = await tx.plexBinding.deleteMany({
    where: { assetId },
  });
  return result.count;
}
