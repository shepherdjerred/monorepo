/** The API as browser tests see it: made-up answers that edits change. */

import { fakeInvestments } from "@shepherdjerred/finance/client/investments/fake-investments.ts";
import type { AppRouter } from "@shepherdjerred/finance/server/router.ts";
import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";
import type {
  ReviewItem,
  TransactionDetail,
} from "@shepherdjerred/finance/server/transactions/reads.ts";
import {
  createTRPCClient,
  routerType,
  type TRPCClient,
  TRPCClientError,
  type TRPCLink,
} from "@trpc/client";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { observable } from "@trpc/server/observable";

type Inputs = inferRouterInputs<AppRouter>;
type Outputs = inferRouterOutputs<AppRouter>;

import { ACCOUNT, BILLS, OVERVIEW, SOURCES, TODAY } from "./fake-accounts.ts";
import { createFakeScores } from "./fake-scores.ts";
import { createFakeBenefits } from "./fake-benefits.ts";
import { trendsOf } from "./fake-trends.ts";

const CATEGORIES = ["Books", "Eating out", "Groceries", "Pets"];

function waiting(
  id: string,
  merchant: string,
  suggestion: ReviewItem["suggestion"],
  surprises: ReviewItem["surprises"] = [],
): ReviewItem {
  return {
    transaction: {
      id,
      date: "2030-04-17",
      merchant,
      accountId: "card",
      account: "Example Card",
      category: null,
      amount: -12.5,
      status: "review",
      pending: false,
      hidden: false,
      flagged: false,
      note: null,
      splits: [],
    },
    suggestion,
    reason: suggestion?.reason ?? null,
    surprises,
    isUsual: suggestion !== null && surprises.length === 0,
  };
}

function match(category: string): ReviewItem["suggestion"] {
  return {
    category,
    reason: `You put all 9 earlier ones from here in ${category}.`,
    isMatch: true,
    keepsKind: true,
  };
}

function detailOf({
  transaction,
  reason,
  surprises,
}: ReviewItem): TransactionDetail {
  return {
    ...transaction,
    statement: `${transaction.merchant.toUpperCase()} 0001`,
    countsAs: "spending",
    receipts: [],
    filedBy: null,
    filedOn: null,
    reason,
    surprises,
  };
}

function monthOf(month: string): MonthDetail {
  return {
    month,
    netWorth: 1150,
    owned: 1400,
    owed: 250,
    change: 150,
    bridge: {
      start: 1000,
      end: 1150,
      change: 150,
      countedSale: 250,
      uncountedSaleIds: [],
      steps: [
        { id: "pay", amount: 400, parts: [] },
        { id: "spending", amount: -300, parts: [] },
        {
          id: "other",
          amount: 50,
          parts: [
            {
              kind: "account",
              accountId: "card",
              name: "Example Card",
              amount: 50,
            },
          ],
        },
      ],
    },
    income: 400,
    equitySale: 250,
    spending: 300,
    kept: 350,
    keptRateBps: 2500,
    keptRateWithEquityBps: 5385,
    debtPaid: 100,
    invested: 0,
    addedToCash: 250,
    categories: [
      { name: "Groceries", amount: 250, count: 1 },
      { name: "Uncategorized", amount: 50, count: 1 },
    ],
  };
}

const MONTHS: Outputs["months"]["list"] = {
  today: TODAY,
  currentMonth: "2030-04",
  months: Array.from({ length: 28 }, (_item, index) => {
    const month = `${String(2028 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, "0")}`;
    const { netWorth, owned, owed, change } = monthOf(month);
    return {
      month,
      netWorth,
      owned,
      owed,
      change: index === 0 ? null : change,
    };
  }),
};

/** Filed without asking anybody, though the price went up. */
const FILED: Outputs["review"]["recent"]["items"][number] = {
  transaction: {
    ...waiting("stream", "Example Stream", null).transaction,
    category: "Pets",
    status: "auto",
  },
  surprises: [{ kind: "price_rise", from: 10, to: 15 }],
};

const EQUITY: Outputs["equity"]["get"] = {
  today: TODAY,
  asOf: TODAY,
  reportedValue: 2000,
  quote: { price: 20, date: TODAY, fromWorkbook: false },
  upcoming: [
    {
      date: "2030-06-20",
      shares: 100,
      grants: [{ date: "2029-01-01", shares: 100 }],
      rate: 0.41,
      rateDate: "2029-06-20",
    },
  ],
  history: [],
};

export type FakeApi = {
  readonly client: TRPCClient<AppRouter>;
  /** Every change asked for, in order. */
  readonly edits: readonly (readonly [string, unknown])[];
  /** Makes one procedure fail until told otherwise. */
  readonly fail: (path: string | null) => void;
  readonly clearScores: () => void;
};

