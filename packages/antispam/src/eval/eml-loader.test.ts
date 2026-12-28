import { describe, expect, test } from "vitest";
import { parseXSpamScore } from "@shepherdjerred/antispam/engine/header-utils.ts";
import { detectUnicodeObfuscation } from "@shepherdjerred/antispam/engine/unicode-detector.ts";
import {
  computeEvalMetrics,
  EXCERPT_MAX_CHARS,
  parseRawEmlToIncomingEmail,
} from "./eml-loader.ts";
import { decodeRfc2047HeaderValue } from "./eml-mime.ts";

const ENCODER = new TextEncoder();

function toBytes(text: string): Uint8Array {
  return ENCODER.encode(text);
}

describe("parseRawEmlToIncomingEmail", () => {
  test("parses folded RFC 5322 headers, auth results, and X-Spam-* headers", () => {
    const eml = [
      'From: "Synthetic Sender" <sender@example.org>',
      'To: "Recipient One" <contact@sjer.red>, second@example.com',
      "X-Delivered-To: contact@sjer.red",
      "Reply-To: replies@other.example",
      "Return-Path: <bounce@mailer.example.org>",
      "Subject: Quarterly synthetic report",
      " with folded continuation line",
      "Date: Tue, 10 Mar 2026 14:30:00 +0000",
      "Message-ID: <msg-001@example.org>",
      "In-Reply-To: <parent-000@example.org>",
      "References: <root-000@example.org> <parent-000@example.org>",
      "Authentication-Results: mx.example.net;",
      " spf=pass smtp.mailfrom=bounce@mailer.example.org;",
      " dkim=pass header.d=example.org; dmarc=pass",
      "List-Unsubscribe: <mailto:unsub@example.org>",
      "List-Id: <news.example.org>",
      "X-Spam-Score: 4.5",
      "X-Spam-Status: No, score=4.5 required=5.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hello from a synthetic plain-text test email.",
    ].join("\r\n");

    const parsed = parseRawEmlToIncomingEmail(toBytes(eml), {
      id: "eml-1",
      accountId: "acct-1",
      folderPath: "INBOX",
      eventSeq: 7n,
    });

    expect(parsed.id).toBe("eml-1");
    expect(parsed.accountId).toBe("acct-1");
    expect(parsed.folderPath).toBe("INBOX");
    expect(parsed.eventSeq).toBe(7n);
    expect(parsed.fromAddress).toBe('"Synthetic Sender" <sender@example.org>');
    expect(parsed.toAddresses).toEqual([
      '"Recipient One" <contact@sjer.red>',
      "second@example.com",
    ]);
    expect(parsed.deliveredTo).toBe("contact@sjer.red");
    expect(parsed.replyTo).toBe("replies@other.example");
    expect(parsed.returnPath).toBe("<bounce@mailer.example.org>");
    expect(parsed.subject).toBe(
      "Quarterly synthetic report with folded continuation line",
    );
    expect(parsed.receivedAt).toBe("2026-03-10T14:30:00.000Z");
    expect(parsed.inReplyTo).toBe("<parent-000@example.org>");
    expect(parsed.referencesHeader).toBe(
      "<root-000@example.org> <parent-000@example.org>",
    );
    expect(parsed.authenticationResults).toContain("dkim=pass");
    expect(parsed.listUnsubscribe).toBe("<mailto:unsub@example.org>");
    expect(parsed.listId).toBe("<news.example.org>");
    expect(parseXSpamScore(parsed.xSpamHeadersJson)).toBe(4.5);
    expect(parsed.excerptText).toBe(
      "Hello from a synthetic plain-text test email.",
    );
    expect(parsed.contentSha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  test("extracts text/plain from multipart/alternative and ignores attachments", () => {
    const plainBase64 = Buffer.from(
      "Preferred plain text body from multipart.",
      "utf8",
    ).toString("base64");

    const eml = [
      "From: alice@example.com",
      "To: bob@example.com",
      "Subject: Multipart fixture",
      'Content-Type: multipart/mixed; boundary="outer-bound"',
      "",
      "--outer-bound",
      'Content-Type: multipart/alternative; boundary="inner-bound"',
      "",
      "--inner-bound",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      plainBase64,
      "--inner-bound",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<html><body><p>HTML fallback should not win.</p></body></html>",
      "--inner-bound--",
      "--outer-bound",
      "Content-Type: text/plain; charset=utf-8",
      'Content-Disposition: attachment; filename="notes.txt"',
      "",
      "Attachment text should be ignored.",
      "--outer-bound--",
    ].join("\r\n");

    const parsed = parseRawEmlToIncomingEmail(toBytes(eml), {
      id: "eml-mp",
      accountId: "acct-1",
      folderPath: "INBOX",
    });

    expect(parsed.excerptText).toBe(
      "Preferred plain text body from multipart.",
    );
  });

  test("strips HTML tags and bounds excerpt length when only text/html is present", () => {
    const repeated = "Synthetic paragraph content. ".repeat(300);
    const eml = [
      "From: promo@example.com",
      "To: user@example.com",
      "Subject: HTML only fixture",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "<html><head><style>.x{color:red;}</style></head><body>",
      "<script>alert('ignore me');</script>",
      "<h1>Hello &amp; Welcome</h1>",
      `<p>${repeated}</p>`,
      "</body></html>",
    ].join("\r\n");

    const parsed = parseRawEmlToIncomingEmail(toBytes(eml), {
      id: "eml-html",
      accountId: "acct-1",
      folderPath: "Spam",
    });

    expect(parsed.excerptText).toBeDefined();
    expect(parsed.excerptText).toContain("Hello & Welcome");
    expect(parsed.excerptText).not.toContain("alert('ignore me')");
    expect(parsed.excerptText).not.toContain("color:red");
    expect((parsed.excerptText ?? "").length).toBeLessThanOrEqual(
      EXCERPT_MAX_CHARS,
    );
  });

  test("decodes RFC 2047 Base64 and Quoted-Printable headers", () => {
    const encodedSubject =
      "=?UTF-8?B?U3ludGhldGljIA==?= =?UTF-8?Q?Alert=3A_Caf=C3=A9?=";
    expect(decodeRfc2047HeaderValue(encodedSubject)).toBe(
      "Synthetic Alert: Café",
    );

    const eml = [
      "From: =?UTF-8?Q?Test_Sender?= <sender@example.com>",
      "To: contact@sjer.red",
      `Subject: ${encodedSubject}`,
      "",
      "Body text.",
    ].join("\r\n");

    const parsed = parseRawEmlToIncomingEmail(toBytes(eml), {
      id: "eml-2047",
      accountId: "acct-1",
      folderPath: "INBOX",
    });

    expect(parsed.fromAddress).toBe("Test Sender <sender@example.com>");
    expect(parsed.subject).toBe("Synthetic Alert: Café");
  });

  test("preserves raw Unicode RLO and homoglyph obfuscation for Stage 1 detection", () => {
    // RLO (U+202E) reversing "Invoice" + Cyrillic 'a' (U+0430) mixed with Latin in "PаyPal"
    const rawObfuscatedSubject = "\u{202E}eciovnI\u{202C} from P\u{0430}yPal";
    const encodedB64Subject = `=?UTF-8?B?${Buffer.from(rawObfuscatedSubject, "utf8").toString("base64")}?=`;

    const eml = [
      "From: spoof@example.com",
      "To: contact@sjer.red",
      `Subject: ${encodedB64Subject}`,
      "",
      "Please review.",
    ].join("\r\n");

    const parsed = parseRawEmlToIncomingEmail(toBytes(eml), {
      id: "eml-obf",
      accountId: "acct-1",
      folderPath: "Spam",
    });

    expect(parsed.subject).toBe(rawObfuscatedSubject);

    const report = detectUnicodeObfuscation(parsed);
    expect(report.hasObfuscation).toBe(true);
    expect(report.flags).toContain("bidi_overrides");
    expect(report.flags).toContain("mixed_script_confusables");
    expect(report.normalizedSubject).toBe("Invoice from PayPal");
  });
});

describe("computeEvalMetrics", () => {
  test("computes TP/FP/TN/FN, precision, recall, FPR, and Markdown table", () => {
    const metrics = computeEvalMetrics([
      { groundTruth: "spam", predictedSpam: true },
      { groundTruth: "spam", predictedSpam: true },
      { groundTruth: "spam", predictedSpam: true },
      { groundTruth: "spam", predictedSpam: false },
      { groundTruth: "ham", predictedSpam: false },
      { groundTruth: "ham", predictedSpam: false },
      { groundTruth: "ham", predictedSpam: false },
      { groundTruth: "ham", predictedSpam: true },
    ]);

    expect(metrics.total).toBe(8);
    expect(metrics.truePositives).toBe(3);
    expect(metrics.falsePositives).toBe(1);
    expect(metrics.trueNegatives).toBe(3);
    expect(metrics.falseNegatives).toBe(1);
    expect(metrics.precision).toBeCloseTo(0.75);
    expect(metrics.recall).toBeCloseTo(0.75);
    expect(metrics.falsePositiveRate).toBeCloseTo(0.25);
    expect(metrics.markdownTable).toContain("| True Positives (TP) | 3 |");
    expect(metrics.markdownTable).toContain("| False Positives (FP) | 1 |");
    expect(metrics.markdownTable).toContain("| Precision | 75.0% |");
    expect(metrics.markdownTable).toContain("| Recall | 75.0% |");
    expect(metrics.markdownTable).toContain(
      "| False Positive Rate (FPR) | 25.0% |",
    );
  });

  test("handles empty input without NaN", () => {
    const metrics = computeEvalMetrics([]);
    expect(metrics.total).toBe(0);
    expect(metrics.precision).toBe(0);
    expect(metrics.recall).toBe(0);
    expect(metrics.falsePositiveRate).toBe(0);
    expect(metrics.markdownTable).toContain("| Total Evaluated | 0 |");
  });
});
