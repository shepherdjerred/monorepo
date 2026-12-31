import { describe, expect, it } from "vitest";
import { isAmazonEmail } from "./amazon.ts";
import { isAppleEmail, parseAppleReceiptText } from "./apple.ts";
import { isCostcoEmail } from "./costco.ts";
import { isLoanStatementEmail } from "./loan-statement.ts";
import { isSchwabEquityEmail } from "./schwab-equity.ts";
import { isUsaaEmail } from "./usaa.ts";
import { isFromDomain } from "./utils.ts";
import { isVenmoEmail } from "./venmo.ts";
import { isWorkdayPayslipEmail } from "./workday-payslip.ts";

describe("isFromDomain", () => {
  it.each([
    ["receipts@costco.com", true],
    ["Costco <receipts@mail.costco.com>", true],
    ["Costco <receipts@costco.com> (orders)", true],
    ['"receipts@costco.com" <someone@example.com>', false],
    ["Someone <someone@example.com> (receipts@costco.com)", false],
    ["receipts@costco.com.example.com", false],
    ["receipts@notcostco.com", false],
    ["receipts@costco.com, someone@example.com", false],
    ["<someone@example.com> <receipts@costco.com>", false],
    ["someone@example.com <receipts@costco.com>", false],
    ["someone@example.com@costco.com", false],
    ["Costco costco.com", false],
    ["costco.com", false],
    ["", false],
  ])("%s", (from, expected) => {
    expect(isFromDomain(from, "costco.com")).toBe(expected);
  });
});

describe("who may send a receipt or statement", () => {
  it.each([
    ["usaa.com", "USAA auto and property insurance", isUsaaEmail],
    ["costco.com", "Your Costco Warehouse Receipt", isCostcoEmail],
    ["amazon.com", "Ordered: Example item", isAmazonEmail],
    ["myworkday.com", "Workday Payslip Available", isWorkdayPayslipEmail],
    ["apple.com", "Your receipt from Apple.", isAppleEmail],
    ["venmo.com", "You paid Jane Example $20.00", isVenmoEmail],
    ["schwab.com", "Restricted Stock Release", isSchwabEquityEmail],
    ["edfinancial.com", "Payment received", isLoanStatementEmail],
  ])("only %s", (domain, subject, isTheirs) => {
    const from = (fromAddress: string) =>
      isTheirs({
        id: "email",
        subject,
        fromAddress,
        receivedAt: "2030-04-10T12:00:00.000Z",
        excerptText: "Pay Period Begin",
      });
    expect(from(`Example <no-reply@mail.${domain}>`)).toBe(true);
    for (const forged of [
      `no-reply@${domain}.evil.test`,
      `no-reply@not${domain}`,
      `${domain} <no-reply@evil.test>`,
      `"no-reply@${domain}" <no-reply@evil.test>`,
      `no-reply@evil.test (${domain})`,
    ]) {
      expect(from(forged)).toBe(false);
    }
  });
});

describe("Apple receipt lines", () => {
  it("does not take the payment row for an item", () => {
    const receipt = parseAppleReceiptText(
      [
        "ORDER ID: MK0000000X",
        "Example App $5.00",
        "Subtotal $5.00",
        "Tax $0.50",
        "Visa 0000 $5.50",
      ].join("\n"),
    );
    expect(receipt?.items.map((item) => item.title)).toEqual(["Example App"]);
  });

  it("keeps an item whose title starts like the subtotal row", () => {
    const receipt = parseAppleReceiptText(
      [
        "ORDER ID: MK0000000X",
        "Example App $4.00",
        "Subtotal Calculator $5.00",
        "Subtotal $9.00",
        "Visa 0000 $9.00",
      ].join("\n"),
    );
    expect(receipt?.items.map((item) => item.title)).toEqual([
      "Example App",
      "Subtotal Calculator",
    ]);
  });
});
