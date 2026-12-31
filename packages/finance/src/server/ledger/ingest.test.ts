import type { AccountStatus, AccountType } from "#generated/prisma/client.ts";
import type { NormalizedTransaction } from "@shepherdjerred/finance/connectors/ports/types.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import { createFakeFinancePrisma } from "@shepherdjerred/finance/server/testing/fake-prisma.ts";
import { describe, expect, it } from "vitest";
import type { SourceId } from "./source-health.ts";
import { sourceIdsOf } from "./source-refs.ts";

const NOW = new Date("2030-04-20T20:00:00.000Z");

function setup() {
  const fake = createFakeFinancePrisma();
  const store = new PrismaFinanceStore(fake.prisma, { clock: () => NOW });
  const account = (
    name: string,
    type: AccountType,
    status: AccountStatus = "active",
  ) =>
    fake.prisma.account.create({
      data: { name, type, status, isAsset: true, externalId: `ext-${name}` },
    });
  const sync = (
    connector: SourceId,
    transactions: readonly NormalizedTransaction[],
  ) =>
    store.ingestConnectorSyncResult(connector, {
      adapterKey: connector,
      tier: 1,
      syncedAt: NOW.toISOString(),
      accounts: [
        ...new Set(transactions.map((row) => row.accountExternalId)),
      ].map((externalId) => ({
        externalId,
        institutionName: "Example Bank",
        name: externalId.replace("ext-", ""),
        type: "other",
        currency: "USD",
        adapterKey: connector,
        balance: {
          accountExternalId: externalId,
          currentCents: 0,
          currency: "USD",
          asOf: NOW.toISOString(),
        },
      })),
      balances: [],
      transactions: [...transactions],
      warnings: [],
      driftSignals: [],
    });
  return { fake, store, account, sync, rows: fake.state.transactions };
}

function item(
  over: Partial<NormalizedTransaction> & { readonly externalId: string },
): NormalizedTransaction {
  return {
    accountExternalId: "ext-Card",
    dedupHash: "a".repeat(64),
    postedDate: "2030-04-10",
    amountCents: -1234,
    currency: "USD",
    merchantName: "Example Shop",
    statementDescription: "EXAMPLE SHOP 001",
    pending: false,
    adapterKey: "simplefin",
    ...over,
  };
}

describe("ingestion", () => {
  it("adds nothing when the same sync runs twice", async () => {
    const { account, sync, rows } = setup();
    await account("Card", "credit_card");
    const first = await sync("simplefin", [item({ externalId: "s1" })]);
    const second = await sync("simplefin", [item({ externalId: "s1" })]);
    expect(first.transactionsIngested).toBe(1);
    expect(second.transactionsIngested).toBe(0);
    expect(rows.size).toBe(1);
  });

  it("joins a row another source reported a day apart, keeping its category", async () => {
    const { fake, account, sync, rows } = setup();
    const card = await account("Card", "credit_card");
    await fake.prisma.transaction.create({
      data: {
        accountId: card.id,
        date: new Date("2030-04-09T00:00:00.000Z"),
        amountCents: -1234n,
        merchantName: "Named by a person",
        dedupHash: "csv-1",
        externalRefs: { monarchId: "m1", source: "Monarch CSV" },
      },
    });
    await sync("simplefin", [item({ externalId: "s1" })]);
    expect(rows.size).toBe(1);
    const [row] = rows.values();
    expect(row?.merchantName).toBe("Named by a person");
    expect(sourceIdsOf(row?.externalRefs)).toEqual({
      monarch: "m1",
      simplefin: "s1",
    });
  });

  it("keeps two identical purchases that share a hash", async () => {
    const { account, sync, rows } = setup();
    await account("Card", "credit_card");
    const pair = [item({ externalId: "s1" }), item({ externalId: "s2" })];
    await sync("simplefin", pair);
    await sync("simplefin", pair);
    expect(rows.size).toBe(2);
  });

  it("settles a pending row, with its final amount or a new id", async () => {
    const { account, sync, rows } = setup();
    await account("Card", "credit_card");
    await sync("simplefin", [
      item({ externalId: "tip", pending: true }),
      item({ externalId: "p2", amountCents: -500, pending: true }),
    ]);
    await sync("simplefin", [
      item({ externalId: "tip", amountCents: -1500 }),
      item({ externalId: "posted2", amountCents: -500 }),
    ]);
    expect(
      [...rows.values()].map((row) => [row.amountCents, row.pending]),
    ).toEqual([
      [-1500n, false],
      [-500n, false],
    ]);
  });

  it("does not leave the items of a pending purchase behind when it posts", async () => {
    const { store, account, sync } = setup();
    await account("Card", "credit_card");
    const charge = { externalId: "p1", amountCents: -5000 };
    await sync("simplefin", [item({ ...charge, pending: true })]);
    const { transactions } = await store.transactions.list({});
    const id = transactions[0]?.id ?? "";
    await store.edits.saveSplits({
      id,
      splits: [
        {
          id: "1",
          item: "Dinner",
          sku: "",
          category: "Eating out",
          amount: 50,
        },
      ],
    });
    await sync("simplefin", [item({ ...charge, amountCents: -6000 })]);
    expect(await store.months.get("2030-04")).toMatchObject({ spending: 60 });
    expect(await store.transactions.get(id)).toMatchObject({
      status: "review",
      pending: false,
    });
  });

  it("ignores an excluded account's transactions and balance", async () => {
    const { fake, store, account, rows } = setup();
    const card = await account("Card", "credit_card", "excluded");
    await store.ingestConnectorSyncResult("simplefin", {
      adapterKey: "simplefin",
      tier: 1,
      syncedAt: NOW.toISOString(),
      accounts: [
        {
          externalId: "ext-Card",
          institutionName: "Example Bank",
          name: "Card",
          type: "credit_card",
          currency: "USD",
          adapterKey: "simplefin",
          balance: {
            accountExternalId: "ext-Card",
            currentCents: 999,
            currency: "USD",
            asOf: NOW.toISOString(),
          },
        },
      ],
      balances: [],
      transactions: [item({ externalId: "s1" })],
      warnings: [],
      driftSignals: [],
    });
    expect(rows.size).toBe(0);
    expect(fake.state.snapshots.size).toBe(0);
    expect(fake.state.accounts.get(card.id)?.balanceCents).toBe(0n);
  });

  it("marks both sides of a card payment and leaves a refund alone", async () => {
    const { store, account, sync } = setup();
    await account("Card", "credit_card");
    await account("Bank", "checking");
    await sync("simplefin", [
      item({
        externalId: "out",
        accountExternalId: "ext-Bank",
        amountCents: -50_000,
        category: "Software",
      }),
      item({
        externalId: "in",
        amountCents: 50_000,
        merchantName: "AUTOPAY PAYMENT",
      }),
      item({
        externalId: "buy",
        accountExternalId: "ext-Bank",
        amountCents: -2000,
        category: "Shopping",
      }),
      item({ externalId: "refund", amountCents: 2000 }),
    ]);
    // The refund cancels the purchase; the payment is neither.
    expect(await store.months.get("2030-04")).toMatchObject({
      spending: 0,
      income: 0,
      equitySale: 0,
    });
    const listed = await store.transactions.list({
      category: "Credit Card Payment",
    });
    expect(
      listed.transactions.map((tx) => tx.amount).toSorted((a, b) => a - b),
    ).toEqual([-500, 500]);
  });

  it("keeps source references through enrichment", async () => {
    const { store, account, sync, rows } = setup();
    await account("Card", "credit_card");
    await sync("simplefin", [item({ externalId: "s1" })]);
    const [before] = rows.values();
    if (before === undefined) throw new Error("Expected a row");
    const { versions } = await store.grooming.readInput();
    await store.grooming.apply(
      [
        {
          transactionId: before.id,
          vendor: "amazon",
          sourceTruth: true,
          confidence: 0.99,
          status: "auto_approved",
          note: "",
          reason: "",
          proposedCategory: "Shopping",
          emailRefIds: [],
        },
      ],
      versions,
    );
    expect(sourceIdsOf(rows.get(before.id)?.externalRefs)).toEqual({
      simplefin: "s1",
    });
    const again = await sync("simplefin", [item({ externalId: "s1" })]);
    expect(again.transactionsIngested).toBe(0);
  });
});

