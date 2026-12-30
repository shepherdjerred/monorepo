import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import type { AppRouter } from "@shepherdjerred/feeds/trpc-contract";
import {
  RetentionRunInputSchema,
  RetentionRunResultSchema,
  type RetentionRunResult,
} from "@shepherdjerred/feeds/shared/contract.ts";
import { startServer, type FeedsServer } from "@shepherdjerred/feeds/server.ts";
import {
  runEntryRetention,
  type RetentionQueryDb,
} from "./postgres/retention.ts";
import { createCatalogTestRepository } from "./test-catalog-repository.ts";
import type { FeedsRepository, RetentionExecutionInput } from "./types.ts";

const FIXED_NOW = 1_760_000_000;
const DAY_SECONDS = 86_400;

type CapturedQuery = {
  readonly sqlText: string;
  readonly values: readonly unknown[];
};

const SqlFragmentSchema = z.object({
  strings: z.array(z.string()),
  values: z.array(z.unknown()),
});

function flattenSqlTemplate(
  strings: readonly string[],
  values: readonly unknown[],
): { readonly sqlText: string; readonly flatValues: unknown[] } {
  let sqlText = "";
  const flatValues: unknown[] = [];
  for (let i = 0; i < strings.length; i += 1) {
    sqlText += strings[i] ?? "";
    if (i < values.length) {
      const value = values[i];
      const parsed = SqlFragmentSchema.safeParse(value);
      if (parsed.success) {
        const nested = flattenSqlTemplate(
          parsed.data.strings,
          parsed.data.values,
        );
        sqlText += nested.sqlText;
        flatValues.push(...nested.flatValues);
      } else {
        sqlText += "?";
        flatValues.push(value);
      }
    }
  }
  return { sqlText, flatValues };
}

function createRecordingDb(
  responses: readonly (readonly { readonly id: bigint }[])[],
): {
  readonly db: RetentionQueryDb;
  readonly queries: CapturedQuery[];
} {
  const queries: CapturedQuery[] = [];
  let index = 0;
  const db: RetentionQueryDb = {
    $queryRaw(query, ...values) {
      const parsed = SqlFragmentSchema.safeParse(query);
      const { sqlText, flatValues } = parsed.success
        ? flattenSqlTemplate(parsed.data.strings, parsed.data.values)
        : flattenSqlTemplate(Array.isArray(query) ? query : [], values);
      queries.push({ sqlText, values: flatValues });
      const response = responses[index] ?? [];
      index += 1;
      return Promise.resolve(response);
    },
  };
  return { db, queries };
}

type FakeRetentionEntry = {
  readonly id: number;
  readonly feedId: number;
  readonly publishedAt: number;
  readonly isRead: boolean;
  readonly isStarred: boolean;
};