export function createFakeApi(): FakeApi {
  let queue: readonly ReviewItem[] = [
    waiting(
      "books",
      "Example Books",
      {
        category: "Books",
        reason: "The name suggests a book shop.",
        isMatch: false,
        keepsKind: true,
      },
      [{ kind: "larger", usual: 4 }],
    ),
    waiting("odd", "ODDCO 77", null, [{ kind: "first_time" }]),
    waiting("cafe", "Example Cafe", match("Eating out")),
    waiting("shop", "Example Shop", match("Groceries")),
  ];
  const all = new Map(queue.map((item) => [item.transaction.id, item]));
  const undo = new Map<string, readonly ReviewItem[]>();
  const edits: (readonly [string, unknown])[] = [];
  const hidden = new Set<string>();
  const scores = createFakeScores(TODAY);
  let account = ACCOUNT;
  let overview = OVERVIEW;
  let seenUntil: string | null = null;
  let failing: string | null = null;

  const take = (ids: readonly string[]) => {
    const undoId = `undo-${String(undo.size + 1)}`;
    undo.set(undoId, queue);
    queue = queue.filter((item) => !ids.includes(item.transaction.id));
    return { ids, undoId };
  };
  const itemOf = (id: string) => {
    const item = all.get(id);
    if (item === undefined) throw new Error("Transaction not found");
    return detailOf(item);
  };
  const listed = () =>
    [...all.values()]
      .map((item) => item.transaction)
      .filter((row) => !hidden.has(row.id));

  const answers: Readonly<Record<string, (input: never) => unknown>> = {
    ...createFakeBenefits(),
    "investments.get": () => fakeInvestments,
    "equity.get": () => EQUITY,
    "months.list": () => MONTHS,
    "months.get": ({ month }: Inputs["months"]["get"]) => monthOf(month),
    "months.rows": ({ month }: Inputs["months"]["rows"]) => ({
      total: -250,
      usual: -200,
      rows: [
        {
          id: "shop",
          transactionId: "shop",
          date: `${month}-09`,
          merchant: "Example Shop",
          account: "Example Card",
          category: "Groceries",
          amount: -250,
        },
      ],
    }),
    "review.corrections": () => null,
    "review.list": () => queue,
    "review.count": () => queue.length,
    "review.acceptUsual": ({ ids }: Inputs["review"]["acceptUsual"]) =>
      take(ids),
    "review.recent": () => ({
      since: seenUntil,
      until: `${TODAY}T18:00:00.000Z`,
      latestIds: [],
      items: seenUntil === null ? [FILED] : [],
    }),
    "review.markSeen": ({ until }: Inputs["review"]["markSeen"]) => {
      seenUntil = until;
      return null;
    },
    "trends.get": ({ range }: Inputs["trends"]["get"]) =>
      trendsOf(TODAY, range),
    "credit.get": () => scores.get(),
    "credit.add": ({ scores: added }: Inputs["credit"]["add"]) =>
      scores.add(added),
    "credit.correct": (score: Inputs["credit"]["correct"]) => {
      scores.correct(score);
      return null;
    },
    "credit.remove": ({ id }: Inputs["credit"]["remove"]) => {
      scores.remove(id);
      return null;
    },
    "bills.get": () => BILLS,
    "bills.save": () => null,
    "accounts.overview": () => overview,
    "accounts.get": () => account,
    "accounts.setStatus": ({
      id,
      status,
      reason,
    }: Inputs["accounts"]["setStatus"]) => {
      if (id === account.id) {
        account = { ...account, status, statusReason: reason };
      }
      overview = {
        ...overview,
        uncounted: overview.uncounted.filter((item) => item.id !== id),
      };
      return null;
    },
    "accounts.setLimit": () => null,
    "accounts.setBalance": () => null,
    "accounts.all": () => [{ id: "card", name: "Example Card" }],
    "sources.list": () => SOURCES,
    "categories.list": () => CATEGORIES,
    "rules.list": () => ({
      rules: [
        {
          id: "rule",
          name: "Cafes",
          match: 'merchant contains "cafe"',
          action: "Eating out",
          enabled: true,
        },
      ],
      hintsText: "",
    }),
    "transactions.list": () => ({
      transactions: listed(),
      total: listed().length,
    }),
    "transactions.get": ({ id }: Inputs["transactions"]["get"]) => itemOf(id),
    "transactions.setCategory": ({
      id,
    }: Inputs["transactions"]["setCategory"]) => take([id]),
    "transactions.setHidden": ({ id }: Inputs["transactions"]["setHidden"]) => {
      hidden.add(id);
      return take([id]);
    },
    "transactions.setFlagged": ({
      id,
      flagged,
    }: Inputs["transactions"]["setFlagged"]) => {
      const undoId = `undo-${String(undo.size + 1)}`;
      undo.set(undoId, queue);
      queue = queue.map((item) =>
        item.transaction.id === id
          ? { ...item, transaction: { ...item.transaction, flagged } }
          : item,
      );
      return { ids: [id], undoId };
    },
    "transactions.undo": ({ undoId }: Inputs["transactions"]["undo"]) => {
      const before = undo.get(undoId) ?? queue;
      const kept = new Map(queue.map((item) => [item.transaction.id, item]));
      const ids = before
        .filter((item) => kept.get(item.transaction.id) !== item)
        .map((item) => item.transaction.id);
      queue = before;
      hidden.clear();
      return { ids, undoId: null };
    },
  };

  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable((observer) => {
        const answer = Object.entries(answers).find(
          ([path]) => path === op.path,
        )?.[1];
        if (op.type === "mutation") edits.push([op.path, op.input]);
        if (answer === undefined || failing === op.path) {
          observer.error(new TRPCClientError("The database is away"));
          return;
        }
        const data: unknown = Reflect.apply(answer, undefined, [op.input]);
        observer.next({ result: { type: "data", data } });
        observer.complete();
      });

  return {
    client: createTRPCClient({
      router: routerType<AppRouter>(),
      links: [link],
    }),
    edits,
    fail: (path) => {
      failing = path;
    },
    clearScores: () => {
      scores.clear();
    },
  };
}
