import { expect, test } from "vitest";
import { summarize, type SummaryInput } from "./summary.ts";
import type { Entry, Perk } from "./types.ts";

const perk: Perk = {
  id: "books",
  name: "Books",
  terms: "Books from the shop",
  cadence: "quarter",
  cap: 5000,
  purchase: /book shop/i,
  credit: /book credit/i,
  enrollment: true,
  waitDays: 30,
};
const base: SummaryInput = {
  account: {
    id: "card",
    name: "Example",
    institution: "Bank",
    type: "credit_card",
    stale: false,
    closed: false,
  },
  product: {
    id: "example",
    name: "Example",
    checked: "2030-01-01",
    billing: "year",
    price: 8000,
    url: "",
    fee: /membership fee/i,
    perks: [perk],
  },
  settings: {},
  decisions: [],
  entries: [],
  year: 2030,
  today: "2030-04-20",
  membership: false,
};
function row(
  id: string,
  date: string,
  amount: number,
  statement: string,
): Entry {
  return {
    id,
    date,
    amount,
    statement,
    merchant: "Example",
    receipt: "",
    accountId: "card",
  };
}
const purchase = row("invoice", "2030-03-30", -8000, "Book shop");
const credit = row("issuer", "2030-04-02", 5000, "Book credit");

test("same-day purchases, credits and reversals reconcile in causal order regardless of IDs", () => {
  const entries = [
    { ...purchase, date: credit.date, id: "z" },
    { ...credit, id: "b" },
    { ...credit, id: "a", amount: -2000 },
  ];
  const result = summarize({ ...base, entries });
  expect(result.credits).toBe(3000);
  expect(result.perks[0]).toMatchObject({
    used: 3000,
    pending: 2000,
    evidence: [
      { id: "z", role: "purchase", linkedId: "b" },
      { id: "b", role: "credit", linkedId: "z" },
      { id: "a", role: "reversal", linkedId: "b" },
    ],
  });
  expect(summarize({ ...base, entries: entries.toReversed() })).toEqual(result);
});

test("equivalent purchases either side of a reset need an explicit link without losing the posted credit", () => {
  const entries = [
    purchase,
    { ...purchase, id: "later", date: "2030-04-01" },
    credit,
  ];
  const result = summarize({ ...base, entries });
  expect(result.credits).toBe(5000);
  expect(result.perks[0]?.periods).toMatchObject([
    { used: 0, status: "Needs verification" },
    { used: 0, status: "Needs verification" },
  ]);
  expect(
    result.perks[0]?.evidence.every(
      (e) => e.linkedId === undefined && e.status === "Needs verification",
    ),
  ).toBe(true);
  const resolved = summarize({
    ...base,
    entries,
    decisions: [
      {
        id: "resolve",
        action: "link",
        perkId: "books",
        transactionId: "invoice",
        creditId: "issuer",
      },
    ],
  });
  expect(resolved.perks[0]?.periods).toMatchObject([
    { used: 5000 },
    { used: 0 },
  ]);
  expect(resolved.credits).toBe(5000);
});

test("confirming a perk purchase overrides an automatic membership fee match", () => {
  const entries = [{ ...purchase, statement: "Membership fee" }];
  expect(summarize({ ...base, entries }).fees).toBe(8000);
  const result = summarize({
    ...base,
    entries,
    decisions: [
      {
        id: "correct",
        action: "confirm",
        perkId: "books",
        transactionId: "invoice",
      },
    ],
  });
  expect(result).toMatchObject({ fees: 0, charges: [], renewal: null });
  expect(result.perks[0]?.evidence).toMatchObject([
    { role: "purchase", decisionId: "correct" },
  ]);
});

test("a late credit consumes the purchase quarter only, once across duplicate rows and rules", () => {
  const product = { ...base.product, perks: [perk, { ...perk, id: "other" }] };
  const input = { ...base, product, entries: [credit, purchase, credit] };
  const result = summarize(input);
  expect(result.credits).toBe(5000);
  expect(result.perks[0]?.periods).toMatchObject([
    { used: 5000, received: 0, pending: 0, remaining: 0, status: "Reimbursed" },
    {
      used: 0,
      received: 5000,
      pending: 0,
      remaining: 5000,
      status: "Available",
    },
  ]);
  expect(result.perks[0]?.evidence[0]).toMatchObject({
    linkedId: "issuer",
    status: "Reimbursed",
  });
  expect(summarize({ ...input, entries: input.entries.toReversed() })).toEqual(
    result,
  );
});