function createInMemoryRetentionRepository(
  initialEntries: readonly FakeRetentionEntry[],
): {
  readonly store: FeedsRepository;
  readonly remainingIds: () => number[];
} {
  const base = createCatalogTestRepository();
  const entries = new Map<number, FakeRetentionEntry>(
    initialEntries.map((entry) => [entry.id, entry]),
  );

  function selectEligible(
    input: RetentionExecutionInput,
  ): FakeRetentionEntry[] {
    const cutoff = Math.max(
      0,
      input.nowSeconds - input.retentionDays * DAY_SECONDS,
    );
    const excluded = new Set(input.excludeIds);
    const byFeed = new Map<number, FakeRetentionEntry[]>();
    for (const entry of entries.values()) {
      const list = byFeed.get(entry.feedId) ?? [];
      list.push(entry);
      byFeed.set(entry.feedId, list);
    }
    const protectedLatest = new Set<number>();
    for (const feedEntries of byFeed.values()) {
      const newestFirst = feedEntries.toSorted(
        (a, b) => b.publishedAt - a.publishedAt || b.id - a.id,
      );
      for (const latest of newestFirst.slice(0, input.keepLatestPerFeed)) {
        protectedLatest.add(latest.id);
      }
    }
    return [...entries.values()]
      .filter(
        (entry) =>
          entry.isRead &&
          !entry.isStarred &&
          entry.publishedAt < cutoff &&
          !excluded.has(entry.id) &&
          !protectedLatest.has(entry.id),
      )
      .toSorted((a, b) => a.publishedAt - b.publishedAt || a.id - b.id);
  }

  const store: FeedsRepository = {
    ...base,
    runEntryRetention(
      input: RetentionExecutionInput,
    ): Promise<RetentionRunResult> {
      const eligible = selectEligible(input);
      const hasMore = eligible.length > input.batchSize;
      const batch = eligible.slice(0, input.batchSize);
      const cutoffPublishedAt = Math.max(
        0,
        input.nowSeconds - input.retentionDays * DAY_SECONDS,
      );
      if (!input.dryRun) {
        for (const entry of batch) {
          entries.delete(entry.id);
        }
      }
      return Promise.resolve({
        dryRun: input.dryRun,
        retentionDays: input.retentionDays,
        cutoffPublishedAt,
        batchSize: input.batchSize,
        keepLatestPerFeed: input.keepLatestPerFeed,
        matchedCount: batch.length,
        deletedCount: input.dryRun ? 0 : batch.length,
        hasMore,
        sampleIds: batch.slice(0, 20).map((entry) => entry.id),
      });
    },
  };

  return {
    store,
    remainingIds: () => [...entries.keys()].toSorted((a, b) => a - b),
  };
}

const activeServers: FeedsServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server !== undefined) {
      await server.stop(true);
    }
  }
});

const OPERATOR_LOGIN = "retention-admin@example.com";
const CONSOLE_PUBLIC_ORIGIN = "https://feeds.tailnet-1a49.ts.net";
const MACHINE_TOKEN = "retention-machine-token";

async function bootRetentionServer(
  store: FeedsRepository,
): Promise<FeedsServer> {
  const env: NodeJS.ProcessEnv = {
    FEATURE_FLAGS_MODE: "disabled",
    FEEDS_MACHINE_TOKEN: MACHINE_TOKEN,
    FEEDS_OPERATOR_LOGINS: OPERATOR_LOGIN,
    FEEDS_PUBLIC_ORIGIN: CONSOLE_PUBLIC_ORIGIN,
    FEEDS_READER_PASSWORD: "retention-reader-password",
    FEEDS_READER_PORT: "0",
    FEEDS_READER_USER: "sjerred",
    FEEDS_TRUSTED_PROXIES: "127.0.0.1",
    FEEDS_WRITE_TOKEN_SECRET: "retention-write-secret",
  };
  const server = await startServer(0, "127.0.0.1", {
    env,
    nowSeconds: () => FIXED_NOW,
    shouldRefresh: () => Promise.resolve(false),
    store,
  });
  activeServers.push(server);
  return server;
}

function createViewerTrpcClient(origin: string) {
  return createConsoleClient<AppRouter>({
    url: origin,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("origin", CONSOLE_PUBLIC_ORIGIN);
      headers.set("tailscale-user-login", OPERATOR_LOGIN);
      return fetch(input, { ...init, headers });
    },
  });
}

describe("RetentionRunInputSchema", () => {
  test("defaults to dryRun=true with bounded batch and latest-entry protection", () => {
    expect(RetentionRunInputSchema.parse({})).toEqual({
      dryRun: true,
      retentionDays: 120,
      batchSize: 100,
      keepLatestPerFeed: 1,
      excludeIds: [],
    });
  });

  test("rejects out-of-range bounds and unknown keys", () => {
    expect(RetentionRunInputSchema.safeParse({ batchSize: 0 }).success).toBe(
      false,
    );
    expect(RetentionRunInputSchema.safeParse({ batchSize: 501 }).success).toBe(
      false,
    );
    expect(
      RetentionRunInputSchema.safeParse({ retentionDays: 0 }).success,
    ).toBe(false);
    expect(
      RetentionRunInputSchema.safeParse({ keepLatestPerFeed: 0 }).success,
    ).toBe(false);
    expect(RetentionRunInputSchema.safeParse({ excludeIds: [0] }).success).toBe(
      false,
    );
    expect(
      RetentionRunInputSchema.safeParse({ extraField: true }).success,
    ).toBe(false);
  });
});

