import { ConnectorRegistry } from "@shepherdjerred/finance/connectors/ports/registry.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { createHandler } from "@shepherdjerred/finance/server.ts";
import { describe, expect, test } from "vitest";
import { FINANCE_CONNECTOR_IDS } from "./internal-routes-helpers.ts";
import type { MonarchImportSummary } from "./prisma-store-types.ts";
import { createDemoFinanceStore, type FinanceStore } from "./store.ts";

const SAMPLE_TRANSACTIONS_CSV = [
  "Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Owner,Reviewed,Reviewed At,Reviewed By,Pending,Id",
  "2026-12-20,Trader Joes,Groceries,Chase Sapphire,TRADER JOES #123,🧾 Weekly groceries,-84.50,food,Jerred,true,2026-12-21T00:00:00Z,Jerred,false,mon-1",
  "2026-12-21,Blue Bottle Coffee,Dining & Coffee,Apple Card,BLUE BOTTLE SEATTLE,,-7.25,,Jerred,false,,,false,mon-2",
].join("\n");

const SAMPLE_BALANCES_CSV = [
  "Date,Balance,Account",
  "2026-12-20,-1420.50,Chase Sapphire",
  "2026-12-21,-312.75,Apple Card",
].join("\n");

describe("finance internal Temporal endpoints", () => {
  test("enforces 401 bearer auth on all /internal/* endpoints when internalToken is configured", async () => {
    const { handle } = createHandler({ internalToken: "secret-internal-tok" });

    const endpoints: { method: string; path: string; body?: string }[] = [
      { method: "POST", path: "/internal/connectors/sync", body: "{}" },
      {
        method: "POST",
        path: "/internal/mailbox/ingest",
        body: JSON.stringify({ events: [] }),
      },
      { method: "GET", path: "/internal/mailbox/cursor" },
      { method: "POST", path: "/internal/enrichment/daily", body: "{}" },
      { method: "GET", path: "/internal/connectors/health" },
    ];

    for (const ep of endpoints) {
      const missingRes = await handle(
        new Request(`http://localhost${ep.path}`, {
          method: ep.method,
          ...(ep.body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: ep.body,
              }),
        }),
      );
      expect(missingRes.status).toBe(401);

      const wrongRes = await handle(
        new Request(`http://localhost${ep.path}`, {
          method: ep.method,
          headers: {
            authorization: "Bearer wrong-token",
            ...(ep.body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(ep.body === undefined ? {} : { body: ep.body }),
        }),
      );
      expect(wrongRes.status).toBe(401);

      const okRes = await handle(
        new Request(`http://localhost${ep.path}`, {
          method: ep.method,
          headers: {
            authorization: "Bearer secret-internal-tok",
            ...(ep.body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(ep.body === undefined ? {} : { body: ep.body }),
        }),
      );
      expect(okRes.status).toBe(200);
    }
  });
});

describe("finance internal connector sync endpoint", () => {
  test("POST /internal/connectors/sync executes registered adapters, ingests transactions/balances, maps auth/drift errors, and skips unconfigured adapters without mutating freshness", async () => {
    const store = createDemoFinanceStore();
    const registry = new ConnectorRegistry();
    const dedupHash = "b".repeat(64);
    let simplefinCalls = 0;

    registry.registerSyncProvider({
      adapterKey: "simplefin",
      tier: 1,
      credentialClass: "setup_token",
      syncAccountsAndTransactions: () => {
        simplefinCalls += 1;
        return Promise.resolve({
          adapterKey: "simplefin",
          tier: 1,
          syncedAt: "2026-12-26T15:00:00.000Z",
          accounts: [
            {
              externalId: "sf-checking",
              institutionName: "SoFi",
              name: "SoFi Checking",
              type: "checking",
              currency: "USD",
              balance: {
                accountExternalId: "sf-checking",
                currentCents: 1_500_000,
                currency: "USD",
                asOf: "2026-12-26T15:00:00.000Z",
              },
              adapterKey: "simplefin",
            },
          ],
          transactions: [
            {
              externalId: "sf-tx-99",
              accountExternalId: "sf-checking",
              dedupHash,
              postedDate: "2026-12-26",
              amountCents: -4250,
              currency: "USD",
              merchantName: "Trader Joes",
              statementDescription: "TRADER JOES #44",
              pending: false,
              category: "Groceries",
              adapterKey: "simplefin",
            },
          ],
          balances: [],
          warnings: [],
          driftSignals: [],
        });
      },
    });

    registry.registerSyncProvider({
      adapterKey: "fidelity-netbenefits",
      tier: 2,
      credentialClass: "session_cookie",
      syncAccountsAndTransactions: () =>
        Promise.reject(
          new ConnectorAuthError("needs_auth", {
            adapterKey: "fidelity-netbenefits",
            message: "Session cookie expired",
            httpStatus: 401,
          }),
        ),
    });

    registry.registerSyncProvider({
      adapterKey: "costco-graphql",
      tier: 2,
      credentialClass: "session_cookie",
      syncAccountsAndTransactions: () =>
        Promise.reject(
          new ConnectorDriftError("schema_drift", {
            adapterKey: "costco-graphql",
            message: "GraphQL response schema changed",
          }),
        ),
    });

    const syncBefore = await store.getSyncStatus();
    const tellerRowBefore = syncBefore.tiers
      .flatMap((t) => t.rows)
      .find((r) => r.name.toLowerCase().includes("teller"));

    const { handle } = createHandler({
      store,
      connectorRegistry: registry,
      internalToken: "tok-sync",
    });

    const response = await handle(
      new Request("http://localhost/internal/connectors/sync", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-sync",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          connectors: [
            "simplefin",
            "costco-graphql",
            "fidelity-netbenefits",
            "teller",
            "yahoo-eod",
          ],
          forceFullSync: true,
          runId: "sync-run-42",
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(simplefinCalls).toBe(1);
    expect(await response.json()).toMatchObject({
      runId: "sync-run-42",
      syncedAt: "2026-12-26T15:00:00.000Z",
      authFailures: ["fidelity-netbenefits"],
      driftFailures: ["costco-graphql"],
      totalBalancesUpdated: 1,
      totalTransactionsIngested: 1,
      results: [
        {
          connector: "simplefin",
          tier: 1,
          status: "synced",
          transactionsIngested: 1,
          balancesUpdated: 1,
        },
        { connector: "costco-graphql", tier: 2, status: "drift_error" },
        { connector: "fidelity-netbenefits", tier: 2, status: "auth_error" },
        {
          connector: "teller",
          tier: 1,
          status: "skipped",
          detail: "Connector adapter not configured",
        },
        {
          connector: "yahoo-eod",
          tier: 4,
          status: "skipped",
          detail: "Connector adapter not configured",
        },
      ],
    });

    // Synced transaction is persisted in the store
    const txs = await store.listTransactions();
    expect(txs.transactions.some((t) => t.id === "sf-tx-99")).toBe(true);

    // Unconfigured adapter's freshness must NOT have been mutated
    const syncAfter = await store.getSyncStatus();
    const simplefinRowAfter = syncAfter.tiers
      .flatMap((t) => t.rows)
      .find((r) => r.name.toLowerCase().includes("simplefin"));
    const tellerRowAfter = syncAfter.tiers
      .flatMap((t) => t.rows)
      .find((r) => r.name.toLowerCase().includes("teller"));
    expect(simplefinRowAfter?.lastSync).toBe("just now");
    expect(tellerRowAfter?.lastSync).toBe(tellerRowBefore?.lastSync);

    // Re-running sync deduplicates the transaction by dedupHash
    const secondRes = await handle(
      new Request("http://localhost/internal/connectors/sync", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-sync",
          "content-type": "application/json",
        },
        body: JSON.stringify({ connectors: ["simplefin"] }),
      }),
    );
    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toMatchObject({
      totalTransactionsIngested: 0,
      totalBalancesUpdated: 1,
    });
  });
});

describe("finance internal mailbox, enrichment, and health endpoints", () => {
  test("POST /internal/mailbox/ingest advances GET /internal/mailbox/cursor, preserves excerptText, and POST /internal/enrichment/daily durably mutates the store", async () => {
    const store = createDemoFinanceStore();
    // Seed a Costco review transaction via WalletFeed that matches the receipt excerpt
    const seeded = await store.ingestWalletFeed({
      id: "costco-enrich-1",
      merchant: "COSTCO WHSE #001",
      amount: -85,
      category: "Uncategorized",
      occurredAt: "2026-12-26T10:00:00.000Z",
    });

    const { handle } = createHandler({ store, internalToken: "tok-enrich" });

    // Initial cursor is 0
    const cursorBeforeRes = await handle(
      new Request("http://localhost/internal/mailbox/cursor", {
        method: "GET",
        headers: { authorization: "Bearer tok-enrich" },
      }),
    );
    expect(cursorBeforeRes.status).toBe(200);
    expect(await cursorBeforeRes.json()).toEqual({ cursor: 0 });

    const receiptExcerpt = [
      "Costco Warehouse Receipt",
      "Order Number: W-998877",
      "12/26/2026",
      "123456 ORGANIC BANANAS $50.00",
      "654321 PAPER TOWELS $35.00",
      "Total: $85.00",
    ].join("\n");

    const ingestRes = await handle(
      new Request("http://localhost/internal/mailbox/ingest", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-enrich",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          previousCursor: 0,
          nextCursor: 12,
          events: [
            {
              eventSeq: 11,
              messageId: "msg-costco-1",
              subject: "Receipt Notification",
              sender: "receipts@costco.com",
              receivedAt: "2026-12-26T12:00:00.000Z",
              financeRelevant: true,
              excerptText: receiptExcerpt,
            },
            {
              eventSeq: 12,
              messageId: "msg-newsletter-2",
              subject: "Weekly Tech Digest",
              sender: "news@example.com",
              receivedAt: "2026-12-26T12:05:00.000Z",
              financeRelevant: false,
            },
          ],
        }),
      }),
    );

    expect(ingestRes.status).toBe(200);
    expect(await ingestRes.json()).toEqual({ ingestedCount: 1 });

    // Committed cursor advanced to 12
    const cursorAfterRes = await handle(
      new Request("http://localhost/internal/mailbox/cursor", {
        method: "GET",
        headers: { authorization: "Bearer tok-enrich" },
      }),
    );
    expect(cursorAfterRes.status).toBe(200);
    expect(await cursorAfterRes.json()).toEqual({ cursor: 12 });

    // Re-ingesting the same messageId is deduplicated
    const dupRes = await handle(
      new Request("http://localhost/internal/mailbox/ingest", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-enrich",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          events: [
            {
              eventSeq: 11,
              messageId: "msg-costco-1",
              subject: "Receipt Notification",
              sender: "receipts@costco.com",
              receivedAt: "2026-12-26T12:00:00.000Z",
              financeRelevant: true,
              excerptText: receiptExcerpt,
            },
          ],
        }),
      }),
    );
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toEqual({ ingestedCount: 0 });

    const enrichRes = await handle(
      new Request("http://localhost/internal/enrichment/daily", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-enrich",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sinceIso: "2026-12-26T00:00:00.000Z",
          connectorSyncRunId: "sync-run-42",
          mailboxCursor: 12,
        }),
      }),
    );

    expect(enrichRes.status).toBe(200);
    expect(await enrichRes.json()).toMatchObject({
      transactionsProcessed: 5,
      tier1Categorized: expect.any(Number),
      tier2Categorized: expect.any(Number),
      tier3Categorized: expect.any(Number),
      uncategorizedRemaining: expect.any(Number),
    });

    // Verify durable mutation in the store from excerptText parsing
    const afterEnrich = await store.listTransactions();
    const enriched = afterEnrich.transactions.find(
      (t) => t.id === seeded.transactionId,
    );
    expect(enriched?.merchant).toBe("Costco");
    expect(enriched?.status).toBe("approved");
    expect(enriched?.sourceTruth).toBe(true);
    expect(enriched?.note).toContain("Costco");
    expect(enriched?.splits).toHaveLength(2);
    expect(enriched?.splits?.map((s) => s.item)).toEqual([
      "ORGANIC BANANAS",
      "PAPER TOWELS",
    ]);
  });

  test("GET /internal/connectors/health returns exact AdapterHealthResponseSchema shape", async () => {
    const { handle } = createHandler({ internalToken: "tok-health" });

    const response = await handle(
      new Request("http://localhost/internal/connectors/health", {
        method: "GET",
        headers: { authorization: "Bearer tok-health" },
      }),
    );

    expect(response.status).toBe(200);
    const healthJson = await response.json();
    expect(healthJson).toMatchObject({
      checkedAt: expect.any(String),
      adapters: expect.arrayContaining([
        expect.objectContaining({
          connector: "simplefin",
          tier: 1,
          healthy: true,
          status: "ok",
          lastSuccessAt: expect.any(String),
        }),
      ]),
    });
    if (
      typeof healthJson === "object" &&
      healthJson !== null &&
      "adapters" in healthJson &&
      Array.isArray(healthJson.adapters)
    ) {
      expect(healthJson.adapters).toHaveLength(FINANCE_CONNECTOR_IDS.length);
    } else {
      throw new Error("Expected adapters array in health response");
    }
  });
});

