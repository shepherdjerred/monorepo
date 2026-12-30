import { describe, expect, it } from "vitest";
import { createInMemoryManualLinkRepository } from "./db.ts";

describe("createInMemoryManualLinkRepository audit log & cursor pagination", () => {
  it("records created, updated, and deleted audit events and skips no-op deletes", async () => {
    const repo = createInMemoryManualLinkRepository();

    await repo.upsert(
      { short: "docs", targetUrl: "https://wiki.sjer.red/" },
      "jerred@sjer.red",
    );
    await repo.upsert(
      { short: "docs", targetUrl: "https://wiki.sjer.red/new" },
      "alice@sjer.red",
    );
    expect(await repo.delete("missing", "alice@sjer.red")).toBe(false);
    expect(await repo.delete("docs", "bob@sjer.red")).toBe(true);

    const page = await repo.listAudit({ short: "docs", limit: 10 });
    expect(page.nextCursor).toBeNull();
    expect(page.events).toHaveLength(3);
    expect(page.events.map((e) => e.action)).toEqual([
      "deleted",
      "updated",
      "created",
    ]);
    expect(page.events[0]).toMatchObject({
      short: "docs",
      action: "deleted",
      actor: "bob@sjer.red",
      previousTargetUrl: "https://wiki.sjer.red/new",
      targetUrl: null,
    });
    expect(page.events[1]).toMatchObject({
      short: "docs",
      action: "updated",
      actor: "alice@sjer.red",
      previousTargetUrl: "https://wiki.sjer.red/",
      targetUrl: "https://wiki.sjer.red/new",
    });
    expect(page.events[2]).toMatchObject({
      short: "docs",
      action: "created",
      actor: "jerred@sjer.red",
      previousTargetUrl: null,
      targetUrl: "https://wiki.sjer.red/",
    });
  });

  it("keeps cursor pagination boundaries stable under interleaved writes", async () => {
    const repo = createInMemoryManualLinkRepository();

    for (let index = 1; index <= 5; index += 1) {
      await repo.upsert(
        {
          short: `link-${String(index)}`,
          targetUrl: `https://example.com/${String(index)}`,
        },
        "jerred@sjer.red",
      );
    }

    const page1 = await repo.listAudit({ limit: 2 });
    expect(page1.events.map((e) => e.id)).toEqual([5, 4]);
    expect(page1.nextCursor).toBe(4);

    // Interleave newer writes before fetching page 2.
    await repo.upsert(
      { short: "link-6", targetUrl: "https://example.com/6" },
      "jerred@sjer.red",
    );
    await repo.delete("link-1", "jerred@sjer.red");

    const page2 = await repo.listAudit({
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.events.map((e) => e.id)).toEqual([3, 2]);
    expect(page2.nextCursor).toBe(2);

    const page3 = await repo.listAudit({
      limit: 2,
      cursor: page2.nextCursor ?? undefined,
    });
    expect(page3.events.map((e) => e.id)).toEqual([1]);
    expect(page3.nextCursor).toBeNull();

    const walkedIds = [...page1.events, ...page2.events, ...page3.events].map(
      (e) => e.id,
    );
    expect(walkedIds).toEqual([5, 4, 3, 2, 1]);
  });

  it("filters cursor pagination by normalized short slug", async () => {
    const repo = createInMemoryManualLinkRepository();

    await repo.upsert(
      { short: "alpha", targetUrl: "https://example.com/a1" },
      "u1",
    );
    await repo.upsert(
      { short: "beta", targetUrl: "https://example.com/b1" },
      "u1",
    );
    await repo.upsert(
      { short: "alpha", targetUrl: "https://example.com/a2" },
      "u2",
    );
    await repo.upsert(
      { short: "alpha", targetUrl: "https://example.com/a3" },
      "u3",
    );

    const page1 = await repo.listAudit({ short: "ALPHA", limit: 2 });
    expect(page1.events.map((e) => e.targetUrl)).toEqual([
      "https://example.com/a3",
      "https://example.com/a2",
    ]);
    expect(page1.nextCursor).toBe(3);

    const page2 = await repo.listAudit({
      short: "alpha",
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.events.map((e) => e.targetUrl)).toEqual([
      "https://example.com/a1",
    ]);
    expect(page2.nextCursor).toBeNull();
  });
});
