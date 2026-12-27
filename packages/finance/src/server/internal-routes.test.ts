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

  test("POST /internal/connectors/sync matches ConnectorSyncResponseSchema and reports auth/drift failures", async () => {
    const baseStore = createDemoFinanceStore();
    const storeWithIssues: FinanceStore = {
      ...baseStore,
      getSyncStatus: async () => {
        const status = await baseStore.getSyncStatus();
        return {
          ...status,
          tiers: status.tiers.map((tier) => ({
            ...tier,
            rows: tier.rows.map((row) => {
              if (row.id === "c-fidnb") {
                return { ...row, status: "auth_expired" };
              }
              if (row.id === "c-costcogql") {
                return { ...row, status: "drift_detected" };
              }
              return row;
            }),
          })),
        };
      },
    };

    const { handle } = createHandler({
      store: storeWithIssues,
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
            "yahoo-eod",
          ],
          forceFullSync: true,
          runId: "sync-run-42",
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      runId: "sync-run-42",
      authFailures: ["fidelity-netbenefits"],
      driftFailures: ["costco-graphql"],
      totalBalancesUpdated: 11,
      totalTransactionsIngested: 0,
      results: [
        { connector: "simplefin", tier: 1, status: "synced" },
        { connector: "costco-graphql", tier: 2, status: "drift_error" },
        { connector: "fidelity-netbenefits", tier: 2, status: "auth_error" },
        { connector: "yahoo-eod", tier: 4, status: "skipped" },
      ],
    });
  });
});

describe("finance internal mailbox, enrichment, and health endpoints", () => {
  test("POST /internal/mailbox/ingest stores finance-relevant emails idempotently and feeds POST /internal/enrichment/daily", async () => {
    const { handle } = createHandler({ internalToken: "tok-enrich" });

    const ingestRes = await handle(
      new Request("http://localhost/internal/mailbox/ingest", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-enrich",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          previousCursor: 10,
          nextCursor: 12,
          events: [
            {
              eventSeq: 11,
              messageId: "msg-costco-1",
              subject: "Your Costco Receipt",
              sender: "receipts@costco.com",
              receivedAt: "2026-12-26T12:00:00.000Z",
              financeRelevant: true,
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
              subject: "Your Costco Receipt",
              sender: "receipts@costco.com",
              receivedAt: "2026-12-26T12:00:00.000Z",
              financeRelevant: true,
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
      transactionsProcessed: 4,
      tier1Categorized: expect.any(Number),
      tier2Categorized: expect.any(Number),
      tier3Categorized: expect.any(Number),
      uncategorizedRemaining: expect.any(Number),
    });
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
