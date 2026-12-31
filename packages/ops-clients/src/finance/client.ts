import { z } from "zod";
import { fetchJson, type Fetch } from "@shepherdjerred/ops-clients/http.ts";

/** The most rows Finance returns for one request. */
export const MAX_TRANSACTIONS = 200;

const AccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  institution: z.string().nullable(),
  balance: z.number(),
  /** How the balance is known: "synced", "entered", "imported" and so on. */
  origin: z.string(),
  /** The day the balance was true. */
  asOf: z.string().nullable(),
  /** Finance expected a newer balance by now, or cannot get one. */
  isOld: z.boolean(),
});
export type FinanceAccount = z.infer<typeof AccountSchema>;

const AccountsSchema = z.object({
  today: z.string(),
  netWorth: z.number(),
  owned: z.number(),
  owed: z.number(),
  groups: z.array(
    z.object({ id: z.string(), accounts: z.array(AccountSchema) }),
  ),
  /** Closed accounts, and accounts left out of net worth. */
  uncounted: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.string(),
      balance: z.number(),
      isNew: z.boolean(),
    }),
  ),
});

const TransactionsSchema = z.object({
  total: z.number(),
  transactions: z.array(
    z.object({
      id: z.string(),
      date: z.string(),
      merchant: z.string(),
      accountId: z.string(),
      account: z.string(),
      category: z.string().nullable(),
      amount: z.number(),
      status: z.string(),
      pending: z.boolean(),
    }),
  ),
});

const MonthSchema = z.object({
  month: z.string(),
  income: z.number(),
  equitySale: z.number(),
  spending: z.number(),
  kept: z.number(),
  debtPaid: z.number(),
  invested: z.number(),
  categories: z.array(
    z.object({ name: z.string(), amount: z.number(), count: z.number() }),
  ),
});

export type TransactionFilter = {
  readonly accountId?: string | undefined;
  readonly category?: string | undefined;
  readonly search?: string | undefined;
  readonly month?: string | undefined;
  readonly limit: number;
};

/** Reads Finance over its tRPC queries. It has no method that changes data. */
export class FinanceClient {
  constructor(
    readonly baseUrl: string,
    private readonly fetchFn: Fetch,
  ) {}

  private async query<T>(
    procedure: string,
    schema: z.ZodType<T>,
    input?: Readonly<Record<string, unknown>>,
  ): Promise<T> {
    const url = new URL(`/trpc/${procedure}`, this.baseUrl);
    if (input !== undefined) {
      url.searchParams.set("input", JSON.stringify(input));
    }
    const envelope = z.object({ result: z.object({ data: schema }) });
    const { result } = await fetchJson(
      this.fetchFn,
      { upstream: "Finance", url },
      envelope,
    );
    return result.data;
  }

  accounts() {
    return this.query("accounts.overview", AccountsSchema);
  }

  reviewCount() {
    return this.query("review.count", z.number());
  }

  transactions(filter: TransactionFilter) {
    return this.query("transactions.list", TransactionsSchema, filter);
  }

  async currentMonth(): Promise<string> {
    const { currentMonth } = await this.query(
      "months.list",
      z.object({ currentMonth: z.string() }),
    );
    return currentMonth;
  }

  month(month: string) {
    return this.query("months.get", MonthSchema, { month });
  }
}
