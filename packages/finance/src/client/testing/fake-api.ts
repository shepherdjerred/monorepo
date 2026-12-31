/** The API as browser tests see it: made-up answers that edits change. */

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

export const TODAY = "2030-04-18";
const CATEGORIES = ["Books", "Eating out", "Groceries", "Pets"];

function waiting(
  id: string,
  merchant: string,
  suggestion: ReviewItem["suggestion"],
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
      note: null,
      splits: [],
    },
    suggestion,
    reason: suggestion?.reason ?? null,
  };
}

function match(category: string): ReviewItem["suggestion"] {
  return {
    category,
    reason: `You put all 9 earlier ones from here in ${category}.`,
    isMatch: true,
  };
}

function detailOf({ transaction, reason }: ReviewItem): TransactionDetail {
  return {
    ...transaction,
    statement: `${transaction.merchant.toUpperCase()} 0001`,
    countsAs: "spending",
    receipts: [],
    filedBy: null,
    filedOn: null,
    reason,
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

const BILL = {
  account: "Example Card",
  category: "Pets",
  cadence: "monthly",
  isEstimate: false,
  priceChange: null,
} as const;

const BILLS: Outputs["bills"]["get"] = {
  today: TODAY,
  month: "2030-04",
  due: [
    {
      ...BILL,
      id: "gym",
      merchant: "Example Gym",
      status: "due",
      date: "2030-04-25",
      amount: 40,
      transactionId: null,
    },
  ],
  paid: [
    {
      ...BILL,
      id: "stream",
      merchant: "Example Stream",
      status: "paid",
      date: "2030-04-12",
      amount: 15,
      priceChange: { from: 10, to: 15, since: "2030-04-12" },
      transactionId: "cafe",
    },
  ],
  later: [],
  dueTotal: 40,
  paidTotal: 15,
};

const ACCOUNT: Outputs["accounts"]["get"] = {
  id: "card",
  name: "Example Card",
  institution: "Example Bank",
  mask: "0001",
  group: "cards",
  balance: -250,
  origin: "estimated",
  asOf: TODAY,
  isOld: false,
  history: [
    { month: "2030-03", balance: -200 },
    { month: "2030-04", balance: -250 },
  ],
};

const OVERVIEW: Outputs["accounts"]["overview"] = {
  today: TODAY,
  netWorth: 1150,
  owned: 1400,
  owed: 250,
  count: 1,
  groups: [{ id: "cards", total: -250, accounts: [ACCOUNT] }],
  uncounted: [
    {
      id: "new",
      name: "New Savings",
      status: "excluded",
      reason: null,
      balance: 75,
      isNew: true,
    },
  ],
};

const SOURCES: Outputs["sources"]["list"] = [
  {
    id: "bank",
    provider: "simplefin",
    name: "Example Bank",
    status: "needs_login",
    detail: null,
    lastSuccessAt: "2030-04-10T12:00:00.000Z",
    accounts: ["Example Card"],
  },
];

export type FakeApi = {
  readonly client: TRPCClient<AppRouter>;
  /** Every change asked for, in order. */
  readonly edits: readonly (readonly [string, unknown])[];
  /** Makes one procedure fail until told otherwise. */
  readonly fail: (path: string | null) => void;
};

export function createFakeApi(): FakeApi {
  let queue: readonly ReviewItem[] = [
    waiting("cafe", "Example Cafe", match("Eating out")),
    waiting("shop", "Example Shop", match("Groceries")),
    waiting("books", "Example Books", {
      category: "Books",
      reason: "The name suggests a book shop.",
      isMatch: false,
    }),
    waiting("odd", "ODDCO 77", null),
  ];
  const all = new Map(queue.map((item) => [item.transaction.id, item]));
  const undo = new Map<string, readonly ReviewItem[]>();
  const edits: (readonly [string, unknown])[] = [];
  const hidden = new Set<string>();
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
    "review.list": () => queue,
    "review.count": () => queue.length,
    "review.acceptMatches": ({ ids }: Inputs["review"]["acceptMatches"]) =>
      take(ids),
    "bills.get": () => BILLS,
    "accounts.overview": () => OVERVIEW,
    "accounts.get": () => ACCOUNT,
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
    "transactions.undo": ({ undoId }: Inputs["transactions"]["undo"]) => {
      queue = undo.get(undoId) ?? queue;
      hidden.clear();
      return { ids: [], undoId: null };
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
  };
}
