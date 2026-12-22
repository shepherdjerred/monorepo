import type {
  MediaRequest,
  PlexIdentityMapping,
  Prisma,
} from "#generated/prisma/client.ts";
import {
  findPlexBindingForMedia,
  watchBindingAuthorityKey,
} from "#infrastructure/plex-binding/store.ts";
import { completionAfterFence } from "#domain/household/completion.ts";
import { subtitleAccepted } from "#domain/subtitle-quality.ts";
import type { requestLeaves } from "./fact-scope.ts";
import { managedRequestPlayback } from "#infrastructure/quality-guide/request-playback.ts";

type Leaf = Awaited<ReturnType<typeof requestLeaves>>[number];
export type LeafObservation = {
  state:
    | "unknown"
    | "unavailable"
    | "watched"
    | "unwatched"
    | "subtitles_pending";
  ratingKey: string | null;
  completionCurrent: boolean;
  usable: boolean | null;
};

export async function observeInterestLeaf(
  tx: Prisma.TransactionClient,
  input: {
    leaf: Leaf;
    request: MediaRequest;
    mapping: PlexIdentityMapping;
    epoch: number;
    now: Date;
    originalLanguage: string | null;
  },
): Promise<LeafObservation> {
  const { leaf, epoch, now } = input;
  const asset = leaf.assets.length === 1 ? leaf.assets[0]?.asset : undefined;
  if (
    !assetUsable(asset, epoch) ||
    (leaf.kind === "episode" && (leaf.airDate === null || leaf.airDate > now))
  )
    return {
      state: "unavailable",
      ratingKey: null,
      completionCurrent: false,
      usable: false,
    };
  const current = await leafWatch(tx, input);
  if (current === null)
    return {
      state: "unknown",
      ratingKey: null,
      completionCurrent: false,
      usable: null,
    };
  const fence = input.request.completionRequiredAfter;
  const completionCurrent =
    current.watched &&
    (fence === null ||
      completionAfterFence(current.completion, fence.getTime()));
  if (fence === null && current.watched)
    return {
      state: "watched",
      ratingKey: current.ratingKey,
      completionCurrent,
      usable: true,
    };
  const originalLanguage = leaf.originalLanguage ?? input.originalLanguage;
  if (originalLanguage === null || asset === undefined)
    return {
      state: "unknown",
      ratingKey: null,
      completionCurrent: false,
      usable: null,
    };
  return leafPlayback(tx, {
    asset,
    originalLanguage,
    epoch,
    leaf,
    request: input.request,
    current,
    completionCurrent,
  });
}

async function leafPlayback(
  tx: Prisma.TransactionClient,
  input: {
    asset: Leaf["assets"][number]["asset"];
    originalLanguage: string;
    epoch: number;
    leaf: Leaf;
    request: MediaRequest;
    current: NonNullable<Awaited<ReturnType<typeof leafWatch>>>;
    completionCurrent: boolean;
  },
): Promise<LeafObservation> {
  const { asset, originalLanguage, epoch, leaf, current, completionCurrent } =
    input;
  const playback = await managedRequestPlayback(
    tx,
    leaf.assets[0]?.target.profile ?? null,
    {
      originalLanguage,
      asset,
      epoch,
      subtitleLanguages: input.request.subtitleLanguages,
    },
  );
  if (playback?.status === "unverified")
    return {
      state: "unknown",
      ratingKey: current.ratingKey,
      completionCurrent,
      usable: null,
    };
  if (
    playback?.status === "absent" ||
    playback?.status === "incompatible" ||
    (playback?.status === "tracks_missing" && playback.missing === "audio")
  )
    return {
      state: "unavailable",
      ratingKey: current.ratingKey,
      completionCurrent,
      usable: false,
    };
  const usable =
    playback === null
      ? ["en", "eng"].includes(originalLanguage) ||
        asset.subtitles.some((subtitle) =>
          subtitleAccepted({
            subtitle,
            asset,
            epoch,
            target: { language: "en", forced: false },
          }),
        )
      : playback.ready;
  return {
    state: current.watched
      ? "watched"
      : usable
        ? "unwatched"
        : "subtitles_pending",
    ratingKey: current.ratingKey,
    completionCurrent,
    usable,
  };
}

async function leafWatch(
  tx: Prisma.TransactionClient,
  input: { leaf: Leaf; request: MediaRequest; mapping: PlexIdentityMapping },
) {
  const { leaf, request, mapping } = input;
  const binding = await findPlexBindingForMedia(
    tx,
    leaf.id,
    mapping.serverMachineId,
  );
  if (
    binding === null ||
    !mapping.permittedSectionIds.includes(binding.sectionKey)
  )
    return null;
  const watchState = await tx.watchState.findUnique({
    where: {
      userId_mediaId_edition: {
        userId: request.userId,
        mediaId: leaf.id,
        edition: request.edition,
      },
    },
  });
  if (watchState === null) return null;
  const expectedAuthority = watchBindingAuthorityKey({
    ratingKey: binding.ratingKey,
    sectionKey: binding.sectionKey,
    assetId: binding.assetId,
    partKey: binding.partKey,
    filePath: binding.filePath,
    serverAccountId: mapping.serverAccountId,
  });
  const completion =
    watchState.bindingAuthority === expectedAuthority &&
    watchState.completionPreviousObservedAt !== null &&
    watchState.completionObservedAt !== null
      ? {
          previousObservedAt: watchState.completionPreviousObservedAt.getTime(),
          completedObservedAt: watchState.completionObservedAt.getTime(),
        }
      : null;
  return {
    watched: watchState.watched,
    observedAt: watchState.observedAt,
    ratingKey: binding.ratingKey,
    completion,
  };
}

function assetUsable(
  asset: Leaf["assets"][number]["asset"] | undefined,
  epoch: number,
) {
  return (
    asset?.state === "published" &&
    asset.owned &&
    asset.ownershipEpoch === epoch
  );
}
