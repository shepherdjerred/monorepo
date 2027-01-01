import { test, expect } from "vitest";
import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { appRouter } from "@shepherdjerred/finance/server/router.ts";

test("forecasts one monthly rent bill using the latest amount across price and payment changes", async () => {
  const l = createTestLedger(new Date("2030-01-01T20:00:00Z"));
  const accountId = await l.account("Example Venmo", "checking", 0n);
  for (const month of ["05", "06", "07", "08", "09", "10", "11"]) {
    await l.tx({
      accountId,
      merchant: "Example owner",
      category: "Rent",
      date: "2029-" + month + "-01",
      amountCents: month < "08" ? -100_000n : -120_000n,
    });
  }
  const bank = await l.account("Example bank", "checking", 0n);
  await l.tx({
    accountId: bank,
    merchant: "Example Zelle",
    category: "Rent",
    date: "2029-12-01",
    amountCents: -150_000n,
  });
  const result = await l.store.bills.get();
  expect(result.due).toMatchObject([
    { merchant: "Rent", amount: 1500, date: "2030-01-01" },
  ]);
  expect(result.annualTotal).toBe(18_000);
});

test("matches rent once across rails and payment parts, advances an edited bill and honors cancellation", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Example Venmo", "checking", 0n);
  const api = appRouter.createCaller({ store: l.store }).bills;
  const schedule = {
    name: "Rent",
    amount: 1400,
    cadence: "monthly",
    nextDueDate: "2030-04-01",
    active: true,
  } as const;
  await api.save(schedule);
  expect(await api.get()).toMatchObject({ dueTotal: 1400 });
  for (const amountCents of [-80_000n, -60_000n])
    await l.tx({
      accountId,
      merchant: "Example Owner",
      category: "Rent",
      date: "2030-03-29",
      amountCents,
    });
  const view = await api.get();
  expect(view).toMatchObject({
    paidTotal: 1400,
    dueTotal: 0,
    annualTotal: 16_800,
  });
  expect(view.paid).toHaveLength(1);
  expect(view.plans[0]?.nextDueDate).toBe("2030-05-01");
  await api.save({ ...schedule, active: false });
  expect(await api.get()).toMatchObject({ annualTotal: 0 });
  await api.save({ ...schedule, amount: 1600 });
  expect(await api.get()).toMatchObject({ annualTotal: 19_200 });
  expect(l.state.audits.filter((a) => a.action === "bills.save")).toHaveLength(
    3,
  );
});

test("separates plans at a merchant and excludes metered usage and pending transactions", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Example", "credit_card", 0n);
  for (const month of ["01", "02", "03"]) {
    for (const amountCents of [-1100n, -2400n, -3200n, -5900n]) {
      const id = await l.tx({
        accountId,
        merchant: "Example AI",
        category: "AI",
        date: "2030-" + month + "-22",
        amountCents,
      });
      const row = l.state.transactions.get(id);
      if (row === undefined) throw new Error("Missing row");
      l.state.transactions.set(id, {
        ...row,
        pending: amountCents === -5900n,
        originalStatement:
          amountCents === -3200n ? "EXAMPLE AI API USAGE" : "PLAN",
      });
    }
  }
  const view = await l.store.bills.get();
  expect(view.dueTotal).toBe(35);
  expect(new Set(view.due.map((b) => b.id)).size).toBe(2);
  expect(view.annualTotal).toBe(420);
});

test("consolidates posted membership fees and expected renewals even across accounts", async () => {
  const l = createTestLedger();
  const id = await l.account("Prime Visa", "credit_card", 0n);
  const payer = await l.account("Example", "credit_card", 0n);
  for (const date of ["2029-04-05", "2030-04-05"]) {
    await l.tx({
      accountId: payer,
      date,
      amountCents: -13_900n,
      merchant: "Amazon Prime Membership",
      category: "Software",
    });
  }
  const result = await l.store.bills.get();
  expect(result.paidTotal).toBe(139);
  expect(result.plans).toMatchObject([
    { id: "fee:" + id, nextDueDate: "2031-04-05" },
  ]);
  expect(result.annualTotal).toBe(139);
  await l.store.benefits.save(id, { waived: true });
  expect(await l.store.bills.get()).toMatchObject({ annualTotal: 0 });
});

test("possible expenses are outside commitments until tracked", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Example", "credit_card", 0n);
  for (const date of ["2030-02-27", "2030-03-27"])
    await l.tx({
      accountId,
      date,
      merchant: "Example Plan",
      amountCents: -2250n,
      category: "Software",
    });
  expect(await l.store.bills.get()).toMatchObject({
    due: [],
    plans: [{ possible: true }],
    annualTotal: 0,
  });
  await l.store.bills.save({
    name: "Example Plan",
    amount: 22.5,
    active: true,
    cadence: "monthly",
    nextDueDate: "2030-04-27",
  });
  expect(await l.store.bills.get()).toMatchObject({
    dueTotal: 22.5,
    annualTotal: 270,
  });
  for (const amountCents of [-2250n, -910n])
    await l.tx({
      accountId,
      date: "2030-04-20",
      merchant: "Example Plan",
      amountCents,
      category: "Software",
    });
  expect(await l.store.bills.get()).toMatchObject({
    dueTotal: 0,
    paidTotal: 22.5,
    annualTotal: 270,
  });
});

test("recovers variable monthly invoices from a vendor used for unrelated purchases", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Example Bank", "credit_card", 0n);
  const charge = (date: string, amountCents: bigint) =>
    l.tx({
      date,
      accountId,
      merchant: "Example Vendor",
      category: "Software",
      amountCents,
    });
  await charge("2029-12-25", -1200n);
  await charge("2030-01-25", -1210n);
  await charge("2030-01-12", -2200n);
  await charge("2030-02-25", -1300n);
  await charge("2030-03-05", -4100n);
  await charge("2030-03-26", -1500n);
  await charge("2030-04-02", -1800n);
  const report = await l.store.bills.get();
  expect(report.due).toMatchObject([{ amount: 15, isEstimate: true }]);
  expect(report.paid).toHaveLength(0);
  const plan = report.plans[0];
  if (plan === undefined) throw new Error("Expected monthly plan");
  await l.store.bills.save({ ...plan, active: false });
  expect(await l.store.bills.get()).toMatchObject({
    due: [],
    annualTotal: 0,
    paid: [],
  });
});