describe("Monarch CSV import endpoint", () => {
  test("POST /api/import/monarch parses CSVs on demo store idempotently and rejects invalid headers", async () => {
    const { handle } = createHandler();

    const firstRes = await handle(
      new Request("http://localhost/api/import/monarch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          transactionsCsv: SAMPLE_TRANSACTIONS_CSV,
          balancesCsv: SAMPLE_BALANCES_CSV,
        }),
      }),
    );

    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toMatchObject({
      importedTransactions: 2,
      importedBalances: 2,
      skippedDuplicates: 0,
      status: "ok",
    });

    const secondRes = await handle(
      new Request("http://localhost/api/import/monarch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          transactionsCsv: SAMPLE_TRANSACTIONS_CSV,
          balancesCsv: SAMPLE_BALANCES_CSV,
        }),
      }),
    );
    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toMatchObject({
      importedTransactions: 0,
      skippedDuplicates: 2,
    });

    const badRes = await handle(
      new Request("http://localhost/api/import/monarch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          transactionsCsv: "Wrong,Header\n1,2\n",
        }),
      }),
    );
    expect(badRes.status).toBe(400);
  });

  test("POST /api/import/monarch delegates to store.importMonarchData when available", async () => {
    const baseStore = createDemoFinanceStore();
    let capturedTxCsv = "";
    let capturedBalCsv: string | undefined;

    const prismaLikeStore: FinanceStore & {
      readonly importMonarchData: (
        transactionsCsv: string,
        balancesCsv?: string,
      ) => Promise<MonarchImportSummary>;
    } = {
      ...baseStore,
      importMonarchData: (txCsv, balCsv) => {
        capturedTxCsv = txCsv;
        capturedBalCsv = balCsv;
        return Promise.resolve({
          accountsUpserted: 2,
          categoriesUpserted: 2,
          transactionsInserted: 2,
          transactionsSkipped: 1,
          balanceSnapshotsUpserted: 2,
          errors: [],
        });
      },
    };

    const { handle } = createHandler({ store: prismaLikeStore });
    const res = await handle(
      new Request("http://localhost/api/import/monarch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          transactionsCsv: SAMPLE_TRANSACTIONS_CSV,
          balancesCsv: SAMPLE_BALANCES_CSV,
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(capturedTxCsv).toBe(SAMPLE_TRANSACTIONS_CSV);
    expect(capturedBalCsv).toBe(SAMPLE_BALANCES_CSV);
    expect(await res.json()).toMatchObject({
      importedTransactions: 2,
      importedBalances: 2,
      skippedDuplicates: 1,
      status: "ok",
    });
  });
});
