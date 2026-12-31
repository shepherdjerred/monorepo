import { describe, expect, test } from "vitest";
import {
  isFinanceRelevantEmail,
  isFinanceSenderMail,
  senderAddressDomain,
} from "./relevance.ts";

describe("senderAddressDomain", () => {
  test.each([
    ["receipts@costco.com", "costco.com"],
    ['"Amazon.com" <auto-confirm@Amazon.com>', "amazon.com"],
    ["Apple <no_reply@email.apple.com>", "email.apple.com"],
    ['"a@chase.com" <x@example.com>', "example.com"],
    ["a@chase.com <x@example.com>", "example.com"],
    ["Venmo <venmo@venmo.com> (payments)", "venmo.com"],
    ["x@example.com (a@chase.com)", "example.com"],
    ["<x@example.com>, <a@chase.com>", null],
    ["chase.com", null],
    ["", null],
  ])("%s", (header, domain) => {
    expect(senderAddressDomain(header)).toBe(domain);
  });
});

describe("finance relevance", () => {
  test.each([
    "receipts@costco.com",
    "shipment-tracking@amazon.com",
    "documents@mailcenter.usaa.com",
    "venmo@venmo.com",
    "no_reply@email.apple.com",
    "example@myworkday.com",
    "alerts@schwab.com",
    "Example Loans <noreply@vwcredit.com>",
    "noreply@edfinancial.com",
  ])("accepts the parser sender %s", (sender) => {
    expect(isFinanceSenderMail({ sender, subject: "Hello" })).toBe(true);
  });

  test.each([
    '"chase.com" <x@example.com>',
    "alerts@chase.com.example.com",
    "alerts@notchase.com",
    "chase.com@example.com",
  ])("rejects the look-alike %s", (sender) => {
    expect(isFinanceRelevantEmail({ sender, subject: "Hello" })).toBe(false);
  });

  test("tells a shop's receipts from its advertising", () => {
    const bulk = {
      sender: "shop@amazon.com",
      listUnsubscribe: "<https://example.com/u>",
    };
    expect(isFinanceSenderMail({ ...bulk, subject: "Deals for you" })).toBe(
      false,
    );
    expect(isFinanceSenderMail({ ...bulk, subject: "Ordered: Widget" })).toBe(
      true,
    );
  });
});
