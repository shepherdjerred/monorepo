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
          status: "synced",
          transactionsIngested: 12,
          balancesUpdated: 4,
        },
        {
          connector: "snaptrade",
          status: "synced",
          transactionsIngested: 0,
          balancesUpdated: 18,
        },
      ],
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
      { connectors: ["simplefin", "snaptrade"], forceFullSync: true },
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
          connectors: ["simplefin", "snaptrade"],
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
        message: "Source payload changed",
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
      expect(error.message).toContain("Source payload changed");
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

  test("pollMailboxSinceCursor resolves persisted cursor when omitted and forwards the message text", async () => {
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
                rawBody: "Order #9981\nExample item $124.50\nTotal $124.50",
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
              rawBody: "Order #9981\nExample item $124.50\nTotal $124.50",
              financeRelevant: true,
            },
          ],
        },
      },
    ]);
  });

  test("verifyAdapterHealth names each source that is not connected", async () => {
    const lastSuccessAt = "2026-12-26T13:30:00.000Z";
    const result = await verifyAdapterHealth({
      fetchImpl: staticJsonFetch({
        checkedAt: "2026-12-26T13:36:00.000Z",
        sources: [
          {
            provider: "simplefin",
            name: "Example Bank",
            status: "connected",
            detail: null,
            lastSuccessAt,
          },
          {
            provider: "snaptrade",
            name: "Example Brokerage",
            status: "needs_login",
            detail: "Reconnect it",
            lastSuccessAt,
          },
        ],
      }),
    });

    expect(result.overallStatus).toBe("action_required");
    expect(result.summaryMarkdown).toBe(
      [
        "**Finance sources:** `action_required` (1/2 connected)",
        "- Example Brokerage: `needs_login` — Reconnect it",
      ].join("\n"),
    );
  });
});

function enrichmentBatch(
  remaining: number,
  failures: Record<string, number> = {},
): Response {
  return Response.json({
    enrichedAt: "2026-12-26T13:35:00.000Z",
    transactionsProcessed: 25,
    tier1Categorized: 1,
    tier2Categorized: 2,
    tier3Categorized: 3,
    autoApproved: 4,
    awaitingReview: 21,
    uncategorizedRemaining: 0,
    remaining,
    model: {
      configured: true,
      calls: 5,
      costUsd: 0.25,
      stopped: failures["budget_exceeded"] !== undefined,
      failures,
    },
  });
}

describe("runDailyEnrichment", () => {
  test("runs batches until none is left and adds them up", async () => {
    const replies = [
      enrichmentBatch(10, { invalid_answer: 1 }),
      enrichmentBatch(0),
    ];
    const result = await runDailyEnrichment(
      {},
      {
        fetchImpl: () =>
          Promise.resolve(replies.shift() ?? new Response("", { status: 500 })),
      },
    );
    expect(replies).toHaveLength(0);
    expect(result).toMatchObject({
      transactionsProcessed: 25,
      tier3Categorized: 6,
      autoApproved: 8,
      remaining: 0,
      model: { calls: 10, costUsd: 0.5 },
    });
  });

  test("tells each batch what the run used, and ends a request in time", async () => {
    const replies = [
      enrichmentBatch(10),
      enrichmentBatch(5),
      enrichmentBatch(0),
    ];
    const bodies: unknown[] = [];
    const signals: unknown[] = [];
    await runDailyEnrichment(
      { mailboxCursor: 12 },
      {
        fetchImpl: (_url, init) => {
          bodies.push(
            typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
          );
          signals.push(init?.signal);
          return Promise.resolve(
            replies.shift() ?? new Response("", { status: 500 }),
          );
        },
      },
    );
    expect(bodies).toEqual(
      [
        { calls: 0, costUsd: 0 },
        { calls: 5, costUsd: 0.25 },
        { calls: 10, costUsd: 0.5 },
      ].map((spent) => ({ mailboxCursor: 12, spent })),
    );
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  test("stops when the model is unavailable", async () => {
    const replies = [
      enrichmentBatch(10, { budget_exceeded: 2 }),
      enrichmentBatch(0),
    ];
    const result = await runDailyEnrichment(
      {},
      {
        fetchImpl: () =>
          Promise.resolve(replies.shift() ?? new Response("", { status: 500 })),
      },
    );
    expect(replies).toHaveLength(1);
    expect(result.remaining).toBe(10);
    expect(result.model.failures).toEqual({ budget_exceeded: 2 });
  });
});
