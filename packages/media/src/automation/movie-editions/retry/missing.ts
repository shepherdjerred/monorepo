import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { IntegrationError } from "#integrations/http.ts";
import { StoredTorrentObservationSchema } from "#integrations/qbittorrent.ts";
import { ownedTorrent } from "#automation/acquisition-management/ownership.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { selectMovieRetryV4 } from "#infrastructure/movie-editions/lifecycle/retry/retry-selection.ts";
import { CandidateSourceEvidenceSchema } from "#shared/acquisition/identity.ts";
import type { MovieEditionScope } from "#shared/movie-editions/registry.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { resolveMovieTransferSourceV1 } from "#automation/movie-editions/transfer-reuse/source.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import { readCurrentPlexBinding } from "#infrastructure/plex-binding/read.ts";

type Selection = Awaited<ReturnType<typeof selectMovieRetryV4>>;

type MissingObserver = {
  id: string;
  status: string;
  result: unknown;
  updatedAt: Date;
};

function missingObservation(
  operation: MissingObserver,
  unconfirmedRetry: MissingObserver | null,
  observedAt: Date,
) {
  if (
    operation.status === "reconciling" &&
    observedAt < operation.updatedAt &&
    z
      .object({ reason: z.literal("torrent_missing") })
      .safeParse(operation.result).success
  )
    return { coordinator: operation.id, updatedAt: operation.updatedAt };
  if (
    unconfirmedRetry?.status === "reconciling" &&
    observedAt < unconfirmedRetry.updatedAt &&
    ["completed", "reconciling"].includes(operation.status) &&
    z
      .object({ reason: z.literal("movie_retry_torrent_unconfirmed") })
      .safeParse(unconfirmedRetry.result).success
  )
    return {
      coordinator: unconfirmedRetry.id,
      updatedAt: unconfirmedRetry.updatedAt,
    };
  return null;
}

/** A closed coordinator or retry already saw the previously recorded partial transfer disappear. */
function missingSource(
  context: MediaAutomationContext,
  selected: Selection,
  unconfirmedRetry: MissingObserver | null,
) {
  if (selected.kind !== "initial") return null;
  const { attempt, operation, recorded } = selected.source;
  const { torrent } = attempt;
  if (
    attempt.state !== "downloading" ||
    attempt.filePlan !== null ||
    torrent?.state !== "downloading" ||
    !torrent.owned ||
    torrent.ownershipEpoch !== attempt.recoveryEpoch ||
    torrent.observedAt === null
  )
    return null;
  const observation = missingObservation(
    operation,
    unconfirmedRetry,
    torrent.observedAt,
  );
  if (observation === null) return null;
  const { infoHash } = CandidateSourceEvidenceSchema.parse(
    recorded.release.sourceEvidence,
  );
  const stored = z
    .object({
      torrent: StoredTorrentObservationSchema,
      files: z.array(z.never()).length(0),
    })
    .safeParse(torrent.observation);
  if (!stored.success) return null;
  const prior = stored.data.torrent;
  if (
    torrent.providerId !== recorded.release.providerId ||
    torrent.infoHash !== infoHash ||
    torrent.qbittorrentId !== prior.hash ||
    prior.progress >= 1 ||
    ![prior.infohash_v1, prior.infohash_v2].includes(infoHash) ||
    !ownedTorrent(context, prior, attempt)
  )
    return null;
  return {
    prior,
    attempt,
    torrent,
    snapshot: identityHash({
      id: torrent.id,
      observation: torrent.observation,
      observedAt: torrent.observedAt.toISOString(),
      coordinator: observation.coordinator,
      updatedAt: observation.updatedAt.toISOString(),
    }),
  };
}

async function readUnconfirmedRetry(
  db: Pick<Prisma.TransactionClient, "operation">,
  selected: Selection,
  retryKey: string,
  budget: PublicationAuthorityReadBudget,
): Promise<MissingObserver | null> {
  if (selected.kind !== "initial") return null;
  const { attempt, operation } = selected.source;
  const row = await db.operation.findFirst({
    where: {
      kind: "reconcile_movie_edition_v4",
      status: "reconciling",
      result: { path: ["reason"], equals: "movie_retry_torrent_unconfirmed" },
      OR: [
        { idempotencyKey: retryKey },
        { idempotencyKey: `${retryKey}:choice-revalidated` },
        { idempotencyKey: { startsWith: `${retryKey}:blocked:` } },
      ],
      AND: [
        {
          payload: {
            path: ["movieRetryV1", "attemptId"],
            equals: attempt.id,
          },
        },
        {
          payload: {
            path: ["movieRetryV1", "previousCoordinatorOperationId"],
            equals: operation.id,
          },
        },
      ],
    },
    select: { id: true, status: true, result: true, updatedAt: true },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });
  if (row !== null) budget.consume(1);
  return row;
}