test("eligibility, source freshness and wait window must all support escalation", () => {
  const entries = [purchase];
  const decisions: SummaryInput["decisions"] = [
    {
      id: "action",
      action: "confirm",
      perkId: "books",
      transactionId: "invoice",
    },
  ];
  const status = (overrides: Partial<SummaryInput>) =>
    summarize({ ...base, entries, ...overrides }).perks[0]?.evidence[0]?.status;
  const today = "2030-05-01";
  expect(status({ today })).toBe("Needs verification");
  expect(status({ decisions })).toBe("Awaiting credit");
  expect(status({ today, decisions })).toBe("Investigate");
  expect(
    status({ today, decisions, account: { ...base.account, stale: true } }),
  ).toBe("Needs verification");
  expect(status({ settings: { enrollments: { books: "2030-02-01" } } })).toBe(
    "Likely used",
  );
  expect(status({ settings: { enrollments: { books: "2030-04-01" } } })).toBe(
    "Needs verification",
  );
});

test("partial reimbursements, multiple purchases and reversals conserve the cap", () => {
  const entries = [
    purchase,
    { ...purchase, id: "second", amount: -3500 },
    { ...credit, amount: 4000 },
    row("reversal", "2030-04-07", -1000, "Book credit reversal"),
  ];
  const result = summarize({
    ...base,
    entries,
    settings: { enrollments: { books: "2029-10-31" } },
  });
  expect(result.credits).toBe(3000);
  expect(result.perks[0]?.periods[0]).toMatchObject({
    used: 3000,
    pending: 2000,
    remaining: 2000,
    status: "Partial",
  });
  expect(result.perks[0]?.evidence.at(-1)?.linkedId).toBe("issuer");
});

test("posting year and usage year differ, including a manual link to a generic credit", () => {
  const entries = [
    { ...purchase, date: "2029-12-21" },
    row("refund", "2030-01-05", 5000, "Refund"),
  ];
  expect(summarize({ ...base, entries }).credits).toBe(0);
  const input: SummaryInput = {
    ...base,
    entries,
    decisions: [
      {
        id: "a",
        perkId: "books",
        action: "link",
        transactionId: "invoice",
        creditId: "refund",
      },
    ],
  };
  expect(summarize(input).credits).toBe(5000);
  const prior = summarize({ ...input, year: 2029 });
  expect(prior.credits).toBe(0);
  expect(prior.perks[0]).toMatchObject({ status: "Reimbursed", used: 5000 });
  expect(summarize({ ...input, decisions: [] }).credits).toBe(0);
});

test("fee, interest, redemptions and manual usage are distinct from credits", () => {
  const entries = [
    row("fee", "2030-01-12", -8000, "Membership fee"),
    row("int", "2030-02-02", -32, "Interest charge"),
    row("reward", "2030-02-28", 400, "Cash back"),
    credit,
  ];
  const product = {
    ...base.product,
    perks: [
      perk,
      { ...perk, id: "cash", kind: "reward" as const, credit: /cash back/i },
    ],
  };
  const result = summarize({
    ...base,
    product,
    entries,
    decisions: [
      {
        id: "use",
        action: "use",
        perkId: "books",
        amount: 400,
        date: "2030-04-13",
      },
    ],
  });
  expect(result).toMatchObject({
    fees: 8000,
    interest: 32,
    rewards: 400,
    credits: 5000,
    renewal: "2031-01-12",
    incomplete: true,
  });
  expect(result.perks[0]).toMatchObject({
    used: 5000,
    received: 5000,
    remaining: 0,
  });
  expect(result.perks[0]?.evidence.at(-1)).toMatchObject({
    role: "use",
    amount: 400,
  });
});

test("several purchases share one allowance and an explicitly linked late credit clears the earlier year", () => {
  const product = {
    ...base.product,
    perks: [{ ...perk, cadence: "month" as const }],
  };
  const entries = [
    { ...purchase, date: "2029-12-05" },
    { ...purchase, id: "later", date: "2029-12-22" },
    { ...credit, date: "2030-04-01" },
  ];
  const input = { ...base, product, entries, year: 2029 };
  expect(summarize(input).perks[0]?.pending).toBe(5000);
  const decisions: SummaryInput["decisions"] = [
    {
      id: "pick",
      action: "link",
      perkId: "books",
      transactionId: "invoice",
      creditId: "issuer",
    },
  ];
  expect(summarize({ ...input, decisions }).perks[0]).toMatchObject({
    used: 5000,
    pending: 0,
    received: 0,
  });
  expect(summarize({ ...input, decisions, year: 2030 }).perks[0]).toMatchObject(
    { used: 0, pending: 0, received: 5000 },
  );
});

