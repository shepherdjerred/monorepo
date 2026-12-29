import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, test } from "vitest";
import { financeActivityInternals } from "./index.ts";

const {
  CONNECTOR_AUTH_ERROR_TYPE,
  CONNECTOR_DRIFT_ERROR_TYPE,
  getMailboxCursor,
  pollMailboxSinceCursor,
  runDailyEnrichment,
  triggerConnectorSync,
  verifyAdapterHealth,
} = financeActivityInternals;
type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
type TriggerConnectorSyncResult = Awaited<
  ReturnType<typeof triggerConnectorSync>
>;

function staticJsonFetch(body: unknown, status = 200): FetchLike {
  return () => Promise.resolve(Response.json(body, { status }));
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

describe("triggerConnectorSync", () => {
  test("posts connector list and returns validated summary", async () => {
    const requests: { url: string; method: string; body: unknown }[] = [];
    const expected: TriggerConnectorSyncResult = {
      runId: "sync-2026-12-26",
      syncedAt: "2026-12-26T13:30:00.000Z",
      results: [
        {
          connector: "simplefin",
          tier: 1,
          status: "synced",
          transactionsIngested: 12,
          balancesUpdated: 4,
        },
        {
          connector: "yahoo-eod",
          tier: 1,
          status: "synced",
          transactionsIngested: 0,
          balancesUpdated: 18,
        },
      ],
      totalTransactionsIngested: 12,
      totalBalancesUpdated: 22,
      authFailures: [],
      driftFailures: [],
    };

    const fetchImpl: FetchLike = (url, init) => {
      requests.push({
        url: requestUrl(url),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : undefined,
      });
      return Promise.resolve(Response.json(expected));
    };

    const heartbeats: string[] = [];
    const result = await triggerConnectorSync(
      { connectors: ["simplefin", "yahoo-eod"], forceFullSync: true },
      {
        financeBaseUrl: "http://finance.internal:7495",
        financeInternalToken: "tok-fin",
        fetchImpl,
        onHeartbeat: (stage) => {
          heartbeats.push(stage);
        },
      },
    );

    expect(result).toEqual(expected);
    expect(heartbeats).toEqual([
      "trigger-connector-sync",
      "connector-sync-complete",
    ]);
    expect(requests).toEqual([
      {
        url: "http://finance.internal:7495/internal/connectors/sync",
        method: "POST",
        body: {
          connectors: ["simplefin", "yahoo-eod"],
          forceFullSync: true,
        },
      },
    ]);
  });

  test("converts 401/AUTH_EXPIRED into non-retryable ConnectorAuthError", async () => {
    const fetchImpl = staticJsonFetch(
      { errorCode: "AUTH_EXPIRED", message: "SimpleFIN token expired" },
      401,
    );

    try {
      await triggerConnectorSync({}, { fetchImpl });
      expect.unreachable("Expected ConnectorAuthError");
    } catch (error: unknown) {
      if (!(error instanceof ApplicationFailure)) {
        expect.unreachable("Expected ApplicationFailure");
      }
      expect(error.nonRetryable).toBe(true);
      expect(error.type).toBe(CONNECTOR_AUTH_ERROR_TYPE);
      expect(error.message).toContain("SimpleFIN token expired");
    }
  });

  test("converts 422/SCHEMA_DRIFT into non-retryable ConnectorDriftError", async () => {
    const fetchImpl = staticJsonFetch(
      {
        errorCode: "SCHEMA_DRIFT",
        message: "Costco GraphQL payload changed",
      },
      422,
    );

    try {
      await triggerConnectorSync({}, { fetchImpl });
      expect.unreachable("Expected ConnectorDriftError");
    } catch (error: unknown) {
      if (!(error instanceof ApplicationFailure)) {
        expect.unreachable("Expected ApplicationFailure");
      }
      expect(error.nonRetryable).toBe(true);
      expect(error.type).toBe(CONNECTOR_DRIFT_ERROR_TYPE);
      expect(error.message).toContain("Costco GraphQL payload changed");
    }
  });

  test("leaves 503 transient errors retryable", async () => {
    const fetchImpl = staticJsonFetch({ message: "Upstream unavailable" }, 503);

    try {
      await triggerConnectorSync({}, { fetchImpl });
      expect.unreachable("Expected transient error");
    } catch (error: unknown) {
      expect(error).not.toBeInstanceOf(ApplicationFailure);
      if (!(error instanceof Error)) {
        expect.unreachable("Expected Error");
      }
      expect(error.message).toContain("HTTP 503");
    }
  });
});

describe("mailbox, enrichment, and adapter health activities", () => {
  test("getMailboxCursor fetches committed cursor from finance using internal Bearer token", async () => {
    const calls: { url: string; method: string; auth?: string | undefined }[] =
      [];
    const fetchImpl: FetchLike = (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: requestUrl(url),
        method: init?.method ?? "GET",
        auth: headers.get("authorization") ?? undefined,
      });
      return Promise.resolve(Response.json({ cursor: 77 }));
    };

    const result = await getMailboxCursor({
      financeBaseUrl: "http://finance.internal:7495",
      financeInternalToken: "fin-token",
      fetchImpl,
    });

    expect(result).toEqual({ cursor: 77 });
    expect(calls).toEqual([
      {
        url: "http://finance.internal:7495/internal/mailbox/cursor",
        method: "GET",
        auth: "Bearer fin-token",
      },
    ]);
  });

  test("pollMailboxSinceCursor resolves persisted cursor when omitted and forwards excerptText", async () => {
    const calls: {
      url: string;
      auth?: string | undefined;
      body?: unknown;
    }[] = [];
    const fetchImpl: FetchLike = (url, init) => {
      const headers = new Headers(init?.headers);
      const urlStr = requestUrl(url);
      calls.push({
        url: urlStr,
        auth: headers.get("authorization") ?? undefined,
        ...(typeof init?.body === "string"
          ? { body: JSON.parse(init.body) as unknown }
          : {}),
      });

      if (urlStr.includes("/internal/mailbox/cursor")) {
        return Promise.resolve(Response.json({ cursor: 40 }));
      }
      if (urlStr.includes("/api/v1/events")) {
        return Promise.resolve(
          Response.json({
            previousCursor: 40,
            nextCursor: 42,
            hasMore: false,
            events: [
              {
                eventSeq: 41,
                messageId: "msg-1",
                subject: "Your Costco receipt",
                sender: "receipts@costco.com",
                receivedAt: "2026-12-26T12:00:00.000Z",
                excerptText: "Order #9981 Total $124.50",
                financeRelevant: true,
              },
              {
                eventSeq: 42,
                messageId: "msg-2",
                subject: "Weekly newsletter",
                sender: "news@example.com",
                receivedAt: "2026-12-26T12:05:00.000Z",
                financeRelevant: false,
              },
            ],
          }),
        );
      }

      return Promise.resolve(Response.json({ ingestedCount: 1 }));
    };

    const result = await pollMailboxSinceCursor(
      { limit: 50 },
      {
        mailboxBaseUrl: "http://mailbox.internal:7496",
        financeBaseUrl: "http://finance.internal:7495",
        mailboxReadOnlyToken: "ro-mailbox-token",
        financeInternalToken: "fin-token",
        fetchImpl,
      },
    );

    expect(result).toEqual({
      previousCursor: 40,
      nextCursor: 42,
      messagesFetched: 2,
      financeRelevantCount: 1,
      ingestedCount: 1,
      hasMore: false,
    });
    expect(calls).toEqual([
      {
        url: "http://finance.internal:7495/internal/mailbox/cursor",
        auth: "Bearer fin-token",
      },
      {
        url: "http://mailbox.internal:7496/api/v1/events?sinceSeq=40&limit=50",
        auth: "Bearer ro-mailbox-token",
      },
      {
        url: "http://finance.internal:7495/internal/mailbox/ingest",
        auth: "Bearer fin-token",
        body: {
          previousCursor: 40,
          nextCursor: 42,
          events: [
            {
              eventSeq: 41,
              messageId: "msg-1",
              subject: "Your Costco receipt",
              sender: "receipts@costco.com",
              receivedAt: "2026-12-26T12:00:00.000Z",
              excerptText: "Order #9981 Total $124.50",
              financeRelevant: true,
            },
          ],
        },
      },
    ]);
  });

  test("runDailyEnrichment triggers enrichment and returns Tier 1-3 counts", async () => {
    const fetchImpl = staticJsonFetch({
      enrichedAt: "2026-12-26T13:35:00.000Z",
      transactionsProcessed: 25,
      tier1Categorized: 18,
      tier2Categorized: 5,
      tier3Categorized: 2,
      uncategorizedRemaining: 0,
    });

    const result = await runDailyEnrichment(
      {
        sinceIso: "2026-12-26T13:30:00.000Z",
        connectorSyncRunId: "sync-1",
        mailboxCursor: 42,
      },
      { fetchImpl },
    );

    expect(result).toEqual({
      enrichedAt: "2026-12-26T13:35:00.000Z",
      transactionsProcessed: 25,
      tier1Categorized: 18,
      tier2Categorized: 5,
      tier3Categorized: 2,
      uncategorizedRemaining: 0,
    });
  });

  test("verifyAdapterHealth merges sync auth/drift failures and builds Discord-ready markdown", async () => {
    const fetchImpl = staticJsonFetch({
      checkedAt: "2026-12-26T13:36:00.000Z",
      adapters: [
        {
          connector: "simplefin",
          tier: 1,
          healthy: true,
          status: "ok",
          lastSuccessAt: "2026-12-26T13:30:00.000Z",
        },
        {
          connector: "fidelity-netbenefits",
          tier: 3,
          healthy: true,
          status: "ok",
          lastSuccessAt: "2026-12-25T13:30:00.000Z",
          detail: "re-auth required",
        },
      ],
    });

    const result = await verifyAdapterHealth(
      {
        syncResult: {
          runId: "sync-1",
          syncedAt: "2026-12-26T13:30:00.000Z",
          results: [],
          totalTransactionsIngested: 0,
          totalBalancesUpdated: 0,
          authFailures: ["fidelity-netbenefits"],
          driftFailures: [],
        },
      },
      { fetchImpl },
    );

    expect(result.overallStatus).toBe("action_required");
    expect(result.adapters[1]).toMatchObject({
      connector: "fidelity-netbenefits",
      healthy: false,
      status: "auth_expired",
    });
    expect(result.summaryMarkdown).toContain("action_required");
    expect(result.summaryMarkdown).toContain("fidelity-netbenefits");
  });
});
