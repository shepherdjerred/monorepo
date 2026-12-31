import { describe, expect, it } from "vitest";
import { createFakeFinancePrisma } from "./testing/fake-prisma.ts";
import { PrismaFinanceStore } from "./prisma-store.ts";
import { centsToDollars, dollarsToCents } from "./prisma-store-mappers.ts";
import type { FinancePrismaClient } from "./prisma-store-types.ts";

const SAMPLE_TX_CSV = [
  "Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Owner,Reviewed,Reviewed At,Reviewed By,Pending,Id",
  "2026-12-20,Costco Wholesale,Groceries,Citi Costco Card,COSTCO WHSE #001,Weekly run,-184.50,bulk,Jerred,false,,,false,m-1",
  "2026-12-15,Pinterest Payroll,Salary,SoFi Checking,PINTEREST PAYROLL,,6500.00,,Jerred,true,2026-12-15T12:00:00Z,Jerred,false,m-2",
].join("\n");

const SAMPLE_BAL_CSV = [
  "Date,Balance,Account",
  "2026-12-20,-184.50,Citi Costco Card",
  "2026-12-20,12400.00,SoFi Checking",
].join("\n");

describe("PrismaFinanceStore", () => {
  it("converts between signed bigint cents and dollar numbers cleanly", () => {
    expect(dollarsToCents(-184.5)).toBe(-18_450n);
    expect(centsToDollars(-18_450n)).toBe(-184.5);
    expect(dollarsToCents(6500)).toBe(650_000n);
    expect(centsToDollars(650_000n)).toBe(6500);
  });

  it("idempotently imports Monarch CSV data and computes overview, accounts, cash flow, and budgets", async () => {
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

    const accounts = await store.listAccounts();
    expect(accounts.totalAccounts).toBe(2);
    expect(accounts.totalAssets).toBe(12_400);
    expect(accounts.totalDebt).toBe(184.5);
    expect(accounts.totalNetWorth).toBe(12_215.5);

    const cashFlow = await store.getCashFlow("dec");
    expect(cashFlow.incomeTotal).toBe(6500);
    expect(cashFlow.expenseTotal).toBe(184.5);
    expect(cashFlow.netSaved).toBe(6315.5);

    const budgets = await store.getBudgets();
    const groceries = budgets.categories.find((c) => c.name === "Groceries");
    expect(groceries?.spent).toBe(184.5);
    if (groceries === undefined) throw new Error("Expected Groceries category");

    const updatedBudget = await store.updateBudgetTarget(groceries.id, 600);
    expect(updatedBudget.category.budget).toBe(600);
    expect(updatedBudget.totalBudget).toBe(600);

    const overview = await store.getOverview();
    expect(overview.netWorth).toBe(12_215.5);
    expect(overview.pendingReviewCount).toBe(1);
    expect(overview.totalBudgetTarget).toBe(600);
  });

  it("supports transaction review, undo, splits validation, and WalletFeed idempotency", async () => {
    const fake = createFakeFinancePrisma();
    const store = new PrismaFinanceStore(fake.prisma, {
      clock: () => new Date("2026-12-26T12:00:00.000Z"),
    });

    await store.importMonarchData(SAMPLE_TX_CSV, SAMPLE_BAL_CSV);
    const listed = await store.listTransactions({ status: "review" });
    expect(listed.transactions).toHaveLength(1);
    const costcoTx = listed.transactions[0];
    if (costcoTx === undefined) throw new Error("Expected pending transaction");

    const approved = await store.approveTransaction(costcoTx.id);
    expect(approved.transaction.status).toBe("approved");
    expect(approved.nextPendingId).toBeNull();

    const undone = await store.undoLastAction();
    expect(undone.revertedIds).toEqual([costcoTx.id]);

    const flagged = await store.flagTransactionForReview(costcoTx.id);
    expect(flagged.transaction.status).toBe("review");

    await expect(
      store.saveTransactionSplits(costcoTx.id, [
        {
          id: "s1",
          item: "Apples",
          sku: "101",
          category: "Groceries",
          amount: 100,
        },
      ]),
    ).rejects.toThrow("must equal transaction total");

    const splitResult = await store.saveTransactionSplits(costcoTx.id, [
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
    ]);
    expect(splitResult.transaction.kind).toBe("split");
    expect(splitResult.transaction.splits).toHaveLength(2);

    const wf1 = await store.ingestWalletFeed({
      id: "evt-99",
      merchant: "Blue Bottle Coffee",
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
    const dupList = await store.listTransactions({});
    const afterDup = dupList.transactions.find(
      (t) => t.id === wf1.transactionId,
    );
    expect(afterDup?.merchant).toBe("Blue Bottle Coffee");
    expect(afterDup?.amount).toBe(-6.75);

    const wf3 = await store.ingestWalletFeed({
      id: "evt-99",
      merchant: "Blue Bottle Coffee + Tip",
      amount: -8.25,
      category: "Restaurants",
      occurredAt: "2026-12-27T10:15:00.000Z",
      isUpdate: true,
    });
    expect(wf3.transactionId).toBe(wf1.transactionId);
    const updatedList = await store.listTransactions({});
    const afterUpdate = updatedList.transactions.find(
      (t) => t.id === wf1.transactionId,
    );
    expect(afterUpdate?.merchant).toBe("Blue Bottle Coffee + Tip");
    expect(afterUpdate?.amount).toBe(-8.25);
    expect(afterUpdate?.category).toBe("Restaurants");

    const bulk = await store.approveHighConfidence(0.95);
    expect(bulk.approvedIds).toContain(wf1.transactionId);
  });

  it("handles rules, hints, recurring series, sync connections, and disconnect", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-26T12:00:00.000Z");
    fake.seedRule({
      id: "rule-1",
      name: "Coffee rule",
      priority: 10,
      isEnabled: true,
      matchField: "merchant",
      matchOperator: "contains",
      matchPattern: "Blue Bottle",
      minAmountCents: null,
      maxAmountCents: null,
      targetCategoryId: null,
      targetMerchantName: "Blue Bottle Coffee",
      addTags: [],
      setNeedsReview: false,
      source: "user",
      createdAt: now,
      updatedAt: now,
    });
    fake.seedRecurring({
      id: "rec-1",
      accountId: null,
      categoryId: null,
      merchantId: null,
      name: "Apple One",
      cadence: "monthly",
      expectedAmountCents: -3300n,
      lastAmountCents: -3000n,
      nextDueDate: new Date("2026-12-30T00:00:00.000Z"),
      lastSeenDate: new Date("2026-11-30T00:00:00.000Z"),
      isActive: true,
      isAutoDetected: true,
      createdAt: now,
      updatedAt: now,
    });
    fake.seedConnection({
      id: "conn-1",
      provider: "simplefin",
      displayName: "SimpleFIN Bridge",
      institutionName: "SoFi",
      externalId: null,
      status: "active",
      credentialsRef: null,
      lastSyncedAt: now,
      lastError: null,
      metadata: {},
      createdAt: now,
      updatedAt: now,
    });

    const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });
    await store.saveHints("Blue Bottle => Dining & Coffee");
    const rulesBefore = await store.listRules();
    expect(rulesBefore.rules).toHaveLength(1);
    expect(rulesBefore.hintsText).toBe("Blue Bottle => Dining & Coffee");

    const toggled = await store.toggleRule("rule-1");
    expect(toggled.rule.enabled).toBe(false);

    const rec = await store.listRecurring();
    expect(rec.subscriptions).toHaveLength(1);
    expect(rec.priceHikeAlerts).toBe(1);
    expect(rec.upcomingNext14d).toBe(33);

    const syncStatus = await store.getSyncStatus();
    expect(syncStatus.tiers).toHaveLength(1);

    const verified = await store.verifyAllAdapters();
    expect(verified.verifiedAt).toBe(now.toISOString());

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
      merchant: "Apple Store",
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

    const overview = await store.getOverview();
    const dec = overview.months.find((m) => m.id === "2026-12");
    expect(dec).toBeDefined();
    // Must be $1,000 (closing snapshot), NOT $30,000 (sum of 30 daily snapshots)
    expect(dec?.nw).toBe(1000);
    expect(dec?.assets).toBe(1000);
  });

  it("persists connector sync ingestion, enrichment proposals, and mailbox cursor", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-26T12:00:00.000Z");
    const oldSync = new Date("2026-12-01T00:00:00.000Z");
    fake.seedConnection({
      id: "conn-sf",
      provider: "simplefin",
      displayName: "SimpleFIN",
      institutionName: "SoFi",
      externalId: null,
      status: "active",
      credentialsRef: null,
      lastSyncedAt: oldSync,
      lastError: null,
      metadata: {},
      createdAt: oldSync,
      updatedAt: oldSync,
    });
    fake.seedConnection({
      id: "conn-teller",
      provider: "teller",
      displayName: "Teller",
      institutionName: "Chase",
      externalId: null,
      status: "active",
      credentialsRef: null,
      lastSyncedAt: oldSync,
      lastError: null,
      metadata: {},
      createdAt: oldSync,
      updatedAt: oldSync,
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
          institutionName: "SoFi",
          name: "SoFi Checking",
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
          merchantName: "COSTCO WHSE #101",
          statementDescription: "COSTCO WHSE #101",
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
    expect(fake.state.connections.get("conn-sf")?.lastSyncedAt).toEqual(now);
    // Unsynced connection freshness must not be bumped
    expect(fake.state.connections.get("conn-teller")?.lastSyncedAt).toEqual(
      oldSync,
    );

    const listed = await store.listTransactions();
    const tx = listed.transactions[0];
    if (tx === undefined) throw new Error("Expected synced transaction");

    await store.applyEnrichmentProposals([
      {
        transactionId: tx.id,
        vendor: "costco",
        sourceTruth: true,
        confidence: 0.99,
        status: "auto_approved",
        note: "🧾 Costco warehouse #12345",
        proposedMerchant: "Costco",
        proposedCategory: "Groceries",
        splits: [
          {
            label: "Kirkland Olive Oil",
            amountCents: -6000n,
            category: "Groceries",
          },
          { label: "Paper Towels", amountCents: -4000n, category: "Household" },
        ],
        emailRefIds: ["msg-1"],
      },
    ]);

    const afterEnrich = await store.listTransactions();
    const enrichedTx = afterEnrich.transactions.find((t) => t.id === tx.id);
    expect(enrichedTx?.merchant).toBe("Costco");
    expect(enrichedTx?.status).toBe("approved");
    expect(enrichedTx?.sourceTruth).toBe(true);
    expect(enrichedTx?.note).toBe("🧾 Costco warehouse #12345");
    expect(enrichedTx?.splits).toHaveLength(2);

    expect(await store.getMailboxCursor()).toBe(0);
    expect(await store.setMailboxCursor(42)).toBe(42);
    expect(await store.getMailboxCursor()).toBe(42);
  });
});

