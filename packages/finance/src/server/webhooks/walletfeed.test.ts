import { createHmac } from "node:crypto";
import { createHandler } from "@shepherdjerred/finance/server.ts";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  parseWalletFeedPayload,
  verifyWalletFeedSignature,
} from "./walletfeed.ts";

const RAW_KEY = Buffer.from("walletfeed-test-signing-key-32bytes!", "utf8");
const WHSEC_SECRET = `whsec_${RAW_KEY.toString("base64")}`;

function signStandardWebhook(params: {
  readonly secret: string;
  readonly webhookId: string;
  readonly webhookTimestamp: string;
  readonly rawBody: string;
}): string {
  const keyBytes = params.secret.startsWith("whsec_")
    ? Buffer.from(params.secret.slice("whsec_".length), "base64")
    : Buffer.from(params.secret, "utf8");
  const digest = createHmac("sha256", keyBytes)
    .update(`${params.webhookId}.${params.webhookTimestamp}.${params.rawBody}`)
    .digest("base64");
  return `v1,${digest}`;
}

const IgnoredResponseSchema = z.object({
  accepted: z.boolean(),
  ignored: z.boolean(),
  eventType: z.string(),
});

const IngestedResponseSchema = z.object({
  accepted: z.boolean(),
  transactionId: z.string(),
});

describe("verifyWalletFeedSignature", () => {
  const nowMs = 1_766_800_000_000;
  const nowSec = String(Math.floor(nowMs / 1000));
  const rawBody = JSON.stringify({ id: "evt_1", type: "test" });

  test("accepts valid Standard Webhooks whsec_ signature", () => {
    const sig = signStandardWebhook({
      secret: WHSEC_SECRET,
      webhookId: "msg_123",
      webhookTimestamp: nowSec,
      rawBody,
    });
    expect(
      verifyWalletFeedSignature({
        secret: WHSEC_SECRET,
        rawBody,
        headers: {
          webhookId: "msg_123",
          webhookTimestamp: nowSec,
          webhookSignature: `v1,invalid== ${sig}`,
        },
        nowMs,
      }),
    ).toBe(true);
  });

  test("rejects invalid Standard Webhooks signature", () => {
    expect(
      verifyWalletFeedSignature({
        secret: WHSEC_SECRET,
        rawBody,
        headers: {
          webhookId: "msg_123",
          webhookTimestamp: nowSec,
          webhookSignature: "v1,bm90LWEtdmFsaWQtc2lnbmF0dXJl",
        },
        nowMs,
      }),
    ).toBe(false);
  });

  test("rejects stale Standard Webhooks timestamp outside +/-300s", () => {
    const staleSec = String(Math.floor(nowMs / 1000) - 301);
    const sig = signStandardWebhook({
      secret: WHSEC_SECRET,
      webhookId: "msg_123",
      webhookTimestamp: staleSec,
      rawBody,
    });
    expect(
      verifyWalletFeedSignature({
        secret: WHSEC_SECRET,
        rawBody,
        headers: {
          webhookId: "msg_123",
          webhookTimestamp: staleSec,
          webhookSignature: sig,
        },
        nowMs,
      }),
    ).toBe(false);
  });

  test("supports non-whsec_ UTF-8 secret with Standard Webhooks headers", () => {
    const plainSecret = "plain-utf8-webhook-secret";
    const sig = signStandardWebhook({
      secret: plainSecret,
      webhookId: "msg_456",
      webhookTimestamp: nowSec,
      rawBody,
    });
    expect(
      verifyWalletFeedSignature({
        secret: plainSecret,
        rawBody,
        headers: {
          webhookId: "msg_456",
          webhookTimestamp: nowSec,
          webhookSignature: sig,
        },
        nowMs,
      }),
    ).toBe(true);
  });
});

