import { describe, expect, test } from "vitest";
import {
  computeStableMessageKey,
  MAX_EXCERPT_BYTES,
  parseRawEmail,
  truncateUtf8Excerpt,
} from "./parse-email.ts";

describe("computeStableMessageKey", () => {
  test("enforces precedence X-GM-MSGID > rfcMessageId > contentSha256", () => {
    expect(
      computeStableMessageKey({
        gmailMessageId: "1791234567890",
        rfcMessageId: "<abc@example.com>",
        contentSha256: "deadbeef",
      }),
    ).toBe("gm:1791234567890");

    expect(
      computeStableMessageKey({
        gmailMessageId: null,
        rfcMessageId: "<ABC@Example.COM>",
        contentSha256: "deadbeef",
      }),
    ).toBe("rfc:abc@example.com");

    expect(
      computeStableMessageKey({
        gmailMessageId: null,
        rfcMessageId: null,
        contentSha256: "DEADBEEF",
      }),
    ).toBe("sha256:deadbeef");
  });
});

describe("parseRawEmail", () => {
  test("extracts all spam-signal headers and multipart plain-text body", () => {
    const raw = [
      "From: Billing Alerts <alerts@bank.example>",
      "To: root@sjer.red, archive@sjer.red",
      "Reply-To: support@bank.example",
      "Return-Path: <bounce-123@mailer.bank.example>",
      "Delivered-To: root@sjer.red",
      "Message-ID: <stmt-2026-12@bank.example>",
      "In-Reply-To: <prev-1@bank.example>",
      "References: <root-0@bank.example> <prev-1@bank.example>",
      "Date: Sat, 26 Dec 2026 14:30:00 +0000",
      "Subject: Monthly Statement Ready",
      "Authentication-Results: mx.fastmail.com;",
      " spf=pass smtp.mailfrom=mailer.bank.example;",
      " dkim=pass header.d=bank.example; dmarc=pass",
      "List-Unsubscribe: <mailto:unsub@bank.example>, <https://bank.example/unsub>",
      "List-Id: <statements.bank.example>",
      "X-Spam-Score: 0.4",
      "X-Spam-Status: No, score=0.4 required=5.0",
      'Content-Type: multipart/alternative; boundary="bnd-42"',
      "",
      "--bnd-42",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Your December statement for $124.56 is ready to view.",
      "--bnd-42",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>Your December statement for <b>$124.56</b> is ready.</p>",
      "--bnd-42--",
    ].join("\r\n");

    const parsed = parseRawEmail(new TextEncoder().encode(raw));

    expect(parsed.stableKey).toBe("rfc:stmt-2026-12@bank.example");
    expect(parsed.subject).toBe("Monthly Statement Ready");
    expect(parsed.fromAddress).toBe("Billing Alerts <alerts@bank.example>");
    expect(parsed.toAddresses).toEqual(["root@sjer.red", "archive@sjer.red"]);
    expect(parsed.replyTo).toBe("support@bank.example");
    expect(parsed.returnPath).toBe("<bounce-123@mailer.bank.example>");
    expect(parsed.deliveredTo).toBe("root@sjer.red");
    expect(parsed.inReplyTo).toBe("<prev-1@bank.example>");
    expect(parsed.referencesHeader).toBe(
      "<root-0@bank.example> <prev-1@bank.example>",
    );
    expect(parsed.authenticationResults).toContain("spf=pass");
    expect(parsed.authenticationResults).toContain("dkim=pass");
    expect(parsed.authenticationResults).toContain("dmarc=pass");
    expect(parsed.listUnsubscribe).toBe(
      "<mailto:unsub@bank.example>, <https://bank.example/unsub>",
    );
    expect(parsed.listId).toBe("<statements.bank.example>");
    expect(parsed.xSpamHeaders).toEqual({
      "x-spam-score": ["0.4"],
      "x-spam-status": ["No, score=0.4 required=5.0"],
    });
    expect(parsed.excerptText).toBe(
      "Your December statement for $124.56 is ready to view.",
    );
    expect(parsed.contentSha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  test("bounds plain-text excerpt to <= 4 KB without splitting UTF-8 characters", () => {
    const body = "Receipt line item 💳 ".repeat(400);
    const raw = [
      "From: shop@example.com",
      "To: root@sjer.red",
      "Subject: Big Receipt",
      "Content-Type: text/plain; charset=utf-8",
      "",
      body,
    ].join("\r\n");

    const parsed = parseRawEmail(new TextEncoder().encode(raw));
    const byteLength = new TextEncoder().encode(parsed.excerptText).byteLength;

    expect(byteLength).toBeGreaterThan(2048);
    expect(byteLength).toBeLessThanOrEqual(MAX_EXCERPT_BYTES);
    expect(parsed.excerptText).not.toContain("\u{FFFD}");
  });

  test("truncateUtf8Excerpt respects custom byte limits cleanly", () => {
    const truncated = truncateUtf8Excerpt("hello 🌍🌍🌍 world", 10);
    expect(new TextEncoder().encode(truncated).byteLength).toBeLessThanOrEqual(
      10,
    );
    expect(truncated).not.toContain("\u{FFFD}");
  });
});
