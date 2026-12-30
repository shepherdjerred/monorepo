import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { describe, expect, test, vi } from "vitest";
import {
  AdminRetentionResponseSchema,
  MAIL_MAX_RETENTION_BATCH_SIZE,
  type AdminRetentionResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import type { AppRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";
import { createAdminServer } from "./admin-app.ts";
import type { MailClientsMap } from "./auth.ts";
import { DEFAULT_MAIL_SETTINGS } from "./config.ts";
import { createApiServer } from "./http-api.ts";
import { createMailMetrics } from "./metrics.ts";
import { runPostgresRetention } from "./postgres/retention.ts";
import { MailStore } from "./store.ts";
import { buildSampleEnqueueInput } from "./store-contract.ts";
import { MAIL_RETENTION_SAMPLE_LIMIT } from "./store-types.ts";

const NOW_ISO = "2026-11-24T12:00:00.000Z";
const OLD_ISO = "2026-10-01T00:00:00.000Z";
const RECENT_ISO = "2026-11-20T00:00:00.000Z";

function seedMessage(
  store: MailStore,
  options: {
    readonly subject: string;
    readonly createdAt: string;
    readonly status: "queued" | "sending" | "retrying" | "sent" | "failed";
    readonly finishedAt?: string;
  },
): string {
  const enqueued = store.enqueueMessage(
    buildSampleEnqueueInput({
      subject: options.subject,
      nowIso: options.createdAt,
      retentionDays: 3650,
    }),
  );
  const id = enqueued.message.id;
  if (options.status === "queued") {
    return id;
  }
  const finishedAt = options.finishedAt ?? options.createdAt;
  if (options.status === "sending") {
    const claimed = store.claimNextDue(finishedAt);
    expect(claimed?.id).toBe(id);
    return id;
  }
  store.recordAttempt({
    messageId: id,
    startedAt: finishedAt,
    finishedAt,
    durationMs: 25,
    outcome:
      options.status === "sent"
        ? "sent"
        : options.status === "retrying"
          ? "transient_error"
          : "permanent_error",
    ...(options.status === "retrying"
      ? { nextAttemptAt: "2026-11-25T00:00:00.000Z" }
      : {}),
    smtpCode: options.status === "sent" ? 250 : 550,
    error: options.status === "sent" ? null : "Failure",
  });
  return id;
}

function openRetentionAdmin(store: MailStore) {
  const server = createAdminServer({
    store,
    upstreamHost: "smtp.fastmail.com",
    upstreamPort: 587,
    smtpListenerPort: 25,
    isRelayEnabled: async () => true,
    getSettings: async () => ({
      ...DEFAULT_MAIL_SETTINGS,
      retentionDays: 30,
    }),
    configuredClientIds: ["alert-dashboard"],
    onMessageQueued: vi.fn(),
    now: () => new Date(NOW_ISO),
    metrics: createMailMetrics(),
  });
  const client = createConsoleClient<AppRouter>({
    url: "http://mail.tailnet.test",
    fetch: async (input, init) => server.app.request(input, init),
  });
  return { server, client };
}

describe("packages/mail retention policy", () => {
  test("defaults to dryRun: true and protects queued, sending, retrying, recent, and excluded records", () => {
    const store = MailStore.open(":memory:", { nowIso: OLD_ISO });
    try {
      const oldSentId = seedMessage(store, {
        subject: "Old sent",
        createdAt: OLD_ISO,
        status: "sent",
      });
      const oldFailedId = seedMessage(store, {
        subject: "Old failed",
        createdAt: "2026-10-02T00:00:00.000Z",
        status: "failed",
      });
      const oldExcludedId = seedMessage(store, {
        subject: "Old linked sent",
        createdAt: "2026-10-03T00:00:00.000Z",
        status: "sent",
      });
      const oldRetriedRecentlyId = seedMessage(store, {
        subject: "Old created but recently failed",
        createdAt: OLD_ISO,
        finishedAt: RECENT_ISO,
        status: "failed",
      });
      const oldSendingId = seedMessage(store, {
        subject: "Old sending",
        createdAt: OLD_ISO,
        status: "sending",
      });
      const oldQueuedId = seedMessage(store, {
        subject: "Old queued",
        createdAt: OLD_ISO,
        status: "queued",
      });
      const oldRetryingId = seedMessage(store, {
        subject: "Old retrying",
        createdAt: OLD_ISO,
        status: "retrying",
      });
      const recentSentId = seedMessage(store, {
        subject: "Recent sent",
        createdAt: RECENT_ISO,
        status: "sent",
      });

      const dryRunResult = store.runRetention({
        retentionDays: 30,
        nowIso: NOW_ISO,
        excludeIds: [oldExcludedId, oldExcludedId],
      });
      expect(dryRunResult.dryRun).toBe(true);
      expect(dryRunResult.candidateCount).toBe(2);
      expect(dryRunResult.deletedCount).toBe(0);
      expect(dryRunResult.excludedCount).toBe(1);
      expect(dryRunResult.sampleIds).toEqual([oldSentId, oldFailedId]);
      expect(dryRunResult.hasMore).toBe(false);

      // Dry-run must leave every record untouched.
      expect(store.getMessageDetail(oldSentId)).not.toBeNull();
      expect(store.getMessageDetail(oldFailedId)).not.toBeNull();

      const liveResult = store.runRetention({
        retentionDays: 30,
        nowIso: NOW_ISO,
        dryRun: false,
        excludeIds: [oldExcludedId],
      });
      expect(liveResult.dryRun).toBe(false);
      expect(liveResult.candidateCount).toBe(2);
      expect(liveResult.deletedCount).toBe(2);
      expect(liveResult.excludedCount).toBe(1);
      expect(liveResult.sampleIds).toEqual([oldSentId, oldFailedId]);
      expect(liveResult.hasMore).toBe(false);

      // Only the two eligible expired terminal rows were deleted.
      expect(store.getMessageDetail(oldSentId)).toBeNull();
      expect(store.getMessageDetail(oldFailedId)).toBeNull();

      // Protected rows remain intact.
      expect(store.getMessageDetail(oldExcludedId)).not.toBeNull();
      expect(store.getMessageDetail(oldRetriedRecentlyId)).not.toBeNull();
      expect(store.getMessageDetail(oldSendingId)).not.toBeNull();
      expect(store.getMessageDetail(oldQueuedId)).not.toBeNull();
      expect(store.getMessageDetail(oldRetryingId)).not.toBeNull();
      expect(store.getMessageDetail(recentSentId)).not.toBeNull();
    } finally {
      store.close();
    }
  });

  test("bounds batches, clamps oversized batchSize, caps sampleIds, and drains with hasMore", () => {
    const store = MailStore.open(":memory:", { nowIso: OLD_ISO });
    try {
      const seededIds: string[] = [];
      for (let index = 0; index < 30; index += 1) {
        const minute = String(index).padStart(2, "0");
        seededIds.push(
          seedMessage(store, {
            subject: `Old message ${minute}`,
            createdAt: `2026-10-01T00:${minute}:00.000Z`,
            status: index % 2 === 0 ? "sent" : "failed",
          }),
        );
      }

      const clampedPreview = store.runRetention({
        retentionDays: 30,
        nowIso: NOW_ISO,
        batchSize: 9999,
      });
      expect(clampedPreview.batchSize).toBe(MAIL_MAX_RETENTION_BATCH_SIZE);
      expect(clampedPreview.candidateCount).toBe(30);
      expect(clampedPreview.sampleIds).toHaveLength(
        MAIL_RETENTION_SAMPLE_LIMIT,
      );
      expect(clampedPreview.hasMore).toBe(false);

      const deleted: string[] = [];
      let passes = 0;
      let result: AdminRetentionResponse;
      do {
        result = store.runRetention({
          retentionDays: 30,
          nowIso: NOW_ISO,
          batchSize: 12,
          dryRun: false,
        });
        deleted.push(...result.sampleIds);
        passes += 1;
      } while (result.hasMore);

      expect(passes).toBe(3);
      expect(deleted).toEqual(seededIds);
      expect(store.statusCounts().sent).toBe(0);
      expect(store.statusCounts().failed).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe("packages/mail retention routes and Postgres locking", () => {
  test("exposes dry-run-first REST and tRPC admin routes with input validation and isolates submission API", async () => {
    const store = MailStore.open(":memory:", { nowIso: OLD_ISO });
    try {
      const oldSentId = seedMessage(store, {
        subject: "API old sent",
        createdAt: OLD_ISO,
        status: "sent",
      });
      const oldExcludedId = seedMessage(store, {
        subject: "API excluded",
        createdAt: "2026-10-02T00:00:00.000Z",
        status: "failed",
      });

      const { server, client } = openRetentionAdmin(store);

      // Empty REST POST defaults to dryRun: true and deletes nothing.
      const emptyRestRes = await server.app.request("/api/admin/retention", {
        method: "POST",
      });
      expect(emptyRestRes.status).toBe(200);
      const emptyRestBody = AdminRetentionResponseSchema.parse(
        await emptyRestRes.json(),
      );
      expect(emptyRestBody.dryRun).toBe(true);
      expect(emptyRestBody.candidateCount).toBe(2);
      expect(emptyRestBody.deletedCount).toBe(0);
      expect(store.getMessageDetail(oldSentId)).not.toBeNull();

      // tRPC defaults to dryRun: true as well.
      const trpcPreview = await client.retention.run.mutate({
        excludeIds: [oldExcludedId],
      });
      expect(trpcPreview.dryRun).toBe(true);
      expect(trpcPreview.candidateCount).toBe(1);
      expect(trpcPreview.deletedCount).toBe(0);
      expect(trpcPreview.sampleIds).toEqual([oldSentId]);

      // Validation rejects malformed JSON, invalid batchSize, invalid retentionDays, empty excludeIds.
      const invalidJson = await server.app.request("/api/admin/retention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad",
      });
      expect(invalidJson.status).toBe(400);

      const oversizedBatch = await server.app.request("/api/admin/retention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ batchSize: 501 }),
      });
      expect(oversizedBatch.status).toBe(400);

      const zeroRetention = await server.app.request("/api/admin/retention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ retentionDays: 0 }),
      });
      expect(zeroRetention.status).toBe(400);

      await expect(
        client.retention.run.mutate({ batchSize: 501 }),
      ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });

      // Explicit dryRun: false deletes only non-excluded expired terminal records.
      const trpcDelete = await client.retention.run.mutate({
        dryRun: false,
        batchSize: 10,
        excludeIds: [oldExcludedId],
      });
      expect(trpcDelete.dryRun).toBe(false);
      expect(trpcDelete.deletedCount).toBe(1);
      expect(trpcDelete.sampleIds).toEqual([oldSentId]);
      expect(trpcDelete.hasMore).toBe(false);
      expect(store.getMessageDetail(oldSentId)).toBeNull();
      expect(store.getMessageDetail(oldExcludedId)).not.toBeNull();

      // The :7371 submission API does not expose admin retention routes.
      const clients: MailClientsMap = {
        "alert-dashboard": {
          token: "hub-secret-bearer-token-0001",
          allowedFromDomains: ["sjer.red"],
        },
      };
      const api = createApiServer({
        store,
        clients,
        getSettings: async () => DEFAULT_MAIL_SETTINGS,
        onMessageQueued: vi.fn(),
        metrics: createMailMetrics(),
      }).app;
      const apiRes = await api.request("/api/admin/retention", {
        method: "POST",
        headers: {
          authorization: "Bearer hub-secret-bearer-token-0001",
          "content-type": "application/json",
        },
        body: JSON.stringify({ dryRun: false }),
      });
      expect(apiRes.status).toBe(404);
    } finally {
      store.close();
    }
  });

  test("Postgres retention locks with FOR UPDATE SKIP LOCKED inside $transaction and re-verifies predicates under lock", async () => {
    const executedSql: string[] = [];
    let txEntered = false;
    let callIndex = 0;

    type RetentionClient = Parameters<typeof runPostgresRetention>[0];
    const fakeTx = {
      $queryRaw: async (query: {
        readonly sql?: string;
        readonly strings?: readonly string[];
      }): Promise<unknown> => {
        const text = query.sql ?? query.strings?.join("?") ?? "";
        executedSql.push(text);
        callIndex += 1;
        if (callIndex === 1) {
          // Simulate 3 rows returned from FOR UPDATE SKIP LOCKED:
          // - row-ok: valid expired terminal row
          // - row-mutated: status flipped to 'retrying' (must be rejected under lock!)
          // - row-recent: updatedAt is recent (must be rejected under lock!)
          return [
            {
              id: "row-ok",
              status: "sent",
              createdAt: OLD_ISO,
              updatedAt: OLD_ISO,
            },
            {
              id: "row-mutated",
              status: "retrying",
              createdAt: OLD_ISO,
              updatedAt: OLD_ISO,
            },
            {
              id: "row-recent",
              status: "failed",
              createdAt: OLD_ISO,
              updatedAt: RECENT_ISO,
            },
          ];
        }
        if (callIndex === 2) {
          return [{ id: "row-ok" }];
        }
        return [{ more: 1 }];
      },
    };

    const fakePrisma: RetentionClient = {
      $queryRaw: fakeTx.$queryRaw,
      $transaction: async <T>(
        fn: (tx: typeof fakeTx) => Promise<T>,
      ): Promise<T> => {
        txEntered = true;
        return await fn(fakeTx);
      },
    };

    const result = await runPostgresRetention(fakePrisma, {
      retentionDays: 30,
      nowIso: NOW_ISO,
      batchSize: 50,
      dryRun: false,
      excludeIds: ["row-excluded"],
    });

    expect(txEntered).toBe(true);
    expect(executedSql[0]).toContain("FOR UPDATE SKIP LOCKED");
    expect(executedSql[1]).toContain("DELETE FROM messages");
    expect(executedSql[1]).toContain("RETURNING id");
    expect(result.dryRun).toBe(false);
    expect(result.candidateCount).toBe(1);
    expect(result.deletedCount).toBe(1);
    expect(result.sampleIds).toEqual(["row-ok"]);
    expect(result.hasMore).toBe(true);
  });
});
