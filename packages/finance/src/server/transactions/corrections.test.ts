import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { expect, it } from "vitest";

it("separates the recent exceptions from all unfinished history and honors flags", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Card", "credit_card", 0n);
  const waiting = (date: string, merchant: string) =>
    l.tx({ accountId, date, merchant, amountCents: -500n, needsReview: true });
  const flagged = await waiting("2029-01-01", "Older");
  await l.store.edits.setFlagged({ id: flagged, flagged: true });
  await waiting("2030-03-21", "Outside");
  const fresh = await waiting("2030-03-22", "Recent");
  const pending = await waiting("2030-04-18", "Pending");
  await l.prisma.transaction.update({
    where: { id: pending },
    data: { pending: true },
  });
  const actionable = await l.store.transactions.actionable();
  expect(actionable.map((x) => x.transaction.id).toSorted()).toEqual(
    [fresh, flagged].toSorted(),
  );
  expect(await l.store.transactions.waitingCount()).toBe(4);
});

it("audits clear matches, protects newer decisions and remembers undo", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Card", "credit_card", 0n);
  const add = (merchant: string, category: string) =>
    l.tx({
      accountId,
      date: "2030-04-04",
      merchant,
      category,
      amountCents: -800n,
    });
  const ai = await add("Anthropic", "Software");
  const delivery = await add("DoorDash", "Restaurants & Bars");
  await add("DoorDash", "Groceries");
  await add("Uber", "Taxi");
  await add("Apple", "Software");
  expect(await l.store.corrections.apply()).toBe(2);
  expect(await l.store.corrections.apply()).toBe(0);
  expect(await l.store.transactions.get(delivery)).toMatchObject({
    category: "Food Delivery",
  });
  expect(await l.store.transactions.get(ai)).toMatchObject({ category: "AI" });
  const last = await l.store.corrections.latest();
  if (last === null) throw new Error("No correction");
  await l.store.edits.setCategory({ id: ai, category: "Software" });
  expect(await l.store.corrections.undo(last.id)).toBe(1);
  expect(await l.store.corrections.apply()).toBe(0);
  expect(await l.store.transactions.get(delivery)).toMatchObject({
    category: "Restaurants & Bars",
  });
});

it("learns next month's rent by recipient, keeps bank funding separate and reports by month owed", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Venmo", "cash", 0n);
  const rent = {
    accountId,
    merchant: "Example Rental",
    amountCents: -120_000n,
  };
  await l.tx({ ...rent, date: "2030-02-27", category: "Rent", reviewed: true });
  await l.tx({
    ...rent,
    date: "2030-03-30",
    category: "Transfer",
    isTransfer: true,
    needsReview: true,
  });
  await l.tx({
    ...rent,
    date: "2030-03-30",
    merchant: "Example Person",
    category: "Transfer",
    isTransfer: true,
    needsReview: true,
  });
  await l.tx({
    ...rent,
    date: "2030-03-30",
    merchant: "Venmo",
    accountId: await l.account("Bank", "checking", 0n),
    category: "Transfer",
    isTransfer: true,
  });
  expect(await l.store.corrections.apply()).toBe(1);
  const report = await l.store.trends.get(null);
  expect(
    report.categories.find((x) => x.name === "Rent")?.byMonth.slice(-2),
  ).toEqual([1200, 1200]);
  const march = await l.store.months.rows({
    month: "2030-03",
    flow: "spending",
    category: "Rent",
  });
  expect(march.rows[0]?.date).toBe("2030-03-30");
});

it("counts employee sale proceeds once and separates unrelated stock trades", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Broker", "investment", 0n);
  const sale = {
    accountId,
    date: "2030-04-03",
    category: "Sell",
    amountCents: 35_000n,
  };
  await l.tx({ ...sale, merchant: "Example RSU" });
  await l.tx({ ...sale, merchant: "Example Fund" });
  await l.tx({
    ...sale,
    accountId: await l.account("Cash", "checking", 0n),
    category: "Transfer",
    isTransfer: true,
  });
  const month = await l.store.months.get("2030-04");
  expect(month).toMatchObject({ income: 0, equitySale: 350, kept: 350 });
});

it("uses linked receipts to separate subscription and API expenses without treating generic stores as AI", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Example Card", "credit_card", 0n);
  for (const [i, subject] of [
    "OpenAI API usage",
    "ChatGPT Plus subscription",
    "Software licence",
  ].entries()) {
    const id = await l.tx({
      accountId,
      date: "2030-04-05",
      amountCents: -900n,
      merchant: "Example Store",
      category: "Software",
    });
    const messageId = String(i);
    await l.prisma.financeEmailRef.createMany({
      data: [
        {
          messageId,
          subject,
          fromAddress: "receipts@example.com",
          receivedAt: new Date(),
          kind: "receipt",
          extractedData: {},
        },
      ],
      skipDuplicates: true,
    });
    await l.prisma.financeEmailRef.updateMany({
      where: { messageId: { in: [messageId] } },
      data: { transactionId: id, processedAt: new Date() },
    });
  }
  expect(await l.store.corrections.apply()).toBe(2);
  const report = await l.store.trends.get(null);
  expect(report.categories.find((c) => c.name === "AI")?.breakdown).toEqual(
    expect.arrayContaining([
      { label: "API & usage", amount: 9 },
      { label: "Subscriptions", amount: 9 },
    ]),
  );
});
