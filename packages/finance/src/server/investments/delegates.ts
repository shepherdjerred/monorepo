type SecurityData = {
  ticker: string;
  name: string;
  assetClass: string;
  currency: string;
};
type Quote = {
  securityId: string;
  asOfDate: Date;
  priceCents: bigint;
  source: string;
};
type Day = { accountId: string; asOfDate: Date };
export type HoldingRow = Day & {
  securityId: string;
  quantity: number;
  costBasisCents: bigint | null;
  marketValueCents: bigint;
};
export type InvestmentDelegates = {
  security: {
    upsert: (args: {
      where: { ticker: string };
      create: SecurityData;
      update: Record<string, never>;
    }) => Promise<SecurityData & { id: string }>;
  };
  securityPrice: {
    upsert: (args: {
      where: { securityId_asOfDate: { securityId: string; asOfDate: Date } };
      create: Quote;
      update: Pick<Quote, "priceCents" | "source">;
    }) => Promise<unknown>;
  };
  holding: {
    deleteMany: (args: { where: Day }) => Promise<unknown>;
    createMany: (args: { data: HoldingRow[] }) => Promise<unknown>;
    findMany: (args: {
      where: Day;
      include: {
        security: { include: { prices: { where: { asOfDate: Date } } } };
      };
    }) => Promise<
      (Omit<HoldingRow, "quantity"> & {
        quantity: { toString: () => string };
        security: SecurityData & { prices: Quote[] };
      })[]
    >;
  };
};
