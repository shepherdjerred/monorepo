import type { CreditScore as PrismaCreditScore } from "#generated/prisma/client.ts";
import type { CreditScoreDelegate } from "@shepherdjerred/finance/server/credit/delegate.ts";

export function createCreditScoreDelegate(
  rows: Map<string, PrismaCreditScore>,
): CreditScoreDelegate {
  const rowOf = (id: string): PrismaCreditScore => {
    const row = rows.get(id);
    if (row === undefined) throw new Error(`Credit score ${id} not found`);
    return row;
  };
  const save = (row: PrismaCreditScore) => {
    rows.set(row.id, row);
    return Promise.resolve(row);
  };
  return {
    // A map keeps the order rows were added in, which breaks a tie in dates.
    findMany: () =>
      Promise.resolve(
        [...rows.values()].toSorted(
          (a, b) => a.asOfDate.getTime() - b.asOfDate.getTime(),
        ),
      ),
    findUnique: ({ where }) => Promise.resolve(rows.get(where.id) ?? null),
    create: ({ data }) => {
      const now = new Date();
      return save({
        id: crypto.randomUUID(),
        ...data,
        createdAt: now,
        updatedAt: now,
      });
    },
    update: ({ where, data }) => save({ ...rowOf(where.id), ...data }),
    delete: ({ where }) => {
      const row = rowOf(where.id);
      rows.delete(where.id);
      return Promise.resolve(row);
    },
  };
}
