import type { MediaCapacityObservation } from "#generated/prisma/client.ts";
import { StoredTorrentObservationSchema } from "#integrations/qbittorrent.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import { CAPACITY_SAMPLE_MAX_AGE_MS } from "#shared/capacity/contract.ts";
import { z } from "zod";

const GIB = 1024n ** 3n;
export const DEFAULT_DOWNLOAD_MIN_FLOOR_BYTES = 50n * GIB;
export const DEFAULT_LIBRARY_MIN_FLOOR_BYTES = 20n * GIB;
const FLOOR_PERCENT_NUMERATOR = 5n;
const FLOOR_PERCENT_DENOMINATOR = 100n;

const ACTIVE_ATTEMPT_STATES = [
  "reserved",
  "submitting",
  "submission_unknown",
  "submission_observed",
  "downloading",
  "validating",
  "ready",
] as const;

const DOWNLOADING_ATTEMPT_STATES: ReadonlySet<string> = new Set([
  "reserved",
  "submitting",
  "submission_unknown",
  "submission_observed",
  "downloading",
]);

const StoredTorrentEnvelopeSchema = z.object({
  torrent: StoredTorrentObservationSchema,
});

export type CapacityMediaKind = "movie" | "series" | "season" | "episode";
export type CapacityLibraryRole = "movies" | "tv";
export type CapacityRejectionReason =
  | "capacity_observation_unavailable"
  | "insufficient_download_capacity"
  | "insufficient_library_capacity";

export type DownloadCapacityDecision =
  | { ok: true }
  | { ok: false; reason: CapacityRejectionReason };

export type DownloadCapacityInput = {
  mediaKind: CapacityMediaKind;
  releaseSizeBytes: bigint;
  excludeAttemptId?: string;
  now?: Date;
  downloadMinFloorBytes?: bigint;
  libraryMinFloorBytes?: bigint;
};

export type CapacityAdmissionClient = {
  mediaCapacityObservation: {
    findMany: (args: {
      where: { role: { in: string[] } };
    }) => PromiseLike<MediaCapacityObservation[]>;
  };
  acquisitionAttempt: {
    findMany: (args: {
      where: { state: { in: string[] }; id?: { not: string } };
      select: {
        releaseId: true;
        torrentId: true;
        state: true;
        mediaIds: true;
        release: { select: { attributes: true } };
        torrent: { select: { observation: true } };
      };
    }) => PromiseLike<ActiveAttemptRow[]>;
  };
  mediaItem: {
    findMany: (args: {
      where: { id: { in: string[] } };
      select: { id: true; kind: true };
    }) => PromiseLike<{ id: string; kind: CapacityMediaKind }[]>;
  };
};

export class CapacityUnavailableError extends Error {
  constructor(readonly reason: CapacityRejectionReason) {
    super(reason);
    this.name = "CapacityUnavailableError";
  }
}

export function libraryRoleFor(
  mediaKind: CapacityMediaKind,
): CapacityLibraryRole {
  return mediaKind === "movie" ? "movies" : "tv";
}

function reserveFloorBytes(totalBytes: bigint, minFloorBytes: bigint): bigint {
  const percentFloor =
    (totalBytes * FLOOR_PERCENT_NUMERATOR) / FLOOR_PERCENT_DENOMINATOR;
  return percentFloor > minFloorBytes ? percentFloor : minFloorBytes;
}

const ObservedCapacityRowSchema = z
  .object({
    outcome: z.literal("observed"),
    availableBytes: z.bigint().nonnegative(),
    totalBytes: z.bigint().positive(),
    observedAt: z.date(),
  })
  .refine(
    (value) => value.availableBytes <= value.totalBytes,
    "Invalid capacity bounds",
  );

function readFreshObservation(
  rows: readonly MediaCapacityObservation[],
  role: string,
  now: Date,
): { availableBytes: bigint; totalBytes: bigint } | null {
  const row = rows.find((item) => item.role === role);
  const parsed = ObservedCapacityRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const ageMs = now.getTime() - parsed.data.observedAt.getTime();
  if (ageMs < 0 || ageMs > CAPACITY_SAMPLE_MAX_AGE_MS) return null;
  return {
    availableBytes: parsed.data.availableBytes,
    totalBytes: parsed.data.totalBytes,
  };
}

