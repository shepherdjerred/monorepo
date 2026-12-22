import { describe, expect, test } from "vitest";
import { z } from "zod/v4";
import { fetchMonarchExport, type FetchLike } from "./client.ts";
import {
  MonarchAuthExpiredError,
  validateSessionFreshness,
  type MonarchSession,
} from "./session.ts";

const NOW_MS = Date.parse("2026-12-22T22:00:00.000Z");
const FUTURE_EXPIRES_S = Math.floor(
  Date.parse("2027-02-20T22:00:00.000Z") / 1000,
);

const VALID_SESSION: MonarchSession = {
  createdAt: "2026-12-22T21:00:00.000Z",
  cookies: [
    {
      name: "session_id",
      value: "test-session",
      domain: ".api.monarch.com",
      path: "/",
      expires: FUTURE_EXPIRES_S,
      httpOnly: true,
      secure: true,
    },
    {
      name: "csrftoken",
      value: "test-csrf",
      domain: ".monarch.com",
      path: "/",
      expires: FUTURE_EXPIRES_S,
      httpOnly: false,
      secure: true,
    },
  ],
  headers: {
    "x-csrftoken": "test-csrf",
    "monarch-client": "web",
    "monarch-client-version": "2025.05",
  },
};

const SAMPLE_BALANCES_CSV = [
  "Date,Balance,Account",
  "2026-12-21,1234.56,Checking",
  "2026-12-22,1200.00,Checking",
].join("\n");

const SAMPLE_TRANSACTIONS_CSV = [
  "Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Owner,Reviewed,Reviewed At,Reviewed By,Pending,Id",
  '2026-12-22,Coffee Shop,Coffee Shops,Checking,COFFEE SHOP,"Line 1\nLine 2",-5.50,,Jerred,true,2026-12-22T12:00:00Z,Jerred,false,tx-1',
  "2026-12-21,Payroll,Paychecks,Checking,PAYROLL,,2500.00,,Jerred,true,2026-12-21T12:00:00Z,Jerred,false,tx-2",
].join("\n");

const GqlBodySchema = z.object({ operationName: z.string().optional() });
const BalancesBodySchema = z.object({
  account_ids: z.array(z.string()).optional(),
});

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.toString() : input.url;
}

function parseRequestJson(init?: RequestInit): unknown {
  return typeof init?.body === "string" ? JSON.parse(init.body) : {};
}

const noopSleep = () => Promise.resolve();

const unauthorizedFetch: FetchLike = async () =>
  new Response("Unauthorized", { status: 401, statusText: "Unauthorized" });

const htmlRedirectFetch: FetchLike = async (input) => {
  const url = requestUrl(input);
  if (url === "https://api.monarch.com/graphql") {
    return Response.json({
      data: {
        accounts: [
          {
            id: "acc-1",
            displayName: "Checking",
            currentBalance: 100,
            displayBalance: 100,
            isHidden: false,
            isAsset: true,
            includeInNetWorth: true,
          },
        ],
      },
    });
  }
  return new Response("<!doctype html><html><body>Login</body></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });
};

describe("Monarch export client", () => {
  test("fails fast with MonarchAuthExpiredError when session_id cookie is expired", () => {
    const expiredSession: MonarchSession = {
      ...VALID_SESSION,
      cookies: [
        {
          ...VALID_SESSION.cookies[0]!,
          expires: Math.floor(Date.parse("2026-12-01T00:00:00.000Z") / 1000),
        },
        VALID_SESSION.cookies[1]!,
      ],
    };

    expect(() => validateSessionFreshness(expiredSession, NOW_MS)).toThrow(
      MonarchAuthExpiredError,
    );
  });

  test("fetches accounts, downloads balances CSV, polls transactions CSV session, and parses multiline notes", async () => {
    let pollCount = 0;
    const heartbeats: string[] = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = requestUrl(input);
      if (url === "https://api.monarch.com/graphql") {
        const body = GqlBodySchema.parse(parseRequestJson(init));
        if (body.operationName === "GetAccounts") {
          return Response.json({
            data: {
              accounts: [
                {
                  id: "acc-1",
                  displayName: "Checking",
                  currentBalance: 1200,
                  displayBalance: 1200,
                  isHidden: false,
                  isAsset: true,
                  includeInNetWorth: true,
                  updatedAt: "2026-12-22T20:00:00Z",
                  type: { name: "depository", display: "Cash" },
                  subtype: { name: "checking", display: "Checking" },
                  institution: { id: "inst-1", name: "Test Bank" },
                },
              ],
            },
          });
        }
        if (body.operationName === "Web_DownloadTransactions") {
          return Response.json({
            data: {
              startDownloadTransactionsSession: {
                sessionKey: "sess-key-1",
                status: "created",
              },
            },
          });
        }
        if (body.operationName === "Web_GetDownloadTransactionsSession") {
          pollCount += 1;
          return Response.json({
            data: {
              downloadTransactionsSession:
                pollCount === 1
                  ? {
                      sessionKey: "sess-key-1",
                      status: "started",
                      errorMessage: null,
                      url: null,
                    }
                  : {
                      sessionKey: "sess-key-1",
                      status: "completed",
                      errorMessage: null,
                      url: "https://s3.us-east-2.amazonaws.com/monarch-prod-transactions-download/transactions.csv?sig=ok",
                    },
            },
          });
        }
      }
      if (url === "https://api.monarch.com/download-balances/") {
        const body = BalancesBodySchema.parse(parseRequestJson(init));
        expect(body.account_ids).toEqual(["acc-1"]);
        return new Response(SAMPLE_BALANCES_CSV, {
          status: 200,
          headers: { "content-type": "text/csv" },
        });
      }
      if (url.startsWith("https://s3.us-east-2.amazonaws.com/")) {
        return new Response(SAMPLE_TRANSACTIONS_CSV, {
          status: 200,
          headers: { "content-type": "binary/octet-stream" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const payload = await fetchMonarchExport({
      session: VALID_SESSION,
      nowMs: NOW_MS,
      fetchImpl,
      sleepImpl: noopSleep,
      onHeartbeat: (stage) => {
        heartbeats.push(stage);
      },
    });

    expect(pollCount).toBe(2);
    expect(payload.accounts).toHaveLength(1);
    expect(payload.accountBalancesRows).toHaveLength(2);
    expect(payload.transactionsRows).toHaveLength(2);
    expect(payload.transactionsRows[0]?.["Notes"]).toBe("Line 1\nLine 2");
    expect(payload.sessionExpiresAt).toBe(FUTURE_EXPIRES_S);
    expect(heartbeats).toContain("fetch-accounts");
    expect(heartbeats).toContain("download-balances");
    expect(heartbeats).toContain("poll-transactions-download:2");
    expect(heartbeats).toContain("fetch-transactions-csv");
  });

  test("classifies HTTP 401/403 as MonarchAuthExpiredError", async () => {
    await expect(
      fetchMonarchExport({
        session: VALID_SESSION,
        nowMs: NOW_MS,
        fetchImpl: unauthorizedFetch,
        sleepImpl: noopSleep,
      }),
    ).rejects.toThrow(MonarchAuthExpiredError);
  });

  test("classifies HTML login redirects on CSV endpoints as MonarchAuthExpiredError", async () => {
    await expect(
      fetchMonarchExport({
        session: VALID_SESSION,
        nowMs: NOW_MS,
        fetchImpl: htmlRedirectFetch,
        sleepImpl: noopSleep,
      }),
    ).rejects.toThrow(MonarchAuthExpiredError);
  });
});
