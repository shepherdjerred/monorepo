import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { personalClaimWhere } from "#infrastructure/request-claims.ts";
import type { StuckRequest } from "#shared/loud-failures/stuck.ts";

const wanted = {
  edition: "default",
  desiredPresence: true,
  monitoring: true,
} as const;

/** How long a request may go without progress before someone is told. */
export const STUCK_AFTER_MS = 86_400_000;

/**
 * Movies and episodes someone asked for that could have been here by now: out
 * for a day, asked for at least a day ago, and either without a download or with
 * one whose import first stopped a day ago and still has not finished.
 */
export async function readStuckRequests(
  tx: Prisma.TransactionClient,
  now: Date,
  mediaIds?: readonly string[],
): Promise<Map<string, StuckRequest>> {
  if (mediaIds?.length === 0) return new Map();
  const before = new Date(now.getTime() - STUCK_AFTER_MS);
  const day = before.toISOString().slice(0, 10);
  const stopped = await readStoppedImports(tx, before, mediaIds);
  const candidates = await tx.mediaItem.findMany({
    where: {
      ...(mediaIds === undefined ? {} : { id: { in: [...mediaIds] } }),
      requests: {
        some: { ...personalClaimWhere, interestRenewedAt: { lte: before } },
      },
      AND: [
        {
          OR: [
            { id: { in: [...stopped.keys()] }, intents: { some: wanted } },
            {
              intents: {
                some: {
                  ...wanted,
                  availability: { in: ["wanted", "searching"] },
                },
              },
              acquisitionReservations: { none: {} },
            },
          ],
        },
        {
          OR: [
            { kind: "episode", airDate: { lte: before } },
            {
              kind: "movie",
              releaseDates: {
                some: {
                  kind: { in: ["digital", "physical"] },
                  date: { lte: day },
                },
              },
            },
            // TMDB has no home release for many older films.
            { kind: "movie", year: { lt: now.getUTCFullYear() } },
          ],
        },
      ],
    },
    select: {
      id: true,
      requests: {
        where: personalClaimWhere,
        select: { interestRenewedAt: true },
        orderBy: { interestRenewedAt: "asc" },
        take: 1,
      },
    },
  });
  if (candidates.length === 0) return new Map();
  const attempts = await tx.operation.findMany({
    where: {
      kind: { in: ["reconcile_media", "acquire_release"] },
      targetId: { in: candidates.map((item) => item.id) },
    },
    orderBy: [{ targetId: "asc" }, { createdAt: "desc" }],
    distinct: ["targetId"],
    select: { targetId: true, result: true },
  });
  const reasons = new Map(
    attempts.map((attempt) => [attempt.targetId, reasonOf(attempt.result)]),
  );
  return new Map(
    candidates.flatMap((item) => {
      const asked = item.requests[0]?.interestRenewedAt;
      return asked === undefined
        ? []
        : [
            [
              item.id,
              {
                reason:
                  stopped.get(item.id) ?? reasons.get(item.id) ?? "not_started",
                since: asked.toISOString(),
              },
            ] as const,
          ];
    }),
  );
}

/**
 * Titles whose download is held by an import that stopped, and why it did. A
 * retry every few hours is a new operation, so the first one keeps the time.
 */
async function readStoppedImports(
  tx: Prisma.TransactionClient,
  before: Date,
  mediaIds?: readonly string[],
): Promise<Map<string, string>> {
  const reservationScope =
    mediaIds === undefined ? {} : { mediaId: { in: [...mediaIds] } };
  const attempts = await tx.acquisitionAttempt.findMany({
    where: { edition: "default", reservations: { some: reservationScope } },
    select: {
      operationId: true,
      coordinatorOperationId: true,
      reservations: {
        ...(mediaIds === undefined ? {} : { where: reservationScope }),
        select: { mediaId: true },
      },
    },
  });
  if (attempts.length === 0) return new Map();
  const operations = await tx.operation.findMany({
    where: {
      id: {
        in: attempts.flatMap((attempt) => [
          attempt.operationId,
          ...(attempt.coordinatorOperationId === null
            ? []
            : [attempt.coordinatorOperationId]),
        ]),
      },
    },
    select: { id: true, status: true, result: true, updatedAt: true },
  });
  const byId = new Map(operations.map((one) => [one.id, one]));
  return new Map(
    attempts.flatMap((attempt) => {
      const first = byId.get(attempt.operationId);
      const latest = byId.get(
        attempt.coordinatorOperationId ?? attempt.operationId,
      );
      if (first === undefined || latest === undefined)
        throw new Error("A download lost its operation");
      if (
        first.updatedAt > before ||
        !["reconciling", "failed"].includes(latest.status)
      )
        return [];
      const reason = reasonOf(latest.result) ?? "import_stopped";
      return attempt.reservations.map(
        (held) => [held.mediaId, reason] as const,
      );
    }),
  );
}

function reasonOf(result: Prisma.JsonValue): string | null {
  return (
    z.object({ reason: z.string().nullish() }).nullable().parse(result)
      ?.reason ?? null
  );
}
