/** Made-up accounts and bills for browser tests. */

import type { AppRouter } from "@shepherdjerred/finance/server/router.ts";
import type { inferRouterOutputs } from "@trpc/server";

type Outputs = inferRouterOutputs<AppRouter>;

export const TODAY = "2030-04-18";

const BILL = {
  account: "Example Card",
  category: "Pets",
  cadence: "monthly",
  isEstimate: false,
  priceChange: null,
} as const;

export const BILLS: Outputs["bills"]["get"] = {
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
  annualTotal: 660,
  plans: [
    {
      id: "bill:example gym",
      name: "Example Gym",
      amount: 40,
      cadence: "monthly",
      nextDueDate: "2030-04-25",
      active: true,
      possible: false,
      variable: false,
    },
    {
      id: "bill:example stream",
      name: "Example Stream",
      amount: 15,
      cadence: "monthly",
      nextDueDate: "2030-05-12",
      active: true,
      possible: false,
      variable: false,
    },
  ],
};

export const ACCOUNT: Outputs["accounts"]["get"] = {
  id: "card",
  name: "Example Card",
  institution: "Example Bank",
  mask: "0001",
  group: "cards",
  balance: -250,
  origin: "estimated",
  asOf: TODAY,
  isOld: false,
  status: "active",
  statusReason: null,
  mergedInto: null,
  card: {
    owed: 250,
    credit: 0,
    use: null,
    limitSource: null,
    limitAsOf: null,
    reportedAvailable: 750,
  },
  history: [
    { month: "2030-03", balance: -200 },
    { month: "2030-04", balance: -250 },
  ],
};

const SHOP_CARD: Outputs["accounts"]["overview"]["groups"][number]["accounts"][number] =
  {
    id: "shop-card",
    name: "Shop Card",
    institution: null,
    mask: null,
    group: "cards",
    balance: -100,
    origin: "synced",
    asOf: TODAY,
    isOld: false,
    card: {
      owed: 100,
      credit: 0,
      use: { limit: 400, available: 300, usedBps: 2500 },
      limitSource: "manual",
      limitAsOf: TODAY,
      reportedAvailable: null,
    },
  };

export const OVERVIEW: Outputs["accounts"]["overview"] = {
  today: TODAY,
  netWorth: 1150,
  owned: 1400,
  owed: 250,
  count: 2,
  groups: [{ id: "cards", total: -350, accounts: [ACCOUNT, SHOP_CARD] }],
  cards: {
    cards: 2,
    owed: 350,
    known: { cards: 1, owed: 100, limit: 400, available: 300, usedBps: 2500 },
  },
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

export const SOURCES: Outputs["sources"]["list"] = [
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
