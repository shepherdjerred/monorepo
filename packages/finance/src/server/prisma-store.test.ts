import { describe, expect, it } from "vitest";
import { createFakeFinancePrisma } from "./testing/fake-prisma.ts";
import { PrismaFinanceStore } from "./prisma-store.ts";
import { centsToDollars, dollarsToCents } from "./prisma-store-mappers.ts";
import type { FinancePrismaClient } from "./prisma-store-types.ts";

const SAMPLE_TX_CSV = [
  "Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Owner,Reviewed,Reviewed At,Reviewed By,Pending,Id",
  "2026-12-20,Example Wholesale,Groceries,Example Card,EXAMPLE WHSE #001,Weekly run,-184.50,bulk,Owner,false,,,false,m-1",
  "2026-12-15,Example Payroll,Salary,Example Checking,EXAMPLE PAYROLL,,6500.00,,Owner,true,2026-12-15T12:00:00Z,Owner,false,m-2",
].join("\n");

const SAMPLE_BAL_CSV = [
  "Date,Balance,Account",
  "2026-12-20,-184.50,Example Card",
  "2026-12-20,12400.00,Example Checking",
].join("\n");

describe("PrismaFinanceStore", () => {
  it("converts between signed bigint cents and dollar numbers cleanly", () => {
    expect(dollarsToCents(-184.5)).toBe(-18_450n);
    expect(centsToDollars(-18_450n)).toBe(-184.5);
    expect(dollarsToCents(6500)).toBe(650_000n);
    expect(centsToDollars(650_000n)).toBe(6500);
  });

  it("idempotently imports Monarch CSV data and computes accounts and the month", async () => {
    const fake = createFakeFinancePrisma();
    const store = new PrismaFinanceStore(fake.prisma, {
      clock: () => new Date("2026-12-26T12:00:00.000Z"),
    });

    const first = await store.importMonarchData(SAMPLE_TX_CSV, SAMPLE_BAL_CSV);
    expect(first.accountsUpserted).toBe(2);
    expect(first.transactionsInserted).toBe(2);
    expect(first.transactionsSkipped).toBe(0);
    expect(first.balanceSnapshotsUpserted).toBe(2);
    expect(first.errors).toHaveLength(0);

    const second = await store.importMonarchData(SAMPLE_TX_CSV, SAMPLE_BAL_CSV);
    expect(second.transactionsInserted).toBe(0);
    expect(second.transactionsSkipped).toBe(2);

    expect(await store.accounts.overview()).toMatchObject({
      count: 2,
      owned: 12_400,
      owed: 184.5,
      netWorth: 12_215.5,
    });
    expect(await store.months.get("2026-12")).toMatchObject({
      netWorth: 12_215.5,
      income: 6500,
      spending: 184.5,
      kept: 6315.5,
    });
    expect(await store.transactions.waitingCount()).toBe(1);
  });

  it("supports transaction review, undo, splits validation, and WalletFeed idempotency", async () => {
    const fake = createFakeFinancePrisma();
    const store = new PrismaFinanceStore(fake.prisma, {
      clock: () => new Date("2026-12-26T12:00:00.000Z"),
    });

    await store.importMonarchData(SAMPLE_TX_CSV, SAMPLE_BAL_CSV);
    const [waiting] = await store.transactions.queue();
    if (waiting === undefined) throw new Error("Expected a waiting row");
    const waitingTx = waiting.transaction;

    const approved = await store.edits.approve(waitingTx.id);
    expect(await store.transactions.get(waitingTx.id)).toMatchObject({
      status: "approved",
    });
    expect(await store.transactions.waitingCount()).toBe(0);
    if (approved.undoId === null) throw new Error("Expected an undo");

    const undone = await store.edits.undo(approved.undoId);
    expect(undone.ids).toEqual([waitingTx.id]);
    expect(await store.transactions.get(waitingTx.id)).toMatchObject({
      status: "review",
    });

    await store.edits.approve(waitingTx.id);
    await store.edits.setFlagged({ id: waitingTx.id, flagged: true });
    expect(await store.transactions.get(waitingTx.id)).toMatchObject({
      status: "review",
    });

    await expect(
      store.edits.saveSplits({
        id: waitingTx.id,
        splits: [
          {
            id: "s1",
            item: "Apples",
            sku: "101",
            category: "Groceries",
            amount: 100,
          },
        ],
      }),
    ).rejects.toThrow("must equal transaction total");

    await store.edits.saveSplits({
      id: waitingTx.id,
      splits: [
        {
          id: "s1",
          item: "Organic Produce",
          sku: "101",
          category: "Groceries",
          amount: 120,
        },
        {
          id: "s2",
          item: "Paper Towels",
          sku: "202",
          category: "Household",
          amount: 64.5,
        },
      ],
    });
    const split = await store.transactions.get(waitingTx.id);
    expect(split?.splits).toHaveLength(2);

    const wf1 = await store.ingestWalletFeed({
      id: "evt-99",
      merchant: "Example Coffee",
      amount: -6.75,
      category: "Dining & Coffee",
      occurredAt: "2026-12-26T10:15:00.000Z",
    });
    const wf2 = await store.ingestWalletFeed({
      id: "evt-99",
      merchant: "Should Not Overwrite",
      amount: -99.99,
      category: "Other",
      occurredAt: "2026-12-26T10:15:00.000Z",
    });
    expect(wf1.accepted).toBe(true);
    expect(wf2.transactionId).toBe(wf1.transactionId);
    const afterDup = await store.transactions.get(wf1.transactionId);
    expect(afterDup?.merchant).toBe("Example Coffee");
    expect(afterDup?.amount).toBe(-6.75);

    const wf3 = await store.ingestWalletFeed({
      id: "evt-99",
      merchant: "Example Coffee + Tip",
      amount: -8.25,
      category: "Restaurants",
      occurredAt: "2026-12-27T10:15:00.000Z",
      isUpdate: true,
    });
    expect(wf3.transactionId).toBe(wf1.transactionId);
    const afterUpdate = await store.transactions.get(wf1.transactionId);
    expect(afterUpdate?.merchant).toBe("Example Coffee + Tip");
    expect(afterUpdate?.amount).toBe(-8.25);
    expect(afterUpdate?.category).toBe("Restaurants");
  });

  it("handles rules, hints and disconnect", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-26T12:00:00.000Z");
    fake.seedRule({
      id: "rule-1",
      name: "Coffee rule",
      priority: 10,
      isEnabled: true,
      matchField: "merchant",
      matchOperator: "contains",
      matchPattern: "Example Coffee",
      minAmountCents: null,
      maxAmountCents: null,
      targetCategoryId: null,
      targetMerchantName: "Example Coffee",
      addTags: [],
      setNeedsReview: false,
      source: "user",
      createdAt: now,
      updatedAt: now,
    });
    const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });
    await store.saveHints("Example Coffee => Dining & Coffee");
    const rulesBefore = await store.listRules();
    expect(rulesBefore.rules).toHaveLength(1);
    expect(rulesBefore.hintsText).toBe("Example Coffee => Dining & Coffee");

    const toggled = await store.toggleRule("rule-1");
    expect(toggled.rule.enabled).toBe(false);

    await store.disconnect();
    expect(fake.state.disconnected).toBe(true);
  });
});

