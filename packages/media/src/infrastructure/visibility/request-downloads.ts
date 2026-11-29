import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import {
  downloadEtaSeconds,
  StoredTorrentObservationSchema,
} from "#integrations/qbittorrent.ts";
import type { RequestList } from "#shared/api.ts";
import { GenerationsSchema } from "#shared/file-plan.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { observationFreshness } from "./torrent.ts";

const DownloadObservationSchema = z.object({
  torrent: StoredTorrentObservationSchema.pick({
    progress: true,
    state: true,
    eta: true,
  }),
});

/** Display the current reservation's transfer for the reader's own following requests. */
export async function readRequestDownloads(
  tx: Prisma.TransactionClient,
  userId: string,
  requestIds: string[],
) {
  const downloads = new Map<
    string,
    NonNullable<RequestList[number]["download"]>
  >();
  if (requestIds.length === 0) return downloads;

  const now = new Date();
  const { recoveryEpoch } = await tx.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
    select: { recoveryEpoch: true },
  });
  const rows = await tx.mediaRequest.findMany({
    where: {
      id: { in: requestIds },
      userId,
      active: true,
      excluded: false,
      // Direct requests can be for any edition. Episode fanout uses the
      // default edition's effective coverage rule.
      OR: effectiveRequestWhere.OR,
      target: { availability: "downloading" },
    },
    select: {
      id: true,
      mediaId: true,
      target: {
        select: {
          generation: true,
          reservations: {
            where: {
              attempt: {
                state: "downloading",
                recoveryEpoch,
                torrent: { owned: true, state: "downloading" },
              },
            },
            select: {
              generation: true,
              attempt: {
                select: {
                  generations: true,
                  torrent: {
                    select: {
                      id: true,
                      observation: true,
                      observedAt: true,
                      ownershipEpoch: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  const transferGroups = new Map<string, number>();
  for (const row of rows) {
    // The reservations relation joins on both mediaId and edition. Its
    // composite primary key permits at most one row for that target.
    const [reservation] = row.target.reservations;
    if (
      reservation?.generation !== row.target.generation ||
      GenerationsSchema.parse(reservation.attempt.generations)[row.mediaId] !==
        reservation.generation
    )
      continue;
    const { torrent } = reservation.attempt;
    if (
      !torrent?.observedAt ||
      observationFreshness(
        torrent.observedAt,
        torrent.ownershipEpoch,
        recoveryEpoch,
        now,
      ) !== "fresh"
    )
      continue;
    const snapshot = DownloadObservationSchema.safeParse(torrent.observation);
    if (!snapshot.success || snapshot.data.torrent.progress === 1) continue;
    const observation = snapshot.data.torrent;
    const transferGroup = transferGroups.get(torrent.id) ?? transferGroups.size;
    transferGroups.set(torrent.id, transferGroup);
    downloads.set(row.id, {
      progress: observation.progress,
      etaSeconds: downloadEtaSeconds(observation),
      observedAt: torrent.observedAt.toISOString(),
      transferGroup,
    });
  }
  return downloads;
}