type ActiveAttemptRow = {
  releaseId: string;
  torrentId: string | null;
  state: string;
  mediaIds: string[];
  release: { attributes: unknown };
  torrent: { observation: unknown } | null;
};

function remainingDownloadBytes(
  attempt: ActiveAttemptRow,
  releaseSizeBytes: bigint,
): bigint {
  if (!DOWNLOADING_ATTEMPT_STATES.has(attempt.state)) return 0n;
  const parsed = StoredTorrentEnvelopeSchema.safeParse(
    attempt.torrent?.observation,
  );
  if (parsed.success && parsed.data.torrent.size > 0) {
    const remaining = Math.ceil(
      parsed.data.torrent.size * (1 - parsed.data.torrent.progress),
    );
    return BigInt(Math.max(0, remaining));
  }
  return releaseSizeBytes;
}

function attemptTargetsLibrary(
  mediaIds: readonly string[],
  mediaKindById: ReadonlyMap<string, CapacityMediaKind>,
  targetRole: CapacityLibraryRole,
): boolean {
  let resolvedAny = false;
  for (const id of mediaIds) {
    const kind = mediaKindById.get(id);
    if (kind === undefined) continue;
    resolvedAny = true;
    if (libraryRoleFor(kind) === targetRole) return true;
  }
  return !resolvedAny;
}

function maxBigInt(left: bigint, right: bigint): bigint {
  return left > right ? left : right;
}

function sumInFlightBytes(
  attempts: readonly ActiveAttemptRow[],
  mediaKindById: ReadonlyMap<string, CapacityMediaKind>,
  libraryRole: CapacityLibraryRole,
): { downloadBytes: bigint; libraryBytes: bigint } {
  const deduplicated = new Map<
    string,
    { downloadBytes: bigint; libraryBytes: bigint }
  >();
  for (const attempt of attempts) {
    const releaseSize = BigInt(
      PublicReleaseAttributesSchema.parse(attempt.release.attributes).sizeBytes,
    );
    const downloadBytes = remainingDownloadBytes(attempt, releaseSize);
    const libraryBytes = attemptTargetsLibrary(
      attempt.mediaIds,
      mediaKindById,
      libraryRole,
    )
      ? releaseSize
      : 0n;
    const key =
      attempt.torrentId === null
        ? `release:${attempt.releaseId}`
        : `torrent:${attempt.torrentId}`;
    const existing = deduplicated.get(key);
    deduplicated.set(
      key,
      existing === undefined
        ? { downloadBytes, libraryBytes }
        : {
            downloadBytes: maxBigInt(existing.downloadBytes, downloadBytes),
            libraryBytes: maxBigInt(existing.libraryBytes, libraryBytes),
          },
    );
  }
  let downloadBytes = 0n;
  let libraryBytes = 0n;
  for (const entry of deduplicated.values()) {
    downloadBytes += entry.downloadBytes;
    libraryBytes += entry.libraryBytes;
  }
  return { downloadBytes, libraryBytes };
}

export async function evaluateDownloadCapacity(
  tx: CapacityAdmissionClient,
  input: DownloadCapacityInput,
): Promise<DownloadCapacityDecision> {
  if (input.releaseSizeBytes < 0n)
    throw new RangeError("Release size cannot be negative");
  const now = input.now ?? new Date();
  const libraryRole = libraryRoleFor(input.mediaKind);
  const observations = await tx.mediaCapacityObservation.findMany({
    where: { role: { in: ["downloads", libraryRole] } },
  });
  const downloadsObs = readFreshObservation(observations, "downloads", now);
  const libraryObs = readFreshObservation(observations, libraryRole, now);
  if (downloadsObs === null || libraryObs === null)
    return { ok: false, reason: "capacity_observation_unavailable" };
  const attempts = await tx.acquisitionAttempt.findMany({
    where: {
      state: { in: [...ACTIVE_ATTEMPT_STATES] },
      ...(input.excludeAttemptId === undefined
        ? {}
        : { id: { not: input.excludeAttemptId } }),
    },
    select: {
      releaseId: true,
      torrentId: true,
      state: true,
      mediaIds: true,
      release: { select: { attributes: true } },
      torrent: { select: { observation: true } },
    },
  });
  const allMediaIds = [
    ...new Set(attempts.flatMap((attempt) => attempt.mediaIds)),
  ];
  const mediaItems =
    allMediaIds.length === 0
      ? []
      : await tx.mediaItem.findMany({
          where: { id: { in: allMediaIds } },
          select: { id: true, kind: true },
        });
  const mediaKindById = new Map<string, CapacityMediaKind>(
    mediaItems.map((item) => [item.id, item.kind]),
  );
  const inFlight = sumInFlightBytes(attempts, mediaKindById, libraryRole);
  const downloadsFloor = reserveFloorBytes(
    downloadsObs.totalBytes,
    input.downloadMinFloorBytes ?? DEFAULT_DOWNLOAD_MIN_FLOOR_BYTES,
  );
  if (
    downloadsObs.availableBytes - inFlight.downloadBytes <
    input.releaseSizeBytes + downloadsFloor
  )
    return { ok: false, reason: "insufficient_download_capacity" };
  const libraryFloor = reserveFloorBytes(
    libraryObs.totalBytes,
    input.libraryMinFloorBytes ?? DEFAULT_LIBRARY_MIN_FLOOR_BYTES,
  );
  if (
    libraryObs.availableBytes - inFlight.libraryBytes <
    input.releaseSizeBytes + libraryFloor
  )
    return { ok: false, reason: "insufficient_library_capacity" };
  return { ok: true };
}

