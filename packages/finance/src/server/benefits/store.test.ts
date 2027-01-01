import { expect, test } from "vitest";
import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { appRouter } from "@shepherdjerred/finance/server/router.ts";

test("saving current enrollment and hidden perks adds no historical usage or credits", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Amex Platinum", "credit_card", 0n);
  const api = appRouter.createCaller({ store: l.store }).benefits;
  const settings = { confirmed: ["uber-cash"], dismissed: ["oura"] };
  await api.save({ accountId, settings });
  const {
    accounts: [item],
  } = await api.overview({});
  expect(item?.settings).toEqual(settings);
  expect(item?.perks.find((p) => p.id === "uber-cash")).toMatchObject({
    received: 0,
    used: 0,
  });
  expect(item?.credits).toBe(0);
});

test("posted credits use the issuer description even when filed as payments", async () => {
  const l = createTestLedger();
  const id = await l.account("Amex Platinum", "credit_card", 0n);
  const row = await l.tx({
    accountId: id,
    date: "2030-03-06",
    amountCents: 1800n,
    merchant: "Issuer",
    category: "Credit Card Payment",
    isTransfer: true,
  });
  const original = l.state.transactions.get(row);
  if (original === undefined) throw new Error("Missing test transaction");
  l.state.transactions.set(row, {
    ...original,
    originalStatement: "AMEX CLEAR PLUS CREDIT",
  });
  for (const [key, patch] of [
    ["hidden", { isHidden: true }],
    ["pending", { pending: true }],
    ["child", { parentTransactionId: row }],
  ] as const) {
    l.state.transactions.set(key, {
      ...original,
      id: key,
      originalStatement: "AMEX CLEAR PLUS CREDIT",
      ...patch,
    });
  }
  const api = appRouter.createCaller({ store: l.store }).benefits;
  const initial = await api.overview({});
  expect(initial.accounts[0]).toMatchObject({
    credits: 1800,
    fees: 0,
  });
  await api.decide({
    accountId: id,
    decision: { action: "reject", transactionId: row, perkId: "clear" },
  });
  const rejected = await api.overview({});
  const [result] = rejected.accounts;
  expect(result?.credits).toBe(0);
  const decision = result?.decisions[0];
  if (decision === undefined) throw new Error("Missing decision");
  await api.undo({ accountId: id, id: decision.id });
  const restored = await api.overview({});
  expect(restored.accounts[0]?.credits).toBe(1800);
  expect(l.state.transactions.get(row)?.isTransfer).toBe(true);
  expect(l.state.audits.map((a) => a.action)).toEqual([
    "benefits.decide",
    "benefits.undo",
  ]);
});

test("a fee paid on a different account belongs to the shared membership only once", async () => {
  const l = createTestLedger();
  const owner = await l.account("Prime Visa", "credit_card", 0n);
  const payer = await l.account("Example", "credit_card", 0n);
  const transactionId = await l.tx({
    accountId: payer,
    date: "2030-01-03",
    amountCents: -13_900n,
    merchant: "Amazon Prime Membership",
  });
  const { benefits } = l.store;
  const view = await benefits.overview();
  expect(view.accounts.reduce((sum, a) => sum + a.fees, 0)).toBe(13_900);
  expect(
    view.accounts.find((a) => a.account.id === owner)?.charges[0]?.id,
  ).toBe(transactionId);
  await benefits.decide(payer, {
    perkId: "fee",
    action: "confirm",
    transactionId,
  });
  const reassigned = await benefits.overview();
  expect(reassigned.accounts.reduce((sum, a) => sum + a.fees, 0)).toBe(13_900);
  const decision = reassigned.accounts.find((a) => a.account.id === payer)
    ?.decisions[0];
  if (decision === undefined) throw new Error("Missing confirmation");
  await benefits.undo(payer, decision.id);
  await benefits.decide(owner, {
    perkId: "fee",
    action: "reject",
    transactionId,
  });
  const rejected = await benefits.overview();
  expect(rejected.accounts.every((a) => a.fees === 0)).toBe(true);
  expect(rejected.accounts.find((a) => a.account.id === owner)?.price).toBe(0);
});

test("settings, manual usage and purchase links survive a merge without recategorizing", async () => {
  const l = createTestLedger();
  const fromId = await l.account("Initial", "credit_card", 0n);
  const intoId = await l.account("Replacement", "credit_card", 0n);
  const transactionId = await l.tx({
    accountId: fromId,
    date: "2030-02-01",
    amountCents: -4300n,
  });
  const creditId = await l.tx({
    accountId: fromId,
    date: "2030-02-03",
    amountCents: 4300n,
  });
  const api = appRouter.createCaller({ store: l.store }).benefits;
  await api.save({
    accountId: fromId,
    settings: {
      productId: "amex-platinum",
      custom: [
        {
          id: "custom-visits",
          name: "Visits",
          cap: null,
          terms: "Record a visit",
          cadence: "year",
        },
      ],
    },
  });
  await api.decide({
    accountId: fromId,
    decision: { perkId: "custom-visits", date: "2030-01-10", action: "use" },
  });
  await api.decide({
    accountId: fromId,
    decision: { perkId: "resy", action: "link", transactionId, creditId },
  });
  await l.store.accountAdmin.merge({ fromId, intoId });
  const view = await api.overview({});
  expect(view.accounts).toHaveLength(1);
  const [item] = view.accounts;
  expect(item).toMatchObject({
    account: { id: intoId },
    credits: 4300,
    productId: "amex-platinum",
  });
  expect(item?.perks.find((p) => p.id === "custom-visits")?.status).toBe(
    "Used",
  );
  expect(item?.decisions).toHaveLength(2);
  expect(l.state.transactions.get(creditId)?.categoryId).toBeNull();
});

test("reject cross-account links, invalid dates and conflicting decisions", async () => {
  const l = createTestLedger();
  const accountId = await l.account("Amex Platinum", "credit_card", 0n);
  const other = await l.account("Other", "credit_card", 0n);
  const transactionId = await l.tx({
    accountId,
    date: "2030-04-14",
    amountCents: -900n,
  });
  const creditId = await l.tx({
    accountId: other,
    date: "2030-04-16",
    amountCents: 900n,
  });
  const api = appRouter.createCaller({ store: l.store }).benefits;
  await expect(
    api.save({ accountId, settings: { since: "2030-02-30" } }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    api.decide({
      accountId,
      decision: { perkId: "resy", transactionId, creditId, action: "link" },
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const decision = {
    perkId: "resy",
    transactionId,
    action: "confirm",
  } as const;
  await api.decide({ accountId, decision });
  await expect(api.decide({ accountId, decision })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(l.state.audits).toHaveLength(1);
});
