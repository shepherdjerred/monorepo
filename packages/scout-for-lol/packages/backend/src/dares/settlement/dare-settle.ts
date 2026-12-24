import type { Prisma } from "#generated/prisma/client/index.js";
import {
  parseRelationalDareContract,
  readableRelationalDareContract,
} from "#src/dares/dare-common.ts";
import {
  matchTouchesRelationalDare,
  relationalDareMatchContext,
} from "#src/dares/evaluation/dare-match-eligibility.ts";
import type { DareNotificationDisposition } from "#src/dares/presentation/notify/dare-status-intent.ts";
import { collectDareBatch } from "#src/dares/settlement/dare-settle-batch.ts";
import {
  captureDareSqlForMatch,
  settleDareSqlAtDeadline,
} from "#src/dares/settlement/dare-settle-contract.ts";
import {
  DarePartialSettlementError,
  type DareSettlementSummary,
} from "#src/dares/settlement/dare-settle-types.ts";
import { voidDare } from "#src/dares/settlement/dare-void.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import { createLogger } from "#src/logger.ts";
import type { DareContract, CanonicalMatch } from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import * as Sentry from "@sentry/bun";

const logger = createLogger("dare-settle");

type ActiveDareRow = Prisma.DareGetPayload<{
  include: { targets: true };
}>;

function reportDareBatchFailure(
  stage: "inspect" | "settle",
  dare: { id: number },
  matchId: RiotMatchId,
  error: unknown,
): void {
  logger.error(
    `Could not ${stage} Dare ${dare.id.toString()} for ${matchId}:`,
    error,
  );
  Sentry.captureException(error, {
    tags: {
      source: `dare-${stage}`,
      matchId,
      dareId: dare.id.toString(),
    },
  });
}

async function inspectStoredContract(
  row: ActiveDareRow,
  prismaClient: ExtendedPrismaClient,
  options: {
    now: Date;
    matchId: RiotMatchId;
    notify: DareNotificationDisposition;
  },
): Promise<
  | { kind: "valid"; contract: DareContract }
  | { kind: "invalid"; summary: DareSettlementSummary | null }
> {
  const contract = readableRelationalDareContract(row.contractJson);
  if (contract !== null) return { kind: "valid", contract };
  const voided = await voidDare(row, "invalid_contract", prismaClient, options);
  return {
    kind: "invalid",
    summary: voided
      ? {
          dareId: row.id,
          serverId: row.serverId,
          channelId: row.channelId,
          resolution: "voided",
          value: null,
          finality: { value: null, final: true, reason: "contract_error" },
          proof: null,
        }
      : null,
  };
}

export async function settleDaresForMatch(
  matchData: CanonicalMatch,
  prismaClient: UnscopedPrismaClient = unscopedPrisma,
  options: {
    now?: Date | undefined;
    /** Whether this match is owed a public announcement. */
    notify?: DareNotificationDisposition | undefined;
  } = {},
): Promise<DareSettlementSummary[]> {
  const now = options.now ?? new Date();
  const notify = options.notify ?? "enqueue";
  const context = relationalDareMatchContext(matchData);
  if (context === null) return [];
  const rows = await prismaClient.dare.findMany({
    where: {
      dareState: "active",
      activatedAt: { lt: context.gameStartAt },
      deadlineAt: { gte: context.gameEndAt },
    },
    include: { targets: { orderBy: { id: "asc" } } },
    orderBy: { id: "asc" },
  });
  const summaries: DareSettlementSummary[] = [];
  const contracts: {
    row: ActiveDareRow;
    contract: DareContract;
  }[] = [];
  const inspected = await collectDareBatch(
    rows,
    async (row) => ({
      row,
      outcome: await inspectStoredContract(row, prismaClient, {
        now,
        matchId: matchData.metadata.matchId,
        notify,
      }),
    }),
    (row, error) => {
      reportDareBatchFailure("inspect", row, matchData.metadata.matchId, error);
    },
  );
  for (const result of inspected.values) {
    if (result.outcome.kind === "valid") {
      contracts.push({ row: result.row, contract: result.outcome.contract });
    } else if (result.outcome.summary !== null) {
      summaries.push(result.outcome.summary);
    }
  }
  const relevant = contracts.filter(({ contract }) =>
    matchTouchesRelationalDare(matchData, contract),
  );
  if (relevant.length === 0) {
    if (inspected.firstFailure !== null) {
      throw new DarePartialSettlementError(
        summaries,
        inspected.firstFailure.error,
      );
    }
    return summaries;
  }
  const captured = await collectDareBatch(
    relevant,
    async ({ row, contract }) =>
      await captureDareSqlForMatch({
        dare: row,
        contract,
        matchData,
        prismaClient,
        now,
        notify,
      }),
    ({ row }, error) => {
      reportDareBatchFailure("settle", row, matchData.metadata.matchId, error);
    },
  );
  for (const summary of captured.values) {
    if (summary !== undefined) summaries.push(summary);
  }
  const firstFailure = inspected.firstFailure ?? captured.firstFailure;
  if (firstFailure !== null) {
    throw new DarePartialSettlementError(summaries, firstFailure.error);
  }
  return summaries;
}

export async function settleActiveDareAtBound(
  dare: ActiveDareRow,
  prismaClient: ExtendedPrismaClient = prisma,
  now: Date = new Date(),
): Promise<DareSettlementSummary | undefined> {
  if (dare.contractJson === null) {
    throw new Error(`Active Dare ${dare.id.toString()} has no contract.`);
  }
  const contract = parseRelationalDareContract(dare.contractJson);
  return await settleDareSqlAtDeadline(dare, contract, prismaClient, now);
}

/**
 * Every Dare a match's settlement made terminal, read from the Dares
 * themselves.
 *
 * Settlement returns a summary only for the transition that committed it, so
 * an attempt that resumes after an earlier one resolved a Dare gets nothing
 * back for it. The settling transaction stamps `settledMatchId`, which is what
 * lets the receipt still name that Dare.
 */
export async function listDareIdsSettledByMatch(
  matchId: RiotMatchId,
  prismaClient: UnscopedPrismaClient = unscopedPrisma,
): Promise<number[]> {
  const rows = await prismaClient.dare.findMany({
    where: { settledMatchId: matchId },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => row.id);
}
