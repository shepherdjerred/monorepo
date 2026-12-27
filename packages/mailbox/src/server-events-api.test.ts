import { describe, expect, test } from "vitest";
import { createMailboxTestFixture } from "./server-test-helpers.ts";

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
