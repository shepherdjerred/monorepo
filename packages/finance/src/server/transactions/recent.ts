/** What arrived since a person last looked, however it was filed. */

import { severityOf } from "@shepherdjerred/finance/engine/surprise.ts";
import { AUTO_REVIEWER } from "@shepherdjerred/finance/server/grooming/apply.ts";
import {
  asJsonRecord,
  mapTransaction,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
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
  /** Everything up to here is in this answer. Pass it to `markSeen`. */
  readonly until: string;
  /** Unusual ones first, then the newest. */
  readonly items: readonly RecentItem[];
};

export type RecentActivity = {
  readonly get: () => Promise<Recent>;
  readonly markSeen: (until: string) => Promise<void>;
};

/** How far back to look for somebody who never has. */
const FIRST_LOOK_DAYS = 30;
const SEEN = { entityType: "review_seen", entityId: "default" } as const;

async function lastSeen(prisma: FinancePrismaClient): Promise<Date | null> {
  const latest = await prisma.auditEvent.findFirst({
    where: SEEN,
    orderBy: { createdAt: "desc" },
  });
  const until = asJsonRecord(latest?.after)["until"];
  return typeof until === "string" ? new Date(until) : null;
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
      const since = await lastSeen(prisma);
      const start = new Date(now.getTime() - FIRST_LOOK_DAYS * 86_400_000);
      const [rows, ledger] = await Promise.all([
        prisma.transaction.findMany({
          where: {
            isHidden: false,
            parentTransactionId: null,
            account: { status: { not: "excluded" } },
            // An import can add years of history at once.
            ...(since === null
              ? { date: { gte: start } }
              : { createdAt: { gt: since } }),
          },
          include: TX_INCLUDE,
          orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
        }),
        loadLedger(prisma),
      ]);
      const unseen = rows.filter((row) => isUnseen(row));
      const judged = ledger.judge(unseen.map((row) => row.id));
      return {
        since: since?.toISOString() ?? null,
        until: now.toISOString(),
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

    async markSeen(until) {
      const seen = await lastSeen(prisma);
      const next = new Date(
        Math.min(Date.parse(until), clock().getTime()),
      ).toISOString();
      // A page left open since yesterday must not bring old rows back.
      if (seen !== null && next <= seen.toISOString()) return;
      await prisma.auditEvent.create({
        data: {
          actor: "workbench",
          action: "review.seen",
          ...SEEN,
          after: { until: next },
        },
      });
    },
  };
}