describe("account corrections", () => {
  it("excludes an account with a reason and audits it", async () => {
    const { fake, store, account } = setup();
    const row = await account("Shared", "checking");
    await store.accountAdmin.setStatus({
      id: row.id,
      status: "excluded",
      reason: "Not my money",
    });
    expect(await store.accounts.overview()).toMatchObject({ count: 0 });
    const [record] = await store.accountAdmin.list();
    expect(record).toMatchObject({
      status: "excluded",
      statusReason: "Not my money",
    });
    expect(fake.state.audits.at(-1)?.action).toBe("account.set_status");
  });

  it("fills in an older balance without changing today's", async () => {
    const { store, account } = setup();
    const row = await account("Car", "vehicle");
    const { setBalance } = store.accountAdmin;
    await setBalance({
      id: row.id,
      balanceCents: 90_000n,
      date: "2030-04-01",
    });
    const after = await setBalance({
      id: row.id,
      balanceCents: 100_000n,
      date: "2030-02-01",
    });
    expect(after.balance).toBe(900);
    const { months } = await store.months.list();
    expect(months.map((month) => month.netWorth)).toEqual([1000, 1000, 900]);
    await expect(
      setBalance({ id: row.id, balanceCents: 1n, date: "2030-05-01" }),
    ).rejects.toThrow("in the future");
  });

  it("merges a stray account's transactions into the real one", async () => {
    const { store, account, sync, rows } = setup();
    const stray = await account("Card", "credit_card");
    const real = await account("Real card", "credit_card");
    await sync("simplefin", [item({ externalId: "s1" })]);
    const merged = await store.accountAdmin.merge({
      fromId: stray.id,
      intoId: real.id,
    });
    expect(merged.movedTransactions).toBe(1);
    expect([...rows.values()][0]?.accountId).toBe(real.id);
    const { groups } = await store.accounts.overview();
    expect(groups.flatMap((g) => g.accounts).map((a) => a.name)).toEqual([
      "Real card",
    ]);
  });

  it("refuses to merge into an account that is not counted", async () => {
    const { store, account, sync, rows } = setup();
    const from = await account("Card", "credit_card");
    const into = await account("Old", "checking", "excluded");
    await sync("simplefin", [item({ externalId: "s1" })]);
    await expect(
      store.accountAdmin.merge({ fromId: from.id, intoId: into.id }),
    ).rejects.toThrow("Old is excluded");
    expect([...rows.values()].map((row) => row.accountId)).toEqual([from.id]);
  });
});
