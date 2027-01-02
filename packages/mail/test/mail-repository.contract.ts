/**
 * The `MailRepository` contract, run on the in-memory SQLite twin in the `ci`
 * tier (`mail-repository.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`mail-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`,
 * `[txn]`, `[case]`, `[page]`, `[time]`).
 */
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type {
  EnqueueMessageInput,
  MailRepository,
} from "@shepherdjerred/mail/server/store-types.ts";

type MailContractCase = StoreContractCase<MailRepository>;

const ENCODER = new TextEncoder();

function makeEmail(
  overrides: Partial<EnqueueMessageInput> = {},
): EnqueueMessageInput {
  return {
    clientId: "alert-dashboard",
    protocol: "http",
    rfcMessageId: `<${crypto.randomUUID()}@example.com>`,
    mailFrom: "ops@example.com",
    recipients: ["recipient@example.com"],
    fromHeader: "Ops <ops@example.com>",
    toHeader: "Recipient <recipient@example.com>",
    subject: "Contract test message",
    tag: "ops-digest",
    plainBody: "Plain body text",
    htmlBody: "<p>HTML body</p>",
    headers: { "X-Contract": "true" },
    rawMime: ENCODER.encode("Subject: Contract test message\r\n\r\nPlain body"),
    nowIso: "2026-11-27T08:00:00.123Z",
    ...overrides,
  };
}