/** Read all categories. An empty or cold client cannot corroborate the loss of a specific transfer. */
export async function corroborateMissingMovieTransfer(
  context: MediaAutomationContext,
  selected: Selection,
  invocation: NonNullable<MediaAutomationContext["movieManagement"]>,
  retryKey: string,
) {
  const unconfirmedRetry = await readUnconfirmedRetry(
    context.db,
    selected,
    retryKey,
    invocation.budget,
  );
  const missing = missingSource(context, selected, unconfirmedRetry);
  if (missing === null) return null;
  const { prior, attempt } = missing;
  const { execution, budget } = invocation;
  const client = context.qbittorrent;
  try {
    await client.login(execution.signal);
    execution.assertActive();
    const inventory = await client.listAll(execution.signal);
    execution.assertActive();
    const hashes = new Set(
      [prior.hash, prior.infohash_v1, prior.infohash_v2].filter(Boolean),
    );
    if (
      inventory.some(
        (row) =>
          [row.hash, row.infohash_v1, row.infohash_v2].some((hash) =>
            hashes.has(hash),
          ) ||
          row.tags.includes(attempt.id) ||
          row.tags.includes(attempt.operationId) ||
          row.save_path.replace(/\/$/u, "") ===
            prior.save_path.replace(/\/$/u, "") ||
          (prior.content_path !== "" &&
            row.content_path === prior.content_path),
      )
    )
      return null;
    const healthy = inventory.filter(
      (row) =>
        row.category === prior.category &&
        row.progress === 1 &&
        ["uploading", "forcedUP", "stalledUP"].includes(row.state),
    );
    if (healthy.length === 0) return null;
    const witness = await context.db.torrent.findFirst({
      where: {
        owned: true,
        ownershipEpoch: attempt.recoveryEpoch,
        state: "seeding",
        qbittorrentId: { in: healthy.slice(0, 100).map((row) => row.hash) },
      },
      select: { infoHash: true, qbittorrentId: true },
    });
    if (witness === null) return null;
    budget.consume(1);
    return healthy.some(
      (row) =>
        row.hash === witness.qbittorrentId &&
        [row.infohash_v1, row.infohash_v2].includes(witness.infoHash),
    )
      ? missing.snapshot
      : null;
  } catch (error) {
    if (!(error instanceof IntegrationError)) throw error;
    execution.assertActive();
    execution.signal.throwIfAborted();
    return null;
  }
}

type Retirement = {
  scope: MovieEditionScope;
  snapshot: string;
  retryKey: string;
  budget: PublicationAuthorityReadBudget;
  access: MovieChoiceAccess;
};

/** An upgrade may release its partial only while a separate, owned copy still serves this cut. */
async function availabilityAfterMissing(
  tx: Prisma.TransactionClient,
  { scope, access, budget }: Retirement,
  epoch: number,
) {
  const target = { mediaId: scope.mediaId, edition: scope.edition };
  const coverage = await tx.assetCoverage.findMany({
    where: { ...target, current: true },
    select: { assetId: true },
    take: 2,
  });
  if (coverage.length === 0) return "wanted";
  const predecessor = coverage[0];
  if (predecessor === undefined || coverage.length !== 1) return null;
  const binding = await readCurrentPlexBinding(
    tx,
    {
      scope: target,
      assetId: predecessor.assetId,
      access: {
        serverMachineId: access.serverMachineId,
        sectionId: access.movieSectionId,
        sectionType: "movie",
      },
    },
    budget,
  );
  if (
    binding.status !== "current" ||
    binding.association.kind !== "movie" ||
    binding.association.group.ownershipEpoch !== epoch ||
    binding.association.group.coverage.length !== 1
  )
    return null;
  return "available";
}

/** Caller holds the command, runtime, live request and original retry authority locks. */
export async function retireMissingMovieTransfer(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  selected: Selection,
  input: Retirement,
) {
  const { scope, snapshot, retryKey, budget } = input;
  const unconfirmedRetry = await readUnconfirmedRetry(
    tx,
    selected,
    retryKey,
    budget,
  );
  const missing = missingSource(context, selected, unconfirmedRetry);
  if (missing?.snapshot !== snapshot) return false;
  const { attempt, torrent } = missing;
  const target = { mediaId: scope.mediaId, edition: scope.edition };
  const source = await resolveMovieTransferSourceV1(tx, attempt, budget, {
    lock: true,
  });
  if (
    source.grant !== null ||
    (await tx.acquisitionAttempt.count({
      where: { torrentId: torrent.id },
    })) !== 1 ||
    (await tx.libraryAsset.count({ where: { torrentId: torrent.id } })) !== 0
  )
    return false;
  const availability = await availabilityAfterMissing(
    tx,
    input,
    attempt.recoveryEpoch,
  );
  if (availability === null) return false;
  await tx.acquisitionAttempt.update({
    where: { id: attempt.id, state: "downloading", torrentId: torrent.id },
    data: {
      state: "obsolete",
      failure: {
        ...z.record(z.string(), z.json()).parse(attempt.failure),
        reason: "torrent_missing",
      },
    },
  });
  await tx.torrent.update({
    where: { id: torrent.id, state: "downloading" },
    data: { state: "missing", observedAt: new Date() },
  });
  await tx.acquisitionReservation.delete({
    where: {
      mediaId_edition: target,
      attemptId: attempt.id,
      generation: selected.source.generation,
    },
  });
  await tx.mediaIntent.update({
    where: { mediaId_edition: target },
    data: { availability, version: { increment: 1 } },
  });
  await tx.mediaItem.update({
    where: { id: scope.mediaId },
    data: {
      version: { increment: 1 },
      ...(scope.edition === "default" ? { availability } : {}),
    },
  });
  return true;
}
