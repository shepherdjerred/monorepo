import { describe, expect, test } from "vitest";
import type {
  EnqueueMessageInput,
  MailRepository,
  MailStoreOpenOptions,
} from "./store-types.ts";

export function buildSampleEnqueueInput(
  overrides: Partial<EnqueueMessageInput> = {},
): EnqueueMessageInput {
  const rawMime = new TextEncoder().encode(
    "From: Alerts <alerts@sjer.red>\r\nTo: ops@sjer.red\r\nSubject: Hello\r\nMessage-ID: <msg-1@sjer.red>\r\n\r\nBody text\r\n",
  );
  return {
    clientId: "alert-dashboard",
    protocol: "http",
    idempotencyKey: null,
    rfcMessageId: "<msg-1@sjer.red>",
    mailFrom: "alerts@sjer.red",
    recipients: ["ops@sjer.red"],
    fromHeader: "Alerts <alerts@sjer.red>",
    toHeader: "ops@sjer.red",
    subject: "Hello",
    tag: "incident",
    plainBody: "Body text",
    htmlBody: null,
    headers: { subject: "Hello" },
    rawMime,
    nowIso: "2026-11-24T12:00:00.000Z",
    ...overrides,
  };
}

export type StoreFactory = {
  readonly open: (options?: MailStoreOpenOptions) => Promise<MailRepository>;
  readonly reopenSameBacking?: (
    options?: MailStoreOpenOptions,
  ) => Promise<MailRepository>;
};

/**
 * Shared contract test suite verifying SQLite (`MailStore`) and PostgreSQL
 * (`PostgresMailStore`) uphold identical outbox, deduplication, binary MIME,
 * claim/retry, pruning, search, and overview semantics.
 */