const contractCases: readonly MailContractCase[] = [
  {
    title:
      "[unique] enqueueMessage deduplicates by (clientId, idempotencyKey) and isolates across clients",
    async run(h) {
      const first = await h.store.enqueueMessage(
        makeEmail({
          clientId: "client-a",
          idempotencyKey: "idem-1",
          subject: "Original",
          nowIso: h.clock.iso(),
        }),
      );
      expect(first.deduplicated).toBe(false);

      const dup = await h.store.enqueueMessage(
        makeEmail({
          clientId: "client-a",
          idempotencyKey: "idem-1",
          subject: "Duplicate",
          nowIso: h.clock.iso(),
        }),
      );
      expect(dup.deduplicated).toBe(true);
      expect(dup.message.id).toBe(first.message.id);
      expect(dup.message.subject).toBe("Original");

      const otherClient = await h.store.enqueueMessage(
        makeEmail({
          clientId: "client-b",
          idempotencyKey: "idem-1",
          subject: "Other client",
          nowIso: h.clock.iso(),
        }),
      );
      expect(otherClient.deduplicated).toBe(false);
      expect(otherClient.message.id).not.toBe(first.message.id);
    },
  },
  {
    title:
      "[txn] claimNextDue transitions queued to sending, recordAttempt advances terminal sent/failed state, and cancel/retry enforce valid states",
    async run(h) {
      const enqueued = await h.store.enqueueMessage(
        makeEmail({ nowIso: h.clock.iso() }),
      );
      const claimed = await h.store.claimNextDue(h.clock.iso());
      expect(claimed?.id).toBe(enqueued.message.id);
      expect(await h.store.claimNextDue(h.clock.iso())).toBeNull();

      h.clock.advance(500);
      await h.store.recordAttempt({
        messageId: enqueued.message.id,
        startedAt: "2026-11-27T08:00:00.123Z",
        finishedAt: h.clock.iso(),
        durationMs: 500,
        outcome: "permanent_error",
        smtpCode: 550,
        smtpResponse: "550 User unknown",
        error: "Mailbox rejected",
      });

      const failed = await h.store.getMessageDetail(enqueued.message.id);
      expect(failed?.status).toBe("failed");
      expect(failed?.attempts).toHaveLength(1);

      const retried = await h.store.retryMessage(
        enqueued.message.id,
        h.clock.iso(),
      );
      expect(retried.kind).toBe("ok");
      if (retried.kind === "ok") {
        expect(retried.message.status).toBe("queued");
      }

      const canceled = await h.store.cancelMessage(enqueued.message.id, {
        nowIso: h.clock.iso(),
        reason: "operator canceled",
      });
      expect(canceled.kind).toBe("ok");
      if (canceled.kind === "ok") {
        expect(canceled.message.status).toBe("failed");
        expect(canceled.message.lastError).toBe(
          "Cancelled by operator: operator canceled",
        );
      }
      expect(
        await h.store.cancelMessage("missing-id", { nowIso: h.clock.iso() }),
      ).toEqual({ kind: "not_found" });
    },
  },
  {
    title:
      "[order] listMessages orders newest createdAt first and filters by status, clientId, and tag",
    async run(h) {
      const m1 = await h.store.enqueueMessage(
        makeEmail({
          clientId: "svc-a",
          tag: "alerts",
          subject: "First",
          nowIso: h.clock.iso(),
        }),
      );
      h.clock.advance(1000);
      const m2 = await h.store.enqueueMessage(
        makeEmail({
          clientId: "svc-b",
          tag: "digest",
          subject: "Second",
          nowIso: h.clock.iso(),
        }),
      );
      h.clock.advance(1000);
      const m3 = await h.store.enqueueMessage(
        makeEmail({
          clientId: "svc-a",
          tag: "alerts",
          subject: "Third",
          nowIso: h.clock.iso(),
        }),
      );

      const all = await h.store.listMessages({ status: "all" });
      expect(all.items.map((m) => m.id)).toEqual([
        m3.message.id,
        m2.message.id,
        m1.message.id,
      ]);

      const filtered = await h.store.listMessages({
        clientId: "svc-a",
        tag: "alerts",
      });
      expect(filtered.items.map((m) => m.id)).toEqual([
        m3.message.id,
        m1.message.id,
      ]);
    },
  },
  {
    title:
      "[page] listMessages offset and limit pagination traverses the full result set with accurate total",
    async run(h) {
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        h.clock.advance(1000);
        const res = await h.store.enqueueMessage(
          makeEmail({ subject: `Item ${String(i)}`, nowIso: h.clock.iso() }),
        );
        ids.unshift(res.message.id);
      }

      const page1 = await h.store.listMessages({ limit: 2, offset: 0 });
      const page2 = await h.store.listMessages({ limit: 2, offset: 2 });
      const page3 = await h.store.listMessages({ limit: 2, offset: 4 });

      expect(page1.total).toBe(5);
      expect(page1.items.map((m) => m.id)).toEqual(ids.slice(0, 2));
      expect(page2.items.map((m) => m.id)).toEqual(ids.slice(2, 4));
      expect(page3.items.map((m) => m.id)).toEqual(ids.slice(4, 5));
    },
  },
  {
    title:
      "[case] listMessages query search matches subject substring and clientId filter is exact-case",
    async run(h) {
      const match = await h.store.enqueueMessage(
        makeEmail({
          clientId: "AlertDashboard",
          subject: "Cluster Disk Warning",
          nowIso: h.clock.iso(),
        }),
      );
      await h.store.enqueueMessage(
        makeEmail({
          clientId: "other-svc",
          subject: "Weekly Summary",
          nowIso: h.clock.iso(),
        }),
      );

      const byQuery = await h.store.listMessages({ q: "Disk Warning" });
      expect(byQuery.items.map((m) => m.id)).toEqual([match.message.id]);

      const wrongCaseClient = await h.store.listMessages({
        clientId: "alertdashboard",
      });
      expect(wrongCaseClient.items).toEqual([]);
    },
  },
  {
    title:
      "[time] claimNextDue respects nextAttemptAt backoff boundary and pruneExpired deletes only aged terminal rows",
    async run(h) {
      const queued = await h.store.enqueueMessage(
        makeEmail({ nowIso: h.clock.iso() }),
      );
      await h.store.claimNextDue(h.clock.iso());

      const retryAt = "2026-11-27T08:05:00.000Z";
      await h.store.recordAttempt({
        messageId: queued.message.id,
        startedAt: h.clock.iso(),
        finishedAt: "2026-11-27T08:00:01.000Z",
        durationMs: 877,
        outcome: "transient_error",
        nextAttemptAt: retryAt,
        smtpCode: 421,
        smtpResponse: "421 Try again later",
      });

      expect(await h.store.claimNextDue("2026-11-27T08:04:59.999Z")).toBeNull();
      const reclaimed = await h.store.claimNextDue(retryAt);
      expect(reclaimed?.id).toBe(queued.message.id);

      await h.store.recordAttempt({
        messageId: queued.message.id,
        startedAt: retryAt,
        finishedAt: "2026-11-27T08:05:01.000Z",
        durationMs: 1000,
        outcome: "sent",
        smtpCode: 250,
        smtpResponse: "250 OK",
      });

      const detail = await h.store.getMessageDetail(queued.message.id);
      expect(detail?.status).toBe("sent");

      const earlyPrune = await h.store.pruneExpired(
        30,
        "2026-12-01T00:00:00.000Z",
      );
      expect(earlyPrune).toBe(0);

      const latePrune = await h.store.pruneExpired(
        30,
        "2027-01-15T00:00:00.000Z",
      );
      expect(latePrune).toBe(1);
      expect(await h.store.getMessageDetail(queued.message.id)).toBeNull();
    },
  },
];

export function describeMailRepositoryContract(
  label: string,
  make: () => Promise<StoreHarness<MailRepository>>,
): void {
  describe(`MailRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
