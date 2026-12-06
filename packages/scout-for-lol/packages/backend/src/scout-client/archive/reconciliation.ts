import { prisma } from "#src/database/index.ts";
import { runBoundedClaimBatch } from "#src/lib/bounded-claim-batch.ts";
import { isScoutClientEvidenceLive } from "#src/scout-client/access/policy.ts";
import { createPendingArchiveError } from "#src/storage/raw-json.ts";
import { persistRawObservation } from "./object-store.ts";
import { observationArchiveEnvelope } from "./envelope.ts";

const RETRY_AFTER_MS = 60_000;
const PAGE_SIZE = 100;
const CONCURRENCY = 4;

/** Every persisted observation is its own durable archive job, regardless of disposition. */
export async function reconcileRawClientObservations(
  now = new Date(),
): Promise<number> {
  if (!(await isScoutClientEvidenceLive())) return 0;
  const due = {
    rawArchivedAt: null,
    rawArchiveNextAttemptAt: { lte: now },
  };
  const rows = await prisma.scoutClientObservation.findMany({
    where: due,
    orderBy: [
      { rawArchiveNextAttemptAt: "asc" },
      { receivedAt: "asc" },
      { observationId: "asc" },
    ],
    take: PAGE_SIZE,
    select: { observationId: true, receivedAt: true },
  });
  return await runBoundedClaimBatch({
    items: rows,
    concurrency: CONCURRENCY,
    claim: async ({ observationId }, claimId) => {
      const claimed = await prisma.scoutClientObservation.updateMany({
        where: { ...due, observationId },
        data: {
          rawArchiveAttemptAt: new Date(),
          rawArchiveClaimId: claimId,
          rawArchiveNextAttemptAt: new Date(Date.now() + RETRY_AFTER_MS),
        },
      });
      return claimed.count > 0;
    },
    process: async ({ observationId }, claimId) =>
      await archiveClaimedRow(observationId, claimId),
    onError: async ({ observationId }, claimId) => {
      await prisma.scoutClientObservation.updateMany({
        where: {
          observationId,
          rawArchiveClaimId: claimId,
          rawArchivedAt: null,
        },
        data: {
          rawArchiveError: "Object archival failed; retry remains pending",
          rawArchiveClaimId: null,
        },
      });
    },
    failureMessage:
      "Raw client observation archival failed; durable jobs remain pending",
    createFailureError: (failures) =>
      createPendingArchiveError(
        "Raw client observation archival failed; durable jobs remain pending",
        failures.map(({ item, error }) => ({
          error,
          ageMs: now.getTime() - item.receivedAt.getTime(),
        })),
      ),
  });
}

async function archiveClaimedRow(
  observationId: string,
  claimId: string,
): Promise<number> {
  // Fetch only claimed payloads: a page of IDs must not buffer 100 large timelines.
  const row = await prisma.scoutClientObservation.findUniqueOrThrow({
    where: { observationId },
  });
  const rawEnvelope = observationArchiveEnvelope(row);
  if (row.rawEnvelope === null) {
    const frozen = await prisma.scoutClientObservation.updateMany({
      where: {
        observationId,
        rawArchiveClaimId: claimId,
        rawArchivedAt: null,
      },
      data: { rawEnvelope },
    });
    if (frozen.count === 0) return 0;
  }
  const object = await persistRawObservation({ ...row, rawEnvelope });
  const checkpoint = await prisma.scoutClientObservation.updateMany({
    where: {
      observationId,
      rawArchiveClaimId: claimId,
      rawArchivedAt: null,
    },
    data: {
      rawArchiveKey: object.key,
      rawArchiveDigest: object.digest,
      rawArchiveBytes: object.bytes,
      rawArchivedAt: new Date(),
      rawArchiveError: null,
      rawArchiveClaimId: null,
    },
  });
  return checkpoint.count;
}