export async function assertCapacityForDownload(
  tx: CapacityAdmissionClient,
  input: DownloadCapacityInput,
): Promise<void> {
  const decision = await evaluateDownloadCapacity(tx, input);
  if (!decision.ok) throw new CapacityUnavailableError(decision.reason);
}

type CapacityGateContext = {
  gates: { capacityObservation?: () => Promise<boolean> };
};

export async function capacityGuardEnabled(
  context: CapacityGateContext,
): Promise<boolean> {
  return (await context.gates.capacityObservation?.()) === true;
}

export async function guardReservationCapacity(
  tx: CapacityAdmissionClient,
  options: {
    enabled: boolean;
    mediaKind: CapacityMediaKind;
    releaseAttributes: unknown;
    now?: (() => Date) | undefined;
  },
): Promise<void> {
  if (!options.enabled) return;
  const releaseSizeBytes = BigInt(
    PublicReleaseAttributesSchema.parse(options.releaseAttributes).sizeBytes,
  );
  await assertCapacityForDownload(tx, {
    mediaKind: options.mediaKind,
    releaseSizeBytes,
    ...(options.now === undefined ? {} : { now: options.now() }),
  });
}

export async function handleCapacityReservation<T>(
  manual: boolean,
  work: () => Promise<T>,
): Promise<
  | T
  | {
      status: "waiting" | "blocked";
      attemptId: null;
      reason: CapacityRejectionReason;
    }
> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CapacityUnavailableError)
      return {
        status: manual ? "blocked" : "waiting",
        attemptId: null,
        reason: error.reason,
      };
    throw error;
  }
}

export async function checkSubmissionCapacity(
  context: CapacityGateContext & {
    db: CapacityAdmissionClient & {
      mediaItem: {
        findUniqueOrThrow: (args: {
          where: { id: string };
          select: { kind: true };
        }) => PromiseLike<{ kind: CapacityMediaKind }>;
      };
    };
    now?: (() => Date) | undefined;
  },
  attempt: {
    id: string;
    mediaIds: readonly string[];
    release: { attributes: unknown };
  },
): Promise<{ status: "waiting"; reason: CapacityRejectionReason } | null> {
  if (!(await capacityGuardEnabled(context))) return null;
  const primaryMediaId = attempt.mediaIds[0];
  if (primaryMediaId === undefined)
    throw new Error("Attempt missing media coverage");
  const mediaItem = await context.db.mediaItem.findUniqueOrThrow({
    where: { id: primaryMediaId },
    select: { kind: true },
  });
  const releaseSizeBytes = BigInt(
    PublicReleaseAttributesSchema.parse(attempt.release.attributes).sizeBytes,
  );
  const decision = await evaluateDownloadCapacity(context.db, {
    mediaKind: mediaItem.kind,
    releaseSizeBytes,
    excludeAttemptId: attempt.id,
    ...(context.now === undefined ? {} : { now: context.now() }),
  });
  return decision.ok ? null : { status: "waiting", reason: decision.reason };
}
