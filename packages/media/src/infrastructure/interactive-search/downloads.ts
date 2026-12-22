import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import { providerDisplayName, providerTier } from "#domain/provider-tier.ts";
import {
  ActiveDownloadsResponseSchema,
  type ActiveDownloadItem,
  type ActiveDownloadsResponse,
} from "#shared/interactive-search/contract.ts";

const ObservationExtractSchema = z
  .object({
    torrent: z
      .object({
        name: z.string().optional(),
        state: z.string().optional(),
        progress: z.number().min(0).max(1).optional(),
        dlspeed: z.number().nonnegative().optional(),
        upspeed: z.number().nonnegative().optional(),
        eta: z.number().int().nonnegative().optional(),
        size: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  .loose();

const FailureReasonSchema = z
  .object({
    reason: z.string().optional(),
    message: z.string().optional(),
    error: z.string().optional(),
  })
  .loose();

const AttributeSizeSchema = z.object({
  sizeBytes: z.number().int().nonnegative().optional(),
});

const ACTIVE_STATES = new Set([
  "reserved",
  "submitting",
  "submission_unknown",
  "submission_observed",
  "downloading",
  "validating",
  "importing",
  "stalledDL",
  "metaDL",
  "forcedDL",
  "checkingDL",
  "queuedDL",
]);

type AttemptRow = {
  id: string;
  mediaIds: string[];
  state: string;
  torrentId: string | null;
  failure: unknown;
  updatedAt: Date;
  release: {
    id: string;
    providerId: string;
    title: string;
    attributes: unknown;
  };
  torrent: {
    id: string;
    providerId: string;
    state: string;
    observation: unknown;
  } | null;
};

type MediaLookupRow = {
  id: string;
  title: string;
  kind: string;
  parent: {
    id: string;
    title: string;
    parent: { id: string; title: string } | null;
  } | null;
};

export type ActiveDownloadsDb = {
  acquisitionAttempt: {
    findMany: (args: {
      orderBy: { updatedAt: "desc" };
      take: number;
      include: {
        release: {
          select: { id: true; providerId: true; title: true; attributes: true };
        };
        torrent: true;
      };
    }) => PromiseLike<AttemptRow[]>;
  };
  mediaItem: {
    findMany: (args: {
      where: { id: { in: string[] } };
      select: {
        id: true;
        title: true;
        kind: true;
        parent: {
          select: {
            id: true;
            title: true;
            parent: { select: { id: true; title: true } };
          };
        };
      };
    }) => PromiseLike<MediaLookupRow[]>;
  };
};

function extractError(failure: unknown): string | null {
  if (typeof failure === "string" && failure.length > 0) return failure;
  const parsed = FailureReasonSchema.safeParse(failure);
  if (!parsed.success) return null;
  return parsed.data.message ?? parsed.data.reason ?? parsed.data.error ?? null;
}

function extractObservation(observation: unknown) {
  const parsed = ObservationExtractSchema.safeParse(observation);
  const torrent = parsed.success ? parsed.data.torrent : undefined;
  if (torrent === undefined) {
    return {
      progress: null,
      downloadSpeedBytesPerSec: null,
      uploadSpeedBytesPerSec: null,
      etaSeconds: null,
      sizeBytes: null,
      torrentState: null,
    };
  }
  const eta =
    torrent.eta !== undefined && torrent.eta < 8_640_000 ? torrent.eta : null;
  return {
    progress: torrent.progress ?? null,
    downloadSpeedBytesPerSec: torrent.dlspeed ?? null,
    uploadSpeedBytesPerSec: torrent.upspeed ?? null,
    etaSeconds: eta,
    sizeBytes: torrent.size ?? null,
    torrentState: torrent.state ?? null,
  };
}

function resolveRootId(media: MediaLookupRow | undefined, fallback: string) {
  if (media === undefined) return fallback;
  return media.parent?.parent?.id ?? media.parent?.id ?? media.id;
}

function resolveProgress(
  observedProgress: number | null,
  attemptState: string,
): number {
  if (observedProgress !== null) return observedProgress;
  return attemptState === "completed" || attemptState === "imported" ? 1 : 0;
}

function resolveFailureError(attempt: AttemptRow): string | null {
  const failed = attempt.state === "failed" || attempt.state === "rejected";
  return failed ? extractError(attempt.failure) : null;
}

function resolveSizeBytes(
  observedSize: number | null,
  attributes: unknown,
): number | null {
  if (observedSize !== null) return observedSize;
  return AttributeSizeSchema.safeParse(attributes).data?.sizeBytes ?? null;
}

function mapAttemptToDownloadItem(
  attempt: AttemptRow,
  mediaById: ReadonlyMap<string, MediaLookupRow>,
): ActiveDownloadItem {
  const firstMediaId = attempt.mediaIds[0] ?? attempt.id;
  const media = mediaById.get(firstMediaId);
  const observed = extractObservation(attempt.torrent?.observation ?? null);
  const providerId = attempt.torrent?.providerId ?? attempt.release.providerId;
  const state =
    observed.torrentState ?? attempt.torrent?.state ?? attempt.state;
  return {
    id: attempt.id,
    attemptId: attempt.id,
    torrentId: attempt.torrentId,
    mediaId: media?.id ?? firstMediaId,
    rootMediaId: resolveRootId(media, firstMediaId),
    title: media?.title ?? attempt.release.title,
    mediaKind: media?.kind ?? "movie",
    releaseTitle: attempt.release.title,
    providerId,
    providerName: providerDisplayName(providerId),
    providerTier: providerTier(providerId),
    state,
    progress: resolveProgress(observed.progress, attempt.state),
    downloadSpeedBytesPerSec: observed.downloadSpeedBytesPerSec,
    uploadSpeedBytesPerSec: observed.uploadSpeedBytesPerSec,
    etaSeconds: observed.etaSeconds,
    sizeBytes: resolveSizeBytes(observed.sizeBytes, attempt.release.attributes),
    error: resolveFailureError(attempt),
    updatedAt: attempt.updatedAt.toISOString(),
  };
}

export async function readActiveDownloads(
  db: ActiveDownloadsDb,
  actor: MediaActor,
  now: () => Date = () => new Date(),
): Promise<ActiveDownloadsResponse> {
  requireOwner(actor);
  const attempts = await db.acquisitionAttempt.findMany({
    orderBy: { updatedAt: "desc" },
    take: 100,
    include: {
      release: {
        select: { id: true, providerId: true, title: true, attributes: true },
      },
      torrent: true,
    },
  });
  const mediaIds = [
    ...new Set(attempts.flatMap((attempt) => attempt.mediaIds)),
  ];
  const mediaRows =
    mediaIds.length === 0
      ? []
      : await db.mediaItem.findMany({
          where: { id: { in: mediaIds } },
          select: {
            id: true,
            title: true,
            kind: true,
            parent: {
              select: {
                id: true,
                title: true,
                parent: { select: { id: true, title: true } },
              },
            },
          },
        });
  const mediaById = new Map(mediaRows.map((row) => [row.id, row]));
  const items = attempts.map((attempt) =>
    mapAttemptToDownloadItem(attempt, mediaById),
  );
  items.sort((left, right) => {
    const leftActive = ACTIVE_STATES.has(left.state) ? 0 : 1;
    const rightActive = ACTIVE_STATES.has(right.state) ? 0 : 1;
    return (
      leftActive - rightActive || right.updatedAt.localeCompare(left.updatedAt)
    );
  });
  return ActiveDownloadsResponseSchema.parse({
    asOf: now().toISOString(),
    items,
  });
}