describe("PrismaFinanceStore WalletFeed account normalization", () => {
  it("normalizes non-breaking whitespace in WalletFeed accountId to match existing Apple Card", async () => {
    const fake = createFakeFinancePrisma();
    const store = new PrismaFinanceStore(fake.prisma, {
      clock: () => new Date("2026-12-30T12:00:00.000Z"),
    });

    const appleCard = await fake.prisma.account.create({
      data: {
        name: "Apple Card",
        type: "credit_card",
        isAsset: false,
      },
    });

    const ingested = await store.ingestWalletFeed({
      id: "wf-nbsp-1",
      accountId: "Apple\u{00A0}Card",
      merchant: "Example Store",
      amount: -49.99,
      category: "Electronics",
      occurredAt: "2026-12-30T10:00:00.000Z",
    });

    expect(ingested.accepted).toBe(true);
    expect(fake.state.accounts.size).toBe(1);
    const tx = fake.state.transactions.get(ingested.transactionId);
    expect(tx?.accountId).toBe(appleCard.id);
  });
});

describe("PrismaFinanceStore snapshots, sync, and enrichment", () => {
  it("uses only the latest balance snapshot per account per month for historical net worth", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-30T12:00:00.000Z");
    const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });

    const createdAcct = await fake.prisma.account.create({
      data: {
        name: "Checking",
        type: "checking",
        isAsset: true,
        balanceCents: 100_000n,
      },
    });

    // Insert 30 daily snapshots of $1,000 for one account in December 2026
    for (let day = 1; day <= 30; day += 1) {
      const asOfDate = new Date(
        `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`,
      );
      await fake.prisma.balanceSnapshot.upsert({
        where: {
          accountId_asOfDate: { accountId: createdAcct.id, asOfDate },
        },
        update: { balanceCents: 100_000n, source: "simplefin" },
        create: {
          accountId: createdAcct.id,
          asOfDate,
          balanceCents: 100_000n,
          source: "simplefin",
        },
      });
    }

    const { months } = await store.months.list();
    const dec = months.find((m) => m.month === "2026-12");
    expect(dec).toBeDefined();
    // Must be $1,000 (closing snapshot), NOT $30,000 (sum of 30 daily snapshots)
    expect(dec?.netWorth).toBe(1000);
    expect(dec?.owned).toBe(1000);
  });

  it("persists connector sync ingestion, enrichment proposals, and mailbox cursor", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-26T12:00:00.000Z");
    await fake.prisma.account.create({
      data: {
        name: "Example Checking",
        type: "checking",
        isAsset: true,
        externalId: "sf-acct-1",
      },
    });

    const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });
    const dedupHash = "a".repeat(64);
    const synced = await store.ingestConnectorSyncResult("simplefin", {
      adapterKey: "simplefin",
      tier: 1,
      syncedAt: now.toISOString(),
      accounts: [
        {
          externalId: "sf-acct-1",
          institutionName: "Example Bank",
          name: "Example Checking",
          type: "checking",
          currency: "USD",
          balance: {
            accountExternalId: "sf-acct-1",
            currentCents: 250_000,
            currency: "USD",
            asOf: now.toISOString(),
          },
          adapterKey: "simplefin",
        },
      ],
      transactions: [
        {
          externalId: "sf-tx-1",
          accountExternalId: "sf-acct-1",
          dedupHash,
          postedDate: "2026-12-25",
          amountCents: -10_000,
          currency: "USD",
          merchantName: "EXAMPLE WHSE #101",
          statementDescription: "EXAMPLE WHSE #101",
          pending: false,
          adapterKey: "simplefin",
        },
      ],
      balances: [],
      warnings: [],
      driftSignals: [],
    });

    expect(synced.transactionsIngested).toBe(1);
    expect(synced.balancesUpdated).toBe(1);
    const listed = await store.transactions.list({});
    const tx = listed.transactions[0];
    if (tx === undefined) throw new Error("Expected synced transaction");

    const { versions } = await store.grooming.readInput();
    await store.grooming.apply(
      [
        {
          transactionId: tx.id,
          vendor: "costco",
          sourceTruth: true,
          confidence: 0.99,
          status: "auto_approved",
          note: "🧾 Example warehouse #12345",
          reason: "",
          proposedMerchant: "Example Wholesale",
          proposedCategory: "Groceries",
          splits: [
            {
              label: "Olive Oil",
              amountCents: -6000n,
              category: "Groceries",
            },
            {
              label: "Paper Towels",
              amountCents: -4000n,
              category: "Household",
            },
          ],
          emailRefIds: ["msg-1"],
        },
      ],
      versions,
    );

    const enrichedTx = await store.transactions.get(tx.id);
    expect(enrichedTx?.merchant).toBe("Example Wholesale");
    expect(enrichedTx?.status).toBe("approved");
    expect(enrichedTx?.filedBy).toBe("finance");
    expect(enrichedTx?.note).toBe("🧾 Example warehouse #12345");
    expect(enrichedTx?.splits).toHaveLength(2);

    expect(await store.getMailboxCursor()).toBe(0);
    expect(await store.setMailboxCursor(42)).toBe(42);
    expect(await store.getMailboxCursor()).toBe(42);
  });
});

