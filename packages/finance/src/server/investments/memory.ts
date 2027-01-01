import type { HoldingRow, InvestmentDelegates } from "./delegates.ts";

type Saved<T extends { create: unknown }> = T["create"];
type Price = Saved<
  Parameters<InvestmentDelegates["securityPrice"]["upsert"]>[0]
>;
type Security = Awaited<ReturnType<InvestmentDelegates["security"]["upsert"]>>;

const key = (id: string, day: Date) => id + "-" + day.toISOString();

export function memoryInvestments(): InvestmentDelegates {
  const securities = new Map<string, Security>();
  const quotes = new Map<string, Price>();
  const positions = new Map<string, HoldingRow[]>();
  return {
    security: {
      upsert: ({ create }) => {
        const value = securities.get(create.ticker) ?? {
          ...create,
          id: create.ticker,
        };
        securities.set(value.id, value);
        return Promise.resolve(value);
      },
    },
    securityPrice: {
      upsert: ({ create }) =>
        Promise.resolve(
          quotes.set(key(create.securityId, create.asOfDate), create),
        ),
    },
    holding: {
      deleteMany: ({ where }) =>
        Promise.resolve(positions.delete(key(where.accountId, where.asOfDate))),
      createMany: ({ data }) => {
        for (const row of data) {
          const id = key(row.accountId, row.asOfDate);
          positions.set(id, [...(positions.get(id) ?? []), row]);
        }
        return Promise.resolve();
      },
      findMany: ({ where }) =>
        Promise.resolve(
          (positions.get(key(where.accountId, where.asOfDate)) ?? []).map(
            (row) => {
              const sec = securities.get(row.securityId);
              if (sec === undefined) throw new Error("Missing security");
              const price = quotes.get(key(sec.id, row.asOfDate));
              return {
                ...row,
                security: {
                  ...sec,
                  prices: price === undefined ? [] : [price],
                },
              };
            },
          ),
        ),
    },
  };
}
