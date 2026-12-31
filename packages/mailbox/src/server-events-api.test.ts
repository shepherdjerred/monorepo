import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createMailboxTestFixture } from "./server-test-helpers.ts";
import { MAX_EVENTS_PAGE_BYTES } from "./server/events-page.ts";

const EventsPageSchema = z.object({
  nextCursor: z.number(),
  hasMore: z.boolean(),
  events: z.array(
    z.object({
      eventSeq: z.number(),
      excerptText: z.string(),
      financeRelevant: z.boolean(),
      rawBody: z.string().optional(),
    }),
  ),
});

async function setupEventsFixture() {
  const fixture = await createMailboxTestFixture([
    {
      uid: 101,
      raw: [
        "From: receipts@costco.com",
        "To: root@sjer.red",
        "Message-ID: <costco-1@costco.com>",
        "Subject: Your Costco Warehouse Receipt",
        "Date: Sat, 26 Dec 2026 12:00:00 +0000",
        "",
        "Total: $184.20",
      ].join("\r\n"),
    },
    {
      uid: 102,
      raw: [
        "From: news@example.com",
        "To: root@sjer.red",
        "Message-ID: <news-1@example.com>",
        "Subject: Weekly Tech Digest",
        "Date: Sat, 26 Dec 2026 12:05:00 +0000",
        "",
        "Top articles this week.",
      ].join("\r\n"),
    },
    {
      uid: 103,
      raw: [
        "From: billing@small-gym.example",
        "To: root@sjer.red",
        "Message-ID: <gym-1@small-gym.example>",
        "Subject: Monthly Membership Invoice #442",
        "Date: Sat, 26 Dec 2026 12:10:00 +0000",
        "",
        "Amount due: $55.00",
      ].join("\r\n"),
    },
  ]);

  return {
    handle: fixture.handle,
    tokenStore: fixture.tokenStore,
    insertedIds: fixture.insertedMessages.map((m) => m.id),
  };
}

const receiptWithDmarc = (result: string) =>
  [
    `Authentication-Results: mx.example.com; spf=pass; dmarc=${result} header.from=usaa.com`,
    "From: statements@usaa.com",
    `Message-ID: <${result}@usaa.com>`,
    "Subject: Your statement",
    "",
    "Total: $100.00",
  ].join("\r\n");

describe("GET /api/v1/events JSON cursor polling seam", () => {
  test("rejects missing, invalid, or revoked bearer tokens with 401", async () => {
    const { handle, tokenStore } = await setupEventsFixture();

    const missing = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0"),
    );
    expect(missing.status).toBe(401);

    const wrong = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0", {
        headers: { authorization: "Bearer bad-token" },
      }),
    );
    expect(wrong.status).toBe(401);

    tokenStore.revokeByPlaintextToken("finance-ro-token");
    const revoked = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    expect(revoked.status).toBe(401);
  });

  test("returns paginated events with financeRelevant tagging and cursor advancement", async () => {
    const { handle, insertedIds } = await setupEventsFixture();

    const page1Res = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0&limit=2", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    expect(page1Res.status).toBe(200);
    expect(await page1Res.json()).toMatchObject({
      previousCursor: 0,
      nextCursor: 2,
      hasMore: true,
      events: [
        {
          eventSeq: 1,
          messageId: insertedIds[0],
          subject: "Your Costco Warehouse Receipt",
          sender: "receipts@costco.com",
          excerptText: "Total: $184.20",
          financeRelevant: true,
        },
        {
          eventSeq: 2,
          messageId: insertedIds[1],
          subject: "Weekly Tech Digest",
          sender: "news@example.com",
          excerptText: "Top articles this week.",
          financeRelevant: false,
        },
      ],
    });

    const page2Res = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=2&limit=2", {
        headers: { authorization: "Bearer antispam-rw-token" },
      }),
    );
    expect(page2Res.status).toBe(200);
    expect(await page2Res.json()).toMatchObject({
      previousCursor: 2,
      nextCursor: 3,
      hasMore: false,
      events: [
        {
          eventSeq: 3,
          messageId: insertedIds[2],
          subject: "Monthly Membership Invoice #442",
          sender: "billing@small-gym.example",
          excerptText: "Amount due: $55.00",
          financeRelevant: true,
        },
      ],
    });

    const page3Res = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=3&limit=10", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    expect(page3Res.status).toBe(200);
    expect(await page3Res.json()).toEqual({
      previousCursor: 3,
      nextCursor: 3,
      hasMore: false,
      events: [],
    });
  });

  test("returns the full text of finance mail only", async () => {
    const lines = Array.from(
      { length: 400 },
      (_, index) => `${String(index)} Example item $${String(index)}.99`,
    );
    const email = (from: string, subject: string) =>
      [
        `From: ${from}`,
        `Message-ID: <${subject}@example.com>`,
        `Subject: ${subject}`,
        "",
        ...lines,
      ].join("\r\n");
    const { handle } = await createMailboxTestFixture([
      { uid: 1, raw: email("auto-confirm@amazon.com", "Ordered") },
      { uid: 2, raw: email("friend@example.com", "Hello") },
    ]);

    const response = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    const page = EventsPageSchema.parse(await response.json());
    expect(page.events[0]?.excerptText).not.toContain("399 Example item");
    expect(page.events[0]?.rawBody).toBe(lines.join("\n"));
    expect(page.events[1]).not.toHaveProperty("rawBody");
  });

  test("does not call mail finance mail when its sender failed DMARC", async () => {
    const { handle } = await createMailboxTestFixture(
      ["pass", "none", "fail"].map((result, uid) => ({
        uid: uid + 1,
        raw: receiptWithDmarc(result),
      })),
    );
    const response = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    const page = EventsPageSchema.parse(await response.json());
    expect(page.events.map((event) => event.financeRelevant)).toEqual([
      true,
      true,
      false,
    ]);
  });

  test("ends a page before it outgrows Finance's request limit", async () => {
    // Quotes double in JSON: the largest body the cap allows.
    const body = '"'.repeat(300 * 1024);
    const { handle } = await createMailboxTestFixture(
      [1, 2, 3].map((uid) => ({
        uid,
        raw: `From: a@chase.com\r\nMessage-ID: <${String(uid)}@chase.com>\r\nSubject: Statement\r\n\r\n${body}`,
      })),
    );
    let sinceSeq = 0;
    let hasMore = true;
    const seen: number[] = [];
    while (hasMore) {
      const response = await handle(
        new Request(
          `http://localhost/api/v1/events?sinceSeq=${String(sinceSeq)}`,
          { headers: { authorization: "Bearer finance-ro-token" } },
        ),
      );
      const text = await response.text();
      expect(text.length).toBeLessThan(MAX_EVENTS_PAGE_BYTES + 1024);
      const page = EventsPageSchema.parse(JSON.parse(text));
      expect(page.nextCursor).toBeGreaterThan(sinceSeq);
      seen.push(...page.events.map((event) => event.eventSeq));
      sinceSeq = page.nextCursor;
      hasMore = page.hasMore;
    }
    expect(seen).toEqual([1, 2, 3]);
  });

  test("rejects malformed sinceSeq or limit=0 with 400", async () => {
    const { handle } = await setupEventsFixture();

    const badSeq = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=-1", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    expect(badSeq.status).toBe(400);

    const zeroLimit = await handle(
      new Request("http://localhost/api/v1/events?sinceSeq=0&limit=0", {
        headers: { authorization: "Bearer finance-ro-token" },
      }),
    );
    expect(zeroLimit.status).toBe(400);
  });
});
