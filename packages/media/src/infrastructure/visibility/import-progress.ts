import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { StoredTorrentObservationSchema } from "#integrations/qbittorrent.ts";
import { GenerationsSchema } from "#shared/file-plan.ts";
import type { MovieImportProgress } from "#shared/visibility/import-progress.ts";
import {
  readChangedMovieCatalogs,
  type HeldMovieImport,
} from "./import-catalog.ts";

type Scope = { mediaId: string; edition: string };

export function importProgressKey({ mediaId, edition }: Scope): string {
  return JSON.stringify([mediaId, edition]);
}

const CompletionObservation = z.object({
  torrent: StoredTorrentObservationSchema.pick({ progress: true }),
});
const ReconciliationResult = z
  .object({ reason: z.string().nullable().optional() })
  .nullable();

function blockedReason(
  reason: string,
): Extract<MovieImportProgress, { state: "blocked" }>["reason"] {
  switch (reason) {
    case "movie_file_operation_conflict":
      return "staging_conflict";
    case "plex_exclusion_proof_required":
      return "plex_verification";
    case "publication_authority_expired":
      return "processing_window_expired";
    case "movie_retry_choice_changed":
      return "request_verification";
    default:
      return "other";
  }
}

/** Read only work still held by the selected movie editions in this snapshot. */
export async function readMovieImportProgress(
  tx: Prisma.TransactionClient,
  scopes: Scope[],
  epoch?: number,
) {
  const progress = new Map<string, MovieImportProgress>();
  if (scopes.length === 0) return progress;
  const runtime =
    epoch === undefined
      ? await tx.mediaRuntimeState.findUniqueOrThrow({
          where: { id: "singleton" },
          select: { recoveryEpoch: true },
        })
      : { recoveryEpoch: epoch };
  const { recoveryEpoch } = runtime;
  const now = Date.now();
  const reservations = await tx.acquisitionReservation.findMany({
    where: {
      OR: scopes,
      attempt: {
        recoveryEpoch,
        state: { in: ["downloading", "ready", "validating", "imported"] },
      },
    },
    select: {
      mediaId: true,
      edition: true,
      generation: true,
      target: {
        select: {
          generation: true,
          editionRootId: true,
          automationEpoch: true,
        },
      },
      attempt: {
        select: {
          mediaIds: true,
          releaseId: true,
          identityEvidence: true,
          state: true,
          generations: true,
          operationId: true,
          coordinatorOperationId: true,
          torrent: {
            select: {
              owned: true,
              ownershipEpoch: true,
              state: true,
              observedAt: true,
              observation: true,
            },
          },
        },
      },
    },
  });
  const current = reservations.flatMap((row) => {
    const { attempt } = row;
    if (
      row.generation !== row.target.generation ||
      GenerationsSchema.parse(attempt.generations)[row.mediaId] !==
        row.generation
    )
      return [];
    // Completion remains recorded even after speed and ETA cease to be current.
    const { torrent } = attempt;
    const complete = () =>
      torrent?.owned === true &&
      torrent.ownershipEpoch === recoveryEpoch &&
      torrent.state === "seeding" &&
      torrent.observedAt !== null &&
      torrent.observedAt.getTime() <= now &&
      torrent.observation !== null &&
      CompletionObservation.parse(torrent.observation).torrent.progress === 1;
    if (attempt.state === "downloading" && !complete()) return [];
    return [
      {
        key: importProgressKey(row),
        mediaId: row.mediaId,
        operationId: attempt.coordinatorOperationId ?? attempt.operationId,
        reservation: row,
        complete,
        state: attempt.state === "imported" ? "importing" : "checking",
      } as const,
    ];
  });
  if (current.length === 0) return progress;
  const operations = await tx.operation.findMany({
    where: { id: { in: current.map((row) => row.operationId) } },
    select: {
      id: true,
      targetId: true,
      status: true,
      result: true,
      kind: true,
      payload: true,
    },
  });
  const byId = new Map(
    operations.map((operation) => [operation.id, operation]),
  );
  const held: HeldMovieImport[] = [];
  for (const row of current) {
    const operation = byId.get(row.operationId);
    if (operation?.targetId !== row.mediaId) continue;
    const reason =
      operation.status === "reconciling"
        ? ReconciliationResult.parse(operation.result)?.reason
        : null;
    const blocked =
      reason !== undefined &&
      reason !== null &&
      reason !== "" &&
      reason !== "movie_staging_checkpoint";
    const { reservation } = row;
    if (
      reason === "movie_file_operation_conflict" &&
      reservation.attempt.state === "validating" &&
      reservation.attempt.coordinatorOperationId === operation.id &&
      reservation.target.editionRootId === reservation.mediaId &&
      reservation.target.automationEpoch === recoveryEpoch &&
      row.complete()
    )
      held.push({ key: row.key, reservation, operation });
    progress.set(
      row.key,
      blocked
        ? { state: "blocked", reason: blockedReason(reason) }
        : { state: row.state },
    );
  }
  for (const key of await readChangedMovieCatalogs(tx, held))
    progress.set(key, { state: "blocked", reason: "catalog_verification" });
  return progress;
}