describe("Postgres runEntryRetention SQL safety and concurrency", () => {
  test("dryRun=true runs read-only SELECT without transaction, lock, or DELETE and caps sampleIds", async () => {
    const candidateRows = Array.from({ length: 26 }, (_unused, index) => ({
      id: BigInt(1000 + index),
    }));
    const { db, queries } = createRecordingDb([candidateRows]);
    let txCalls = 0;
    const inTransaction = async <T>(
      work: (tx: RetentionQueryDb) => Promise<T>,
    ): Promise<T> => {
      txCalls += 1;
      return await work(db);
    };

    const result = await runEntryRetention(inTransaction, db, {
      dryRun: true,
      retentionDays: 30,
      batchSize: 25,
      keepLatestPerFeed: 2,
      excludeIds: [999],
      nowSeconds: FIXED_NOW,
    });

    expect(txCalls).toBe(0);
    expect(queries).toHaveLength(1);
    const sqlText = queries[0]?.sqlText ?? "";
    expect(sqlText).toContain("e.is_read = TRUE");
    expect(sqlText).toContain("e.is_starred = FALSE");
    expect(sqlText).toContain("e.published_at <");
    expect(sqlText).toContain("NOT (e.id = ANY(");
    expect(sqlText).toContain("EXISTS (");
    expect(sqlText).toContain("OFFSET");
    expect(sqlText).not.toContain("FOR UPDATE");
    expect(sqlText).not.toContain("DELETE");

    expect(result).toEqual({
      dryRun: true,
      retentionDays: 30,
      cutoffPublishedAt: FIXED_NOW - 30 * DAY_SECONDS,
      batchSize: 25,
      keepLatestPerFeed: 2,
      matchedCount: 25,
      deletedCount: 0,
      hasMore: true,
      sampleIds: Array.from({ length: 20 }, (_unused, index) => 1000 + index),
    });
  });

  test("dryRun=false locks with FOR UPDATE SKIP LOCKED inside a transaction and re-verifies predicates on DELETE", async () => {
    const lockedRows = [{ id: 101n }, { id: 102n }, { id: 103n }];
    const deletedRows = [{ id: 101n }, { id: 102n }];
    const { db, queries } = createRecordingDb([lockedRows, deletedRows]);
    let txCalls = 0;
    const inTransaction = async <T>(
      work: (tx: RetentionQueryDb) => Promise<T>,
    ): Promise<T> => {
      txCalls += 1;
      return await work(db);
    };

    const result = await runEntryRetention(inTransaction, db, {
      dryRun: false,
      retentionDays: 90,
      batchSize: 2,
      keepLatestPerFeed: 1,
      excludeIds: [555],
      nowSeconds: FIXED_NOW,
    });

    expect(txCalls).toBe(1);
    expect(queries).toHaveLength(2);
    expect(queries[0]?.sqlText).toContain("FOR UPDATE OF e SKIP LOCKED");
    expect(queries[1]?.sqlText).toContain("DELETE FROM entries e");
    expect(queries[1]?.sqlText).toContain("e.is_read = TRUE");
    expect(queries[1]?.sqlText).toContain("e.is_starred = FALSE");
    expect(queries[1]?.sqlText).toContain("NOT (e.id = ANY(");
    expect(queries[1]?.sqlText).toContain("EXISTS (");
    expect(queries[1]?.sqlText).toContain("RETURNING e.id");

    expect(result).toEqual({
      dryRun: false,
      retentionDays: 90,
      cutoffPublishedAt: FIXED_NOW - 90 * DAY_SECONDS,
      batchSize: 2,
      keepLatestPerFeed: 1,
      matchedCount: 2,
      deletedCount: 2,
      hasMore: true,
      sampleIds: [101, 102],
    });
  });

  test("dryRun=false skips DELETE when no candidates are locked", async () => {
    const { db, queries } = createRecordingDb([[]]);
    const inTransaction = async <T>(
      work: (tx: RetentionQueryDb) => Promise<T>,
    ): Promise<T> => await work(db);

    const result = await runEntryRetention(inTransaction, db, {
      dryRun: false,
      retentionDays: 120,
      batchSize: 100,
      keepLatestPerFeed: 1,
      excludeIds: [],
      nowSeconds: FIXED_NOW,
    });

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sqlText).toContain("FOR UPDATE OF e SKIP LOCKED");
    expect(result.matchedCount).toBe(0);
    expect(result.deletedCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.sampleIds).toEqual([]);
  });
});