describe("PrismaFinanceStore raw SQL", () => {
  it("reads one closing balance per month with $queryRaw DISTINCT ON", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-30T12:00:00.000Z");

    const acct = await fake.prisma.account.create({
      data: {
        name: "Checking",
        type: "checking",
        isAsset: true,
        balanceCents: 250_000n,
      },
    });
    await fake.prisma.transaction.create({
      data: {
        accountId: acct.id,
        date: new Date("2026-12-10T00:00:00.000Z"),
        amountCents: -2500n,
        merchantName: "Coffee Shop",
        needsReview: true,
        dedupHash: "overview-pending-1",
      },
    });

    let rawSqlCalled = false;
    let findManySnapshotsCalled = false;
    const prismaWithRaw: FinancePrismaClient = {
      ...fake.prisma,
      balanceSnapshot: {
        ...fake.prisma.balanceSnapshot,
        findMany: () => {
          findManySnapshotsCalled = true;
          return Promise.resolve([]);
        },
      },
      $queryRaw: (query: TemplateStringsArray) => {
        rawSqlCalled = true;
        const sql = query.join("");
        expect(sql).toContain('FROM "balance_snapshots"');
        expect(sql).toContain("DISTINCT ON");
        return Promise.resolve([
          {
            accountId: acct.id,
            asOfDate: "2026-11-30",
            balanceCents: "200000",
            source: "monarch",
            createdAt: "2026-11-30T00:00:00.000Z",
          },
          {
            accountId: acct.id,
            asOfDate: new Date("2026-12-30T00:00:00.000Z"),
            balanceCents: 250_000n,
            source: "monarch",
            createdAt: new Date("2026-12-30T00:00:00.000Z"),
          },
        ]);
      },
    };

    const store = new PrismaFinanceStore(prismaWithRaw, { clock: () => now });
    const { months } = await store.months.list();
    expect(rawSqlCalled).toBe(true);
    expect(findManySnapshotsCalled).toBe(false);
    expect(await store.transactions.waitingCount()).toBe(1);
    expect(months.map((m) => [m.month, m.netWorth])).toEqual([
      ["2026-11", 2000],
      ["2026-12", 2500],
    ]);
  });

  it("preserves existing non-other account type and isAsset when connector sync reports other", async () => {
    const fake = createFakeFinancePrisma();
    const store = new PrismaFinanceStore(fake.prisma, {
      clock: () => new Date("2026-12-30T12:00:00.000Z"),
    });

    const existing = await fake.prisma.account.create({
      data: {
        name: "Example Card",
        type: "credit_card",
        isAsset: false,
        balanceCents: -18_450n,
        externalId: "sf-acct-1",
      },
    });

    await store.ingestConnectorSyncResult("simplefin", {
      adapterKey: "simplefin",
      tier: 1,
      syncedAt: "2026-12-30T12:00:00.000Z",
      accounts: [
        {
          externalId: "sf-acct-1",
          adapterKey: "simplefin",
          institutionName: "Example Bank",
          name: "Example Card",
          mask: "1234",
          type: "other",
          currency: "USD",
          balance: {
            accountExternalId: "sf-acct-1",
            asOf: "2026-12-30T12:00:00.000Z",
            currentCents: -25_000,
            currency: "USD",
          },
        },
      ],
      balances: [],
      transactions: [],
      warnings: [],
      driftSignals: [],
    });

    const updated = fake.state.accounts.get(existing.id);
    expect(updated?.type).toBe("credit_card");
    expect(updated?.isAsset).toBe(false);
    expect(updated?.balanceCents).toBe(-25_000n);
  });
});
