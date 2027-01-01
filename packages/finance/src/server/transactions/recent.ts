/** What arrived since a person last looked, however it was filed. */

import { severityOf } from "@shepherdjerred/finance/engine/surprise.ts";
import { AUTO_REVIEWER } from "@shepherdjerred/finance/server/grooming/apply.ts";
import {
  asJsonRecord,
  mapTransaction,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type { TransactionRow } from "@shepherdjerred/finance/server/types.ts";
import { loadLedger, type SurpriseView } from "./surprises.ts";

export type RecentItem = {
  readonly transaction: TransactionRow;
  readonly surprises: readonly SurpriseView[];
};

export type Recent = {
  /** When a person last said they had seen everything; null is never. */
  readonly since: string | null;
  /** Pass both to `markSeen`. */
  readonly until: string;
  /** Seen, but so new that others from the same moment may still arrive. */
  readonly latestIds: readonly string[];
  /** Unusual ones first, then the newest. */
  readonly items: readonly RecentItem[];
};

export type RecentActivity = {
  readonly get: () => Promise<Recent>;
  readonly markSeen: (
    seen: Pick<Recent, "until" | "latestIds">,
  ) => Promise<void>;
};

/** How far back to look for somebody who never has. */
const FIRST_LOOK_DAYS = 30;
/**
 * A row is dated when it is written but shows up when its sync is saved, so
 * one can appear among rows that were already looked at.
 */
const ARRIVAL_MS = 2 * BATCH_TRANSACTION.timeout;
const SEEN = { entityType: "review_seen", entityId: "default" } as const;

async function lastSeen(prisma: FinancePrismaClient): Promise<{
  readonly until: Date;
  readonly ids: ReadonlySet<unknown>;
} | null> {
  const latest = await prisma.auditEvent.findFirst({
    where: SEEN,
    orderBy: { createdAt: "desc" },
  });
  const { until, latestIds } = asJsonRecord(latest?.after);
  return typeof until === "string"
    ? {
        until: new Date(until),
        ids: new Set(Array.isArray(latestIds) ? latestIds : []),
      }
    : null;
}

/** A person has already seen what they filed themselves. */
function isUnseen(row: PrismaTransactionWithRelations): boolean {
  return (
    row.needsReview ||
    row.reviewedBy === null ||
    row.reviewedBy === AUTO_REVIEWER
  );
}

export function createRecentActivity(
  prisma: FinancePrismaClient,
  clock: () => Date,
): RecentActivity {
  return {
    async get() {
      const now = clock();
      const seen = await lastSeen(prisma);
      const since = seen?.until ?? null;
      const start = new Date(now.getTime() - FIRST_LOOK_DAYS * 86_400_000);
      const [rows, ledger] = await Promise.all([
        prisma.transaction.findMany({
          where: {
            isHidden: false,
            parentTransactionId: null,
            account: { status: { not: "excluded" } },
            // An import can add years of history at once.
            date: { gte: start },
            ...(since === null
              ? {}
              : {
                  createdAt: {
                    gt: new Date(since.getTime() - ARRIVAL_MS),
                  },
                }),
          },
          include: TX_INCLUDE,
          orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
        }),
        loadLedger(prisma),
      ]);
      const unseen = rows.filter(
        (row) => isUnseen(row) && seen?.ids.has(row.id) !== true,
      );
      const judged = ledger.judge(unseen.map((row) => row.id));
      return {
        since: since?.toISOString() ?? null,
        until: now.toISOString(),
        latestIds: rows
          .filter((row) => row.createdAt.getTime() > now.getTime() - ARRIVAL_MS)
          .map((row) => row.id),
        items: unseen
          .toSorted(
            (a, b) =>
              severityOf(judged(b.id).surprises) -
              severityOf(judged(a.id).surprises),
          )
          .map((row) => ({
            transaction: mapTransaction(row),
            surprises: judged(row.id).views,
          })),
      };
    },

    async markSeen({ until, latestIds }) {
      const seen = await lastSeen(prisma);
      const next = new Date(
        Math.min(Date.parse(until), clock().getTime()),
      ).toISOString();
      // A page left open since yesterday must not bring old rows back.
      if (seen !== null && next <= seen.until.toISOString()) return;
      await prisma.auditEvent.create({
        data: {
          actor: "workbench",
          action: "review.seen",
          ...SEEN,
          after: { until: next, latestIds: [...latestIds] },
        },
      });
    },
  };
}