describe("Feeds retention HTTP and tRPC routes", () => {
  test("enforces dry-run default, protects unread/starred/latest/excluded entries, and batches with hasMore", async () => {
    const oldTime = FIXED_NOW - 60 * DAY_SECONDS;
    const recentTime = FIXED_NOW - 5 * DAY_SECONDS;
    const { store, remainingIds } = createInMemoryRetentionRepository([
      // Feed 1: 3 eligible old read entries + 1 excluded + 1 unread + 1 starred + 1 latest
      {
        id: 1,
        feedId: 1,
        publishedAt: oldTime - 500,
        isRead: true,
        isStarred: false,
      },
      {
        id: 2,
        feedId: 1,
        publishedAt: oldTime - 400,
        isRead: true,
        isStarred: false,
      },
      {
        id: 3,
        feedId: 1,
        publishedAt: oldTime - 300,
        isRead: true,
        isStarred: false,
      },
      {
        id: 4,
        feedId: 1,
        publishedAt: oldTime - 200,
        isRead: true,
        isStarred: false,
      },
      {
        id: 5,
        feedId: 1,
        publishedAt: oldTime - 100,
        isRead: false,
        isStarred: false,
      },
      {
        id: 6,
        feedId: 1,
        publishedAt: oldTime - 90,
        isRead: true,
        isStarred: true,
      },
      {
        id: 7,
        feedId: 1,
        publishedAt: recentTime,
        isRead: true,
        isStarred: false,
      },
      // Feed 2: only one old read entry — MUST be protected as latest item for Feed 2
      {
        id: 8,
        feedId: 2,
        publishedAt: oldTime - 600,
        isRead: true,
        isStarred: false,
      },
    ]);

    const server = await bootRetentionServer(store);
    const consoleOrigin = `http://127.0.0.1:${String(server.port)}`;
    const viewerHeaders = {
      "tailscale-user-login": OPERATOR_LOGIN,
      origin: CONSOLE_PUBLIC_ORIGIN,
      "content-type": "application/json",
    };

    // Empty body defaults to dryRun=true and deletes nothing
    const dryRes = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
      headers: viewerHeaders,
      body: JSON.stringify({
        retentionDays: 30,
        batchSize: 2,
        excludeIds: [4],
      }),
    });
    expect(dryRes.status).toBe(200);
    const dryResult = RetentionRunResultSchema.parse(await dryRes.json());
    expect(dryResult).toMatchObject({
      dryRun: true,
      matchedCount: 2,
      deletedCount: 0,
      hasMore: true,
      sampleIds: [1, 2],
    });
    expect(remainingIds()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    // First live batch deletes only 2 oldest eligible entries
    const batch1Res = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
      headers: viewerHeaders,
      body: JSON.stringify({
        dryRun: false,
        retentionDays: 30,
        batchSize: 2,
        excludeIds: [4],
      }),
    });
    expect(batch1Res.status).toBe(200);
    const batch1 = RetentionRunResultSchema.parse(await batch1Res.json());
    expect(batch1).toMatchObject({
      dryRun: false,
      matchedCount: 2,
      deletedCount: 2,
      hasMore: true,
      sampleIds: [1, 2],
    });
    expect(remainingIds()).toEqual([3, 4, 5, 6, 7, 8]);

    // Second live batch deletes final eligible entry and reports hasMore=false
    const batch2Res = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
      headers: viewerHeaders,
      body: JSON.stringify({
        dryRun: false,
        retentionDays: 30,
        batchSize: 2,
        excludeIds: [4],
      }),
    });
    expect(batch2Res.status).toBe(200);
    const batch2 = RetentionRunResultSchema.parse(await batch2Res.json());
    expect(batch2).toMatchObject({
      dryRun: false,
      matchedCount: 1,
      deletedCount: 1,
      hasMore: false,
      sampleIds: [3],
    });
    // Excluded (#4), unread (#5), starred (#6), recent (#7), and feed 2 latest (#8) remain intact
    expect(remainingIds()).toEqual([4, 5, 6, 7, 8]);
  });
});