describe("parseWalletFeedPayload", () => {
  test("normalizes WalletFeed v2 transaction.created envelope", () => {
    const parsed = parseWalletFeedPayload({
      id: "evt_v2_100",
      type: "transaction.created",
      timestamp: "2026-12-29T18:00:00Z",
      data: {
        id: "tx_apple_42",
        account_id: "acct_apple_1",
        account_name: "Apple Cash",
        amount: -14.25,
        merchant: "Sweetgreen",
        category: "Restaurants",
        date: "2026-12-29",
        posted_date: null,
      },
    });
    expect(parsed).toEqual({
      kind: "transaction",
      event: {
        id: "tx_apple_42",
        merchant: "Sweetgreen",
        amount: -14.25,
        accountId: "Apple Cash",
        category: "Restaurants",
        occurredAt: "2026-12-29",
      },
    });
  });

  test("marks test and ping envelopes as ignored", () => {
    expect(
      parseWalletFeedPayload({
        id: "evt_test_1",
        type: "webhook.test",
        timestamp: "2026-12-29T18:00:00Z",
      }),
    ).toEqual({ kind: "ignored", eventType: "webhook.test" });

    expect(
      parseWalletFeedPayload({
        id: "evt_ping_1",
        type: "ping",
      }),
    ).toEqual({ kind: "ignored", eventType: "ping" });
  });
});

describe("POST /api/ingest/walletfeed with Standard Webhooks", () => {
  test("ingests signed WalletFeed v2 transaction.created event", async () => {
    const { handle } = createHandler({ walletFeedSecret: WHSEC_SECRET });
    const rawBody = JSON.stringify({
      id: "evt_wf_201",
      type: "transaction.created",
      timestamp: "2026-12-29T19:00:00Z",
      data: {
        id: "tx_wf_201",
        account_name: "Apple Card",
        amount: -9.5,
        merchant: "Stumptown Coffee",
        category: "Dining & Coffee",
        date: "2026-12-29",
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signStandardWebhook({
      secret: WHSEC_SECRET,
      webhookId: "msg_wf_201",
      webhookTimestamp: ts,
      rawBody,
    });

    const response = await handle(
      new Request("http://localhost/api/ingest/walletfeed", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": "msg_wf_201",
          "webhook-timestamp": ts,
          "webhook-signature": sig,
        },
        body: rawBody,
      }),
    );

    expect(response.status).toBe(202);
    const body = IngestedResponseSchema.parse(await response.json());
    expect(body.accepted).toBe(true);
    expect(body.transactionId).toBe("WF-tx_wf_201");
  });

  test("returns 200 accepted/ignored for signed WalletFeed v2 test and ping events", async () => {
    const { handle } = createHandler({ walletFeedSecret: WHSEC_SECRET });
    const ts = String(Math.floor(Date.now() / 1000));

    for (const eventType of ["test", "ping", "webhook.test"]) {
      const rawBody = JSON.stringify({
        id: `evt_${eventType}`,
        type: eventType,
        timestamp: "2026-12-29T19:00:00Z",
      });
      const sig = signStandardWebhook({
        secret: WHSEC_SECRET,
        webhookId: `msg_${eventType}`,
        webhookTimestamp: ts,
        rawBody,
      });

      const response = await handle(
        new Request("http://localhost/api/ingest/walletfeed", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "webhook-id": `msg_${eventType}`,
            "webhook-timestamp": ts,
            "webhook-signature": sig,
          },
          body: rawBody,
        }),
      );

      expect(response.status).toBe(200);
      const body = IgnoredResponseSchema.parse(await response.json());
      expect(body).toEqual({
        accepted: true,
        ignored: true,
        eventType,
      });
    }
  });

  test("rejects stale timestamp with 401", async () => {
    const { handle } = createHandler({ walletFeedSecret: WHSEC_SECRET });
    const rawBody = JSON.stringify({ id: "evt_stale", type: "test" });
    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const sig = signStandardWebhook({
      secret: WHSEC_SECRET,
      webhookId: "msg_stale",
      webhookTimestamp: staleTs,
      rawBody,
    });

    const response = await handle(
      new Request("http://localhost/api/ingest/walletfeed", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": "msg_stale",
          "webhook-timestamp": staleTs,
          "webhook-signature": sig,
        },
        body: rawBody,
      }),
    );

    expect(response.status).toBe(401);
  });
});