describe("PrismaFinanceStore query bounds and raw SQL optimizations", () => {
  it("bounds transactions.list with take and pushes down filters", async () => {
    const fake = createFakeFinancePrisma();
    const now = new Date("2026-12-26T12:00:00.000Z");
    const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });

    const acct = await fake.prisma.account.create({
      data: {
        name: "Checking",
        type: "checking",
        isAsset: true,
        balanceCents: 500_000n,
      },
    });
    const group = await fake.prisma.categoryGroup.upsert({
      where: { name: "Spending" },
      update: {},
      create: { name: "Spending", type: "expense" },
    });
    const groceries = await fake.prisma.category.upsert({
      where: { name: "Groceries" },
      update: {},
      create: { name: "Groceries", groupId: group.id, type: "expense" },
    });

    for (let i = 0; i < 12; i += 1) {
      await fake.prisma.transaction.create({
        data: {
          accountId: acct.id,
          categoryId: i % 2 === 0 ? groceries.id : null,
          date: new Date(
            `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
          ),
          amountCents: -1000n,
          merchantName: i === 0 ? "Target Special" : `Store ${String(i)}`,
          needsReview: i < 5,
          dedupHash: `bound-${String(i)}`,
          externalRefs: i < 2 ? { confidence: 0.99 } : { confidence: 0.8 },
        },
      });
    }

    const bounded = await store.listTransactions({ limit: 3 });
    expect(bounded.transactions).toHaveLength(3);
    expect(bounded.pendingReviewCount).toBe(5);
    expect(bounded.highConfidencePendingCount).toBe(2);
    expect(bounded.categories).toEqual(["Groceries"]);

    const uncategorized = await store.listTransactions({
      category: "Uncategorized",
    });
    expect(uncategorized.transactions).toHaveLength(6);

    const searched = await store.listTransactions({ search: "target" });
    expect(searched.transactions).toHaveLength(1);
    expect(searched.transactions[0]?.merchant).toBe("Target Special");
  });

  it("uses transaction.count and $queryRaw DISTINCT ON path in overview when available", async () => {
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
            id: "snap-1",
            accountId: acct.id,
            asOfDate: "2026-11-30",
            balanceCents: "200000",
            availableCents: null,
            source: "monarch",
            createdAt: "2026-11-30T00:00:00.000Z",
          },
          {
            id: "snap-2",
            accountId: acct.id,
            asOfDate: new Date("2026-12-30T00:00:00.000Z"),
            balanceCents: 250_000n,
            availableCents: null,
            source: "monarch",
            createdAt: new Date("2026-12-30T00:00:00.000Z"),
          },
        ]);
      },
    };

    const store = new PrismaFinanceStore(prismaWithRaw, { clock: () => now });
    const overview = await store.getOverview();
    expect(rawSqlCalled).toBe(true);
    expect(findManySnapshotsCalled).toBe(false);
    expect(overview.pendingReviewCount).toBe(1);
    expect(overview.months.map((m) => [m.id, m.nw])).toEqual([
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
        name: "Citi Costco Card",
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
          institutionName: "Citibank",
          name: "Citi Costco Card",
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