describe("Feeds retention auth and isolation", () => {
  test("enforces auth, CSRF, input validation, and public reader port isolation across REST and tRPC", async () => {
    const { store } = createInMemoryRetentionRepository([]);
    const server = await bootRetentionServer(store);
    const consoleOrigin = `http://127.0.0.1:${String(server.port)}`;
    const readerOrigin = `http://127.0.0.1:${String(server.readerPort)}`;

    // Public reader port never exposes retention endpoints
    for (const path of [
      "/api/v1/admin/retention",
      "/internal/retention",
      "/trpc/retention.run",
    ]) {
      const res = await fetch(`${readerOrigin}${path}`, {
        method: "POST",
        headers: {
          "tailscale-user-login": OPERATOR_LOGIN,
          authorization: `Bearer ${MACHINE_TOKEN}`,
        },
      });
      expect(res.status, path).toBe(404);
    }

    // Unauthenticated & cross-origin REST requests rejected
    const unauth = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
    });
    expect(unauth.status).toBe(403);

    const badOrigin = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
      headers: {
        "tailscale-user-login": OPERATOR_LOGIN,
        origin: "https://evil.example.com",
      },
    });
    expect(badOrigin.status).toBe(403);

    // Invalid JSON and invalid bounds return 400
    const badJson = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
      headers: {
        "tailscale-user-login": OPERATOR_LOGIN,
        origin: CONSOLE_PUBLIC_ORIGIN,
      },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);

    const badBounds = await fetch(`${consoleOrigin}/api/v1/admin/retention`, {
      method: "POST",
      headers: {
        "tailscale-user-login": OPERATOR_LOGIN,
        origin: CONSOLE_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ batchSize: 501 }),
    });
    expect(badBounds.status).toBe(400);

    // Machine REST /internal/retention rejects bad token and accepts valid token with dryRun default
    const badMachine = await fetch(`${consoleOrigin}/internal/retention`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(badMachine.status).toBe(401);

    const okMachine = await fetch(`${consoleOrigin}/internal/retention`, {
      method: "POST",
      headers: { authorization: `Bearer ${MACHINE_TOKEN}` },
    });
    expect(okMachine.status).toBe(200);
    expect(RetentionRunResultSchema.parse(await okMachine.json()).dryRun).toBe(
      true,
    );

    // tRPC viewer vs machine isolation
    const viewerClient = createViewerTrpcClient(consoleOrigin);
    const viewerRes = await viewerClient.retention.run.mutate({});
    expect(viewerRes.dryRun).toBe(true);
    await expect(viewerClient.internal.retention.mutate({})).rejects.toThrow(
      /Machine credential required/u,
    );

    const machineClient = createConsoleClient<AppRouter>({
      url: consoleOrigin,
      token: MACHINE_TOKEN,
    });
    const machineRes = await machineClient.internal.retention.mutate({});
    expect(machineRes.dryRun).toBe(true);
    await expect(machineClient.retention.run.mutate({})).rejects.toThrow(
      /Tailscale identity required/u,
    );
  });
});
