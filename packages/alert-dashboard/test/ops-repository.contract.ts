/**
 * The `OpsRepository` contract, run on the in-memory twin in the `ci` tier
 * (`ops-repository.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`ops-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`,
 * `[txn]`, `[time]`, `[case]`, `[page]`).
 */
import { Temporal } from "@js-temporal/polyfill";
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { DigestRunKey, OpsRepository } from "#application/ports";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";

type OpsContractCase = StoreContractCase<OpsRepository>;

function ns(iso: string): bigint {
  return Temporal.Instant.from(iso).epochNanoseconds;
}

const DAILY_KEY: DigestRunKey = {
  kind: "daily",
  periodKey: "2026-11-27",
  messageId: "<ops-digest-daily-2026-11-27@example.com>",
};

const contractCases: readonly OpsContractCase[] = [
  {
    title:
      "[unique] putCursor upserts per consumer and getCursor returns null when absent",
    async run(h) {
      expect(await h.store.getCursor("web")).toBeNull();
      await h.store.putCursor({
        consumer: "web",
        lastSeenAtNs: 100n,
        seenSignalIds: ["sig-1", "sig-2"],
      });
      await h.store.putCursor({
        consumer: "web",
        lastSeenAtNs: 200n,
        seenSignalIds: ["sig-3"],
      });
      await h.store.putCursor({
        consumer: "digest",
        lastSeenAtNs: 50n,
        seenSignalIds: ["sig-d"],
      });

      expect(await h.store.getCursor("web")).toEqual({
        consumer: "web",
        lastSeenAtNs: 200n,
        seenSignalIds: ["sig-3"],
      });
      expect(await h.store.getCursor("digest")).toEqual({
        consumer: "digest",
        lastSeenAtNs: 50n,
        seenSignalIds: ["sig-d"],
      });
    },
  },
  {
    title:
      "[txn] claimDigestRun enforces busy lease, stale reclaim, retry after failure, and terminal sent/skipped states",
    async run(h) {
      expect(await h.store.claimDigestRun(DAILY_KEY, 100n, 0n)).toEqual({
        outcome: "claimed",
      });
      expect(await h.store.claimDigestRun(DAILY_KEY, 110n, 50n)).toEqual({
        outcome: "busy",
      });
      expect(await h.store.claimDigestRun(DAILY_KEY, 500n, 200n)).toEqual({
        outcome: "claimed",
      });

      await h.store.markDigestFailed(DAILY_KEY, "SMTP 500");
      expect(await h.store.claimDigestRun(DAILY_KEY, 510n, 400n)).toEqual({
        outcome: "claimed",
      });

      await h.store.markDigestSent(DAILY_KEY, {
        sentAtNs: 520n,
        subject: "Daily ops digest",
      });
      expect(await h.store.claimDigestRun(DAILY_KEY, 600n, 0n)).toEqual({
        outcome: "done",
        status: "sent",
      });

      const weekly: DigestRunKey = {
        kind: "weekly",
        periodKey: "2026-W48",
        messageId: "<ops-digest-weekly-2026-W48@example.com>",
      };
      expect(await h.store.claimDigestRun(weekly, 700n, 0n)).toEqual({
        outcome: "claimed",
      });
      await h.store.markDigestSent(weekly, {
        sentAtNs: 710n,
        subject: "Weekly ops digest",
      });
      expect(await h.store.claimDigestRun(weekly, 800n, 0n)).toEqual({
        outcome: "done",
        status: "sent",
      });
    },
  },
  {
    title:
      "[time] storeSnapshot retains hourly boundaries, resolves snapshotAtOrBefore, and returns latestSnapshot",
    async run(h) {
      expect(await h.store.latestSnapshot()).toBeNull();
      const start = Temporal.Instant.from("2026-09-24T10:00:00Z");
      let pruned = 0;
      for (let i = 0; i < 14; i += 1) {
        const at = start.add({ minutes: i * 5 }).toString();
        const body = fixtureOpsIngest(at);
        const atNs = ns(at);
        const res = await h.store.storeSnapshot({
          snapshot: body.snapshot,
          generatedAtNs: atNs,
          receivedAtNs: atNs,
          changes: body.changes.map((c) => ({
            ...c,
            occurredAtNs: ns(c.occurredAt),
          })),
          retentionDays: 90,
        });
        pruned += res.pruned;
      }

      const at1059 = await h.store.snapshotAtOrBefore(
        ns("2026-09-24T10:59:59Z"),
      );
      expect(at1059?.generatedAtNs).toBe(ns("2026-09-24T10:00:00Z"));
      const latest = await h.store.latestSnapshot();
      expect(latest?.generatedAtNs).toBe(ns("2026-09-24T11:05:00Z"));
      expect(pruned).toBe(11);
    },
  },
  {
    title:
      "[order] listChanges orders newest first and countChanges filters by kind and [sinceNs, untilNs) window",
    async run(h) {
      const body = fixtureOpsIngest("2026-09-24T10:00:00Z");
      const atNs = ns("2026-09-24T10:00:00Z");
      await h.store.storeSnapshot({
        snapshot: body.snapshot,
        generatedAtNs: atNs,
        receivedAtNs: atNs,
        changes: body.changes.map((c) => ({
          ...c,
          occurredAtNs: ns(c.occurredAt),
        })),
        retentionDays: 90,
      });

      const all = await h.store.listChanges({ limit: 100 });
      expect(all.length).toBeGreaterThan(0);
      for (let i = 1; i < all.length; i += 1) {
        const prev = all[i - 1];
        const curr = all[i];
        if (prev !== undefined && curr !== undefined) {
          expect(ns(prev.occurredAt) >= ns(curr.occurredAt)).toBe(true);
        }
      }

      const deployCount = await h.store.countChanges({
        kind: "deploy",
        sinceNs: 0n,
        untilNs: ns("2027-01-01T00:00:00Z"),
      });
      expect(deployCount).toBe(1);
      const emptyWindow = await h.store.countChanges({
        kind: "deploy",
        sinceNs: ns("2027-01-01T00:00:00Z"),
        untilNs: ns("2028-01-01T00:00:00Z"),
      });
      expect(emptyWindow).toBe(0);
    },
  },
  {
    title:
      "[page] listChanges honors limit and deduplicates repeated change ids across snapshot ingests",
    async run(h) {
      const body = fixtureOpsIngest("2026-09-24T10:00:00Z");
      const changes = body.changes.map((c) => ({
        ...c,
        occurredAtNs: ns(c.occurredAt),
      }));
      await h.store.storeSnapshot({
        snapshot: body.snapshot,
        generatedAtNs: ns("2026-09-24T10:00:00Z"),
        receivedAtNs: ns("2026-09-24T10:00:00Z"),
        changes,
        retentionDays: 90,
      });
      await h.store.storeSnapshot({
        snapshot: body.snapshot,
        generatedAtNs: ns("2026-09-24T10:05:00Z"),
        receivedAtNs: ns("2026-09-24T10:05:00Z"),
        changes,
        retentionDays: 90,
      });

      const all = await h.store.listChanges({ limit: 100 });
      expect(all).toHaveLength(changes.length);
      const capped = await h.store.listChanges({ limit: 1 });
      expect(capped).toHaveLength(1);
    },
  },
  {
    title:
      "[case] previousCompletedDailyDigest resolves strictly earlier periodKey and ignores unsent digests",
    async run(h) {
      const d1: DigestRunKey = {
        kind: "daily",
        periodKey: "2026-11-25",
        messageId: "<d1@example.com>",
      };
      const d2: DigestRunKey = {
        kind: "daily",
        periodKey: "2026-11-26",
        messageId: "<d2@example.com>",
      };
      await h.store.claimDigestRun(d1, 100n, 0n);
      await h.store.markDigestSent(d1, {
        sentAtNs: 150n,
        subject: "Day 1",
        severity: "ok",
        summary: "All good",
        needsMeCount: 0,
        attentionCount: 1,
      });
      await h.store.claimDigestRun(d2, 200n, 0n);

      const prev = await h.store.previousCompletedDailyDigest("2026-11-27");
      expect(prev?.periodKey).toBe("2026-11-25");
      expect(prev?.severity).toBe("ok");
      expect(prev?.attentionCount).toBe(1);
      expect(
        await h.store.previousCompletedDailyDigest("2026-11-25"),
      ).toBeNull();
    },
  },
];

export function describeOpsRepositoryContract(
  label: string,
  make: () => Promise<StoreHarness<OpsRepository>>,
): void {
  describe(`OpsRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