test("threshold spending excludes fees and transfers and subtracts returns", () => {
  const product = {
    ...base.product,
    perks: [
      {
        id: "milestone",
        name: "Spending",
        terms: "Net spend",
        cap: 5000,
        kind: "threshold" as const,
        threshold: 5000,
        cadence: "year" as const,
      },
    ],
  };
  const entries = [
    purchase,
    row("fee", "2030-03-17", -900, "Late fee"),
    row("transfer", "2030-03-19", -9900, "Transfer"),
    row("return", "2030-04-10", 4100, "Book shop refund"),
  ];
  expect(summarize({ ...base, product, entries }).perks[0]).toMatchObject({
    used: 3900,
    status: "Available",
    remaining: 1100,
    received: 0,
  });
});

test("prior membership year remains distinct before this year's renewal", () => {
  const entries = [row("annual", "2029-06-07", -9000, "Membership fee")];
  const input = { ...base, entries, membership: true };
  expect(summarize(input)).toMatchObject({
    start: "2029-06-07",
    end: "2030-06-06",
    fees: 9000,
  });
  expect(summarize({ ...input, year: 2029 })).toMatchObject({
    start: "2028-06-07",
    end: "2029-06-06",
    fees: 0,
  });
  expect(
    summarize({
      ...input,
      decisions: [
        { id: "fix", perkId: "fee", action: "reject", transactionId: "annual" },
      ],
    }).fees,
  ).toBe(0);
});

test("versions apply as of each purchase, with unverifiable historical terms left unknown", () => {
  const product = {
    ...base.product,
    perks: [
      { ...perk, from: "2030-01-01", until: "2030-03-31" },
      { ...perk, from: "2030-04-01", cap: 8000 },
    ],
  };
  const entries = [
    purchase,
    credit,
    { ...credit, id: "past", date: "2029-12-16" },
  ];
  const result = summarize({ ...base, product, entries });
  expect(result.perks[0]?.periods).toMatchObject([
    { cap: 5000, used: 5000 },
    { cap: 8000, used: 0 },
  ]);
  const prior = summarize({ ...base, product, entries, year: 2029 });
  expect(prior.perks[0]).toMatchObject({
    received: 5000,
    cap: null,
    status: "Needs verification",
  });
});

test("compare the last two annual fees across years without inflating this year's total", () => {
  const earlier = row("old", "2029-01-15", -6000, "Membership fee");
  const latest = row("new", "2030-01-15", -8000, "Membership fee");
  const entries = [
    latest,
    earlier,
    row("refund", "2030-02-01", 500, "Membership fee"),
  ];
  expect(summarize({ ...base, entries })).toMatchObject({
    fees: 7500,
    lastFee: { id: "new" },
    previousFee: 6000,
  });
  expect(summarize({ ...base, entries, year: 2029 })).toMatchObject({
    fees: 6000,
    lastFee: { id: "old" },
  });
});

test("credits and reversals after the last term settle only the original allowance", () => {
  const product = {
    ...base.product,
    perks: [{ ...perk, until: "2030-03-31" }],
  };
  const input = { ...base, product, entries: [purchase, credit] };
  const result = summarize(input);
  expect(result.credits).toBe(5000);
  expect(result.perks[0]?.periods).toMatchObject([
    {
      end: "2030-03-31",
      used: 5000,
      pending: 0,
      received: 0,
      status: "Reimbursed",
    },
  ]);
  const reversal = { ...credit, date: "2030-04-04", id: "undo", amount: -5000 };
  const reversed = summarize({
    ...input,
    entries: [...input.entries, reversal],
  });
  expect(reversed.credits).toBe(0);
  expect(reversed.perks[0]?.periods).toMatchObject([
    { used: 0, pending: 5000 },
  ]);
  expect(reversed.perks[0]?.evidence.at(-1)?.linkedId).toBe(credit.id);
  const orphan = summarize({ ...input, entries: [credit] });
  expect(orphan.perks[0]?.periods).toMatchObject([{ used: 0 }]);
  expect(orphan.perks[0]?.evidence[0]?.status).toBe("Needs verification");
});

test("an explicit credit link survives the expiry of the purchase terms", () => {
  const result = summarize({
    ...base,
    product: { ...base.product, perks: [{ ...perk, until: "2030-03-31" }] },
    entries: [purchase, row("refund", "2030-04-05", 5000, "Refund")],
    decisions: [
      {
        id: "link",
        perkId: perk.id,
        action: "link",
        transactionId: purchase.id,
        creditId: "refund",
      },
    ],
  });
  expect(result.perks[0]).toMatchObject({
    used: 5000,
    pending: 0,
    received: 5000,
    status: "Reimbursed",
  });
});