export function registerMailRepositoryContractSuite(
  label: string,
  createHarness: () => Promise<{
    readonly factory: StoreFactory;
    readonly cleanup: () => Promise<void>;
  }>,
): void {
  describe(`MailRepository contract (${label})`, () => {
    test("deduplicates (client_id, idempotency_key), allows multiple NULL keys, and isolates receipts by client", async () => {
      const harness = await createHarness();
      const store = await harness.factory.open();
      try {
        expect(await store.ping()).toBe(true);

        const first = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "alert-dashboard",
            idempotencyKey: "idem-42",
            subject: "Original subject",
          }),
        );
        expect(first.deduplicated).toBe(false);

        const replay = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "alert-dashboard",
            idempotencyKey: "idem-42",
            subject: "Mutated subject",
          }),
        );
        expect(replay.deduplicated).toBe(true);
        expect(replay.message.id).toBe(first.message.id);
        expect(replay.message.subject).toBe("Original subject");

        // Multiple messages with null idempotency key for the same client do not collide.
        const noKeyA = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "alert-dashboard",
            idempotencyKey: null,
            subject: "No key A",
          }),
        );
        const noKeyB = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "alert-dashboard",
            idempotencyKey: null,
            subject: "No key B",
          }),
        );
        expect(noKeyA.deduplicated).toBe(false);
        expect(noKeyB.deduplicated).toBe(false);
        expect(noKeyA.message.id).not.toBe(noKeyB.message.id);

        const otherClient = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "temporal",
            idempotencyKey: "idem-42",
            subject: "Temporal message",
          }),
        );
        expect(otherClient.deduplicated).toBe(false);
        expect(otherClient.message.id).not.toBe(first.message.id);

        const foundByKey = await store.findByIdempotencyKey(
          "alert-dashboard",
          "idem-42",
        );
        expect(foundByKey?.id).toBe(first.message.id);
        const ownReceipt = await store.getReceipt(
          "alert-dashboard",
          first.message.id,
        );
        expect(ownReceipt?.id).toBe(first.message.id);
        expect(await store.getReceipt("temporal", first.message.id)).toBeNull();
        expect(
          await store.getReceipt("alert-dashboard", otherClient.message.id),
        ).toBeNull();
      } finally {
        await store.close();
        expect(await store.ping()).toBe(false);
        await harness.cleanup();
      }
    });

    test("preserves exact raw MIME bytes including NUL and non-UTF8 octets", async () => {
      const harness = await createHarness();
      const store = await harness.factory.open();
      try {
        const binaryMime = new Uint8Array([
          0x46, 0x72, 0x6f, 0x6d, 0x3a, 0x20, 0x61, 0x40, 0x62, 0x0d, 0x0a,
          0x0d, 0x0a, 0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x00, 0x42,
        ]);
        const enqueued = await store.enqueueMessage(
          buildSampleEnqueueInput({
            protocol: "smtp",
            rawMime: binaryMime,
            nowIso: "2026-11-24T12:00:00.000Z",
          }),
        );
        expect(enqueued.message.sizeBytes).toBe(binaryMime.byteLength);

        const claimed = await store.claimNextDue("2026-11-24T12:00:01.000Z");
        expect(claimed?.id).toBe(enqueued.message.id);
        expect(claimed?.protocol).toBe("smtp");
        expect(claimed?.rawMime).toEqual(binaryMime);
      } finally {
        await store.close();
        await harness.cleanup();
      }
    });

    test("counts rate-limit window, recovers stranded sending, prunes expired terminal rows, and supports retry lifecycle", async () => {
      const harness = await createHarness();
      const store1 = await harness.factory.open({
        nowIso: "2026-11-24T12:00:00.000Z",
      });
      try {
        await store1.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "media",
            nowIso: "2026-11-24T11:45:00.000Z",
          }),
        );
        const stranded = await store1.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "media",
            subject: "Stranded in flight",
            nowIso: "2026-11-24T11:55:00.000Z",
          }),
        );
        await store1.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "media",
            nowIso: "2026-11-24T11:59:00.000Z",
          }),
        );
        expect(
          await store1.countClientMessagesSince(
            "media",
            "2026-11-24T11:50:00.000Z",
          ),
        ).toBe(2);

        // Claim first two (11:45 and 11:55) so stranded is in 'sending'.
        await store1.claimNextDue("2026-11-24T12:00:01.000Z");
        const claimedSecond = await store1.claimNextDue(
          "2026-11-24T12:00:02.000Z",
        );
        expect(claimedSecond?.id).toBe(stranded.message.id);
        const strandedDetail = await store1.getMessageDetail(
          stranded.message.id,
        );
        expect(strandedDetail?.status).toBe("sending");

        await store1.close();

        const restartIso = "2026-11-24T12:05:00.000Z";
        const store2 =
          harness.factory.reopenSameBacking === undefined
            ? await harness.factory.open({ nowIso: restartIso })
            : await harness.factory.reopenSameBacking({ nowIso: restartIso });
        try {
          const recovered = await store2.getMessageDetail(stranded.message.id);
          expect(recovered?.status).toBe("retrying");
          expect(recovered?.nextAttemptAt).toBe(restartIso);

          const oldSent = await store2.enqueueMessage(
            buildSampleEnqueueInput({
              subject: "Old sent",
              nowIso: "2026-10-01T00:00:00.000Z",
            }),
          );
          await store2.recordAttempt({
            messageId: oldSent.message.id,
            startedAt: "2026-10-01T00:00:01.000Z",
            finishedAt: "2026-10-01T00:00:02.000Z",
            durationMs: 1000,
            outcome: "sent",
            smtpCode: 250,
            smtpResponse: "250 Ok",
          });

          const recentFailed = await store2.enqueueMessage(
            buildSampleEnqueueInput({
              subject: "Recent failed",
              nowIso: "2026-11-23T00:00:00.000Z",
            }),
          );
          await store2.recordAttempt({
            messageId: recentFailed.message.id,
            startedAt: "2026-11-23T00:00:01.000Z",
            finishedAt: "2026-11-23T00:00:02.000Z",
            durationMs: 420,
            outcome: "permanent_error",
            smtpCode: 550,
            smtpResponse: "550 Rejected",
            error: "Rejected",
          });

          await store2.enqueueMessage(
            buildSampleEnqueueInput({
              subject: "Fresh trigger prune",
              nowIso: "2026-11-24T12:06:00.000Z",
              retentionDays: 30,
            }),
          );

          expect(await store2.getMessageDetail(oldSent.message.id)).toBeNull();
          const recentFailedDetail = await store2.getMessageDetail(
            recentFailed.message.id,
          );
          expect(recentFailedDetail?.status).toBe("failed");

          const retried = await store2.retryMessage(
            recentFailed.message.id,
            "2026-11-24T12:07:00.000Z",
          );
          expect(retried.kind).toBe("ok");
          if (retried.kind === "ok") {
            expect(retried.message.status).toBe("queued");
            expect(retried.message.failedAt).toBeNull();
            expect(retried.message.attempts).toHaveLength(1);
          }

          const conflict = await store2.retryMessage(
            recentFailed.message.id,
            "2026-11-24T12:07:01.000Z",
          );
          expect(conflict).toEqual({
            kind: "invalid_status",
            status: "queued",
          });
          expect(await store2.retryMessage("does-not-exist")).toEqual({
            kind: "not_found",
          });
        } finally {
          await store2.close();
        }
      } finally {
        await harness.cleanup();
      }
    });

    test("filters by status, clientId, tag, and literal substring search, and computes overview accurately", async () => {
      const harness = await createHarness();
      const store = await harness.factory.open();
      try {
        const m1 = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "alert-dashboard",
            subject: "Disk 100%_full on node-1",
            tag: "disk-alert",
            rfcMessageId: "<disk-1@sjer.red>",
            nowIso: "2026-11-24T11:00:00.000Z",
          }),
        );
        const m2 = await store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "temporal",
            subject: "Daily homelab audit",
            toHeader: "reports@sjer.red",
            tag: "daily-report",
            rfcMessageId: "<audit-2@sjer.red>",
            nowIso: "2026-11-24T11:30:00.000Z",
          }),
        );

        await store.claimNextDue("2026-11-24T11:00:01.000Z");
        await store.recordAttempt({
          messageId: m1.message.id,
          startedAt: "2026-11-24T11:00:01.000Z",
          finishedAt: "2026-11-24T11:00:02.000Z",
          durationMs: 120,
          outcome: "transient_error",
          nextAttemptAt: "2026-11-24T11:10:00.000Z",
          smtpCode: 451,
          error: "Try later",
        });

        expect(await store.nextDueTimestamp()).toBe("2026-11-24T11:10:00.000Z");

        await store.claimNextDue("2026-11-24T11:30:01.000Z");
        await store.recordAttempt({
          messageId: m1.message.id,
          startedAt: "2026-11-24T11:30:01.000Z",
          finishedAt: "2026-11-24T11:30:02.000Z",
          durationMs: 90,
          outcome: "sent",
          smtpCode: 250,
          smtpResponse: "250 2.0.0 Ok",
        });

        const activeList = await store.listMessages({ status: "active" });
        expect(activeList.total).toBe(1);
        expect(activeList.items[0]?.id).toBe(m2.message.id);

        // Literal `%_` must NOT act as SQL LIKE wildcards.
        const literalPercent = await store.listMessages({ q: "100%_full" });
        expect(literalPercent.total).toBe(1);
        expect(literalPercent.items[0]?.id).toBe(m1.message.id);

        const nonMatchWildcard = await store.listMessages({ q: "100%xfull" });
        expect(nonMatchWildcard.total).toBe(0);

        const searchByRfcId = await store.listMessages({
          q: "DISK-1@SJER.RED",
        });
        expect(searchByRfcId.total).toBe(1);
        expect(searchByRfcId.items[0]?.id).toBe(m1.message.id);

        const searchByTag = await store.listMessages({ tag: "daily-report" });
        expect(searchByTag.total).toBe(1);
        expect(searchByTag.items[0]?.id).toBe(m2.message.id);

        const overview = await store.getOverview(
          {
            enabled: true,
            upstreamHost: "smtp.fastmail.com",
            upstreamPort: 587,
            smtpListenerPort: 2525,
            smtpTlsCertExpiresAt: null,
            retentionDays: 30,
          },
          ["alert-dashboard", "temporal", "seerr"],
          "2026-11-24T12:00:00.000Z",
        );
        expect(overview.counts.all).toBe(2);
        expect(overview.counts.sent).toBe(1);
        expect(overview.counts.sent24h).toBe(1);
        expect(overview.counts.active).toBe(1);
        expect(overview.clients.map((c) => c.clientId)).toContain("seerr");
      } finally {
        await store.close();
        await harness.cleanup();
      }
    });
  });
}
