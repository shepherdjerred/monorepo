/**
 * The `ManualLinkRepository` contract, run on the in-memory twin in the `ci`
 * tier (`manual-link-repository.memory.contract.test.ts`) and on PostgreSQL in
 * the `extended` tier
 * (`manual-link-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[case]`, `[order]`,
 * `[txn]`, `[page]`, `[time]`).
 */
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { ManualLinkRepository } from "#infrastructure/db.ts";

type ManualLinkHarness = StoreHarness<ManualLinkRepository>;

const contractCases: readonly StoreContractCase<ManualLinkRepository>[] = [
  {
    title:
      "[unique] seedIfMissing inserts new slugs without overwriting existing ones and skips duplicates",
    async run(h) {
      expect(await h.store.ping()).toBe(true);
      expect(await h.store.seedIfMissing([])).toBe(0);

      const inserted = await h.store.seedIfMissing([
        {
          short: "docs",
          targetUrl: "https://wiki.sjer.red/",
          createdBy: "seed",
        },
        {
          short: "grafana",
          targetUrl: "https://grafana.sjer.red/",
          createdBy: "seed",
        },
      ]);
      expect(inserted).toBe(2);

      const second = await h.store.seedIfMissing([
        {
          short: "DOCS",
          targetUrl: "https://overwrite.example.com/",
          createdBy: "seed-2",
        },
        {
          short: "tracker",
          targetUrl: "https://tracker.sjer.red/",
          createdBy: "seed-2",
        },
      ]);
      expect(second).toBe(1);

      const docs = await h.store.findByShort("docs");
      expect(docs?.targetUrl).toBe("https://wiki.sjer.red/");
      expect(docs?.createdBy).toBe("seed");

      const tracker = await h.store.findByShort("tracker");
      expect(tracker?.targetUrl).toBe("https://tracker.sjer.red/");
      expect(tracker?.createdBy).toBe("seed-2");
    },
  },
  {
    title:
      "[case] short slugs normalize case-insensitively and trim whitespace across all operations",
    async run(h) {
      const created = await h.store.upsert(
        {
          short: "  My-Docs  ",
          targetUrl: "https://wiki.sjer.red/a",
        },
        "alice",
      );
      expect(created.short).toBe("my-docs");

      const found = await h.store.findByShort("MY-DOCS");
      expect(found?.targetUrl).toBe("https://wiki.sjer.red/a");
      expect(await h.store.findByShort("missing-slug")).toBeNull();

      await h.store.recordClick("  My-Docs ");
      const afterClick = await h.store.findByShort("my-docs");
      expect(afterClick?.clicks).toBe(1);

      const audit = await h.store.listAudit({ short: "MY-DOCS" });
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.short).toBe("my-docs");

      expect(await h.store.delete("  MY-DOCS  ", "bob")).toBe(true);
      expect(await h.store.findByShort("my-docs")).toBeNull();
    },
  },
  {
    title:
      "[order] list returns links sorted by short ascending and listAudit returns newest events first",
    async run(h) {
      await h.store.upsert(
        { short: "zeta", targetUrl: "https://z.example.com/" },
        "alice",
      );
      await h.store.upsert(
        { short: "alpha", targetUrl: "https://a.example.com/" },
        "alice",
      );
      await h.store.upsert(
        { short: "mid", targetUrl: "https://m.example.com/" },
        "alice",
      );

      const links = await h.store.list();
      expect(links.map((item) => item.short)).toEqual(["alpha", "mid", "zeta"]);

      const audit = await h.store.listAudit();
      expect(audit.events.map((event) => event.short)).toEqual([
        "mid",
        "alpha",
        "zeta",
      ]);
      expect(audit.nextCursor).toBeNull();
    },
  },
  {
    title:
      "[txn] upsert and delete atomically record create, update, and delete audit events without mutating on missing delete",
    async run(h) {
      const created = await h.store.upsert(
        { short: "status", targetUrl: "https://status.example.com/v1" },
        "alice",
      );
      expect(created.clicks).toBe(0);
      expect(created.lastClickedAt).toBeNull();

      await h.store.recordClick("status");
      const updated = await h.store.upsert(
        { short: "status", targetUrl: "https://status.example.com/v2" },
        "bob",
      );
      expect(updated.targetUrl).toBe("https://status.example.com/v2");
      expect(updated.createdBy).toBe("bob");
      expect(updated.clicks).toBe(1);

      expect(await h.store.delete("nonexistent", "charlie")).toBe(false);
      expect(await h.store.delete("status", "charlie")).toBe(true);
      expect(await h.store.delete("status", "charlie")).toBe(false);

      const audit = await h.store.listAudit({ short: "status" });
      expect(audit.events.map((event) => event.action)).toEqual([
        "deleted",
        "updated",
        "created",
      ]);
      expect(audit.events[0]).toMatchObject({
        actor: "charlie",
        previousTargetUrl: "https://status.example.com/v2",
        targetUrl: null,
      });
      expect(audit.events[1]).toMatchObject({
        actor: "bob",
        previousTargetUrl: "https://status.example.com/v1",
        targetUrl: "https://status.example.com/v2",
      });
      expect(audit.events[2]).toMatchObject({
        actor: "alice",
        previousTargetUrl: null,
        targetUrl: "https://status.example.com/v1",
      });
    },
  },
  {
    title:
      "[page] listAudit paginates deterministically with cursor, limit, and short filter",
    async run(h) {
      await h.store.upsert(
        { short: "a", targetUrl: "https://a.example.com/1" },
        "alice",
      );
      await h.store.upsert(
        { short: "b", targetUrl: "https://b.example.com/1" },
        "alice",
      );
      await h.store.upsert(
        { short: "a", targetUrl: "https://a.example.com/2" },
        "bob",
      );
      await h.store.upsert(
        { short: "b", targetUrl: "https://b.example.com/2" },
        "bob",
      );

      const page1 = await h.store.listAudit({ limit: 2 });
      expect(page1.events).toHaveLength(2);
      expect(
        page1.events.map((event) => `${event.short}:${event.action}`),
      ).toEqual(["b:updated", "a:updated"]);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await h.store.listAudit({
        limit: 2,
        cursor: page1.nextCursor ?? undefined,
      });
      expect(page2.events).toHaveLength(2);
      expect(
        page2.events.map((event) => `${event.short}:${event.action}`),
      ).toEqual(["b:created", "a:created"]);
      expect(page2.nextCursor).toBeNull();

      const onlyA = await h.store.listAudit({ short: "a", limit: 1 });
      expect(onlyA.events).toHaveLength(1);
      expect(onlyA.events[0]?.action).toBe("updated");
      expect(onlyA.nextCursor).not.toBeNull();

      const onlyAPage2 = await h.store.listAudit({
        short: "a",
        limit: 1,
        cursor: onlyA.nextCursor ?? undefined,
      });
      expect(onlyAPage2.events).toHaveLength(1);
      expect(onlyAPage2.events[0]?.action).toBe("created");
      expect(onlyAPage2.nextCursor).toBeNull();
    },
  },
  {
    title:
      "[time] recordClick increments clicks and records lastClickedAt while ignoring missing slugs",
    async run(h) {
      await h.store.recordClick("missing");
      expect(await h.store.findByShort("missing")).toBeNull();

      const before = await h.store.upsert(
        { short: "metrics", targetUrl: "https://metrics.example.com/" },
        "alice",
      );
      expect(before.clicks).toBe(0);
      expect(before.lastClickedAt).toBeNull();
      expect(before.createdAt).toBeInstanceOf(Date);
      expect(before.updatedAt).toBeInstanceOf(Date);

      await h.store.recordClick("metrics");
      await h.store.recordClick("metrics");

      const after = await h.store.findByShort("metrics");
      expect(after?.clicks).toBe(2);
      expect(after?.lastClickedAt).toBeInstanceOf(Date);
    },
  },
];

export function describeManualLinkRepositoryContract(
  label: string,
  make: () => Promise<ManualLinkHarness>,
): void {
  describe(`ManualLinkRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
