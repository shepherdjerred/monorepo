/** Credit scores: every reading is kept, and each can be corrected. */

import type {
  CreditScore as PrismaCreditScore,
  CreditScoreOrigin,
  Prisma,
} from "#generated/prisma/client.ts";
import {
  type Bureau,
  BUREAUS,
  latestByBureau,
  scoreChange,
  scoreProblem,
} from "@shepherdjerred/finance/engine/credit-scores.ts";
import { diffDays } from "@shepherdjerred/finance/engine/recurring.ts";
import { ledgerDay } from "@shepherdjerred/finance/server/ledger/date.ts";
import { formatFullDate } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  FinancePrismaTx,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { TRPCError } from "@trpc/server";

/** A month and a few days, since nobody checks on the exact day. */
const OLD_DAYS = 35;

export type NewScore = {
  readonly bureau: Bureau;
  readonly model: string;
  readonly score: number;
  readonly asOf: string; // YYYY-MM-DD
  /** Where it was read, such as a site's name. */
  readonly source: string | null;
};

export type ScoreEntry = NewScore & { readonly id: string };

export type BureauScores = {
  readonly bureau: Bureau;
  readonly latest:
    | (ScoreEntry & {
        /** Against the reading before it of the same bureau and model. */
        readonly change: {
          readonly points: number;
          readonly since: string;
        } | null;
      })
    | null;
  /** It is time to look again. */
  readonly isOld: boolean;
};

export type CreditScores = {
  readonly today: string;
  readonly bureaus: readonly BureauScores[];
  /** Newest first. */
  readonly entries: readonly ScoreEntry[];
};

export type CreditScoreStore = {
  readonly get: () => Promise<CreditScores>;
  /**
   * The one way in, for a person now and for anything automatic later. All of
   * them are saved, or none.
   */
  readonly record: (
    origin: CreditScoreOrigin,
    scores: readonly NewScore[],
  ) => Promise<{ readonly ids: readonly string[] }>;
  readonly correct: (id: string, score: NewScore) => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
};

const ACTOR = "workbench";

function toEntry(row: PrismaCreditScore): ScoreEntry {
  return {
    id: row.id,
    bureau: row.bureau,
    model: row.model,
    score: Number(row.score),
    asOf: formatFullDate(row.asOfDate),
    source: row.sourceName,
  };
}

function toData(input: NewScore, today: Date) {
  const problem = scoreProblem(input.model, input.score);
  if (problem !== null) {
    throw new TRPCError({ code: "BAD_REQUEST", message: problem });
  }
  const asOfDate = new Date(`${input.asOf}T00:00:00.000Z`);
  if (asOfDate.getTime() > today.getTime()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A score cannot be from the future.",
    });
  }
  return {
    bureau: input.bureau,
    model: input.model,
    score: BigInt(input.score),
    asOfDate,
    sourceName: input.source,
  };
}

function toAudit({ id: _id, ...score }: ScoreEntry): Prisma.InputJsonObject {
  return score;
}

async function audit(
  tx: FinancePrismaTx,
  action: string,
  id: string,
  states: {
    readonly before?: Prisma.InputJsonObject;
    readonly after?: Prisma.InputJsonObject;
  },
): Promise<void> {
  await tx.auditEvent.create({
    data: {
      actor: ACTOR,
      action: `credit_score.${action}`,
      entityType: "credit_score",
      entityId: id,
      ...states,
    },
  });
}

async function requireScore(
  tx: FinancePrismaTx,
  id: string,
): Promise<ScoreEntry> {
  const row = await tx.creditScore.findUnique({ where: { id } });
  if (row === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Score not found" });
  }
  return toEntry(row);
}

export function createCreditScoreStore(
  prisma: FinancePrismaClient,
  clock: () => Date,
): CreditScoreStore {
  return {
    async get() {
      const today = formatFullDate(ledgerDay(clock()));
      const rows = await prisma.creditScore.findMany({
        orderBy: [{ asOfDate: "asc" }, { createdAt: "asc" }],
      });
      const entries = rows.map((row) => toEntry(row));
      const newest = latestByBureau(entries);
      return {
        today,
        bureaus: BUREAUS.map((bureau) => {
          const latest = newest.get(bureau);
          return {
            bureau,
            latest:
              latest === undefined
                ? null
                : { ...latest, change: scoreChange(entries, latest) },
            isOld:
              latest !== undefined && diffDays(latest.asOf, today) > OLD_DAYS,
          };
        }),
        entries: entries.toReversed(),
      };
    },

    async record(origin, scores) {
      const data = scores.map((score) => toData(score, ledgerDay(clock())));
      return prisma.$transaction(async (tx) => {
        const ids: string[] = [];
        for (const row of data) {
          const created = await tx.creditScore.create({
            data: { ...row, origin },
          });
          await audit(tx, "record", created.id, {
            after: { ...toAudit(toEntry(created)), origin },
          });
          ids.push(created.id);
        }
        return { ids };
      });
    },

    async correct(id, score) {
      const data = toData(score, ledgerDay(clock()));
      await prisma.$transaction(async (tx) => {
        const before = await requireScore(tx, id);
        const after = await tx.creditScore.update({ where: { id }, data });
        await audit(tx, "correct", id, {
          before: toAudit(before),
          after: toAudit(toEntry(after)),
        });
      });
    },

    async remove(id) {
      await prisma.$transaction(async (tx) => {
        const before = await requireScore(tx, id);
        await tx.creditScore.delete({ where: { id } });
        await audit(tx, "remove", id, { before: toAudit(before) });
      });
    },
  };
}
