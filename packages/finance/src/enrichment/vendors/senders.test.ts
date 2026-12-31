import { describe, expect, it } from "vitest";
import { parseAppleReceiptText } from "./apple.ts";
import { isFromDomain } from "./utils.ts";

describe("isFromDomain", () => {
  it.each([
    ["receipts@costco.com", true],
    ["Costco <receipts@mail.costco.com>", true],
    ["Costco <receipts@costco.com> (orders)", true],
    ['"receipts@costco.com" <someone@example.com>', false],
    ["Someone <someone@example.com> (receipts@costco.com)", false],
    ["receipts@costco.com.example.com", false],
    ["receipts@notcostco.com", false],
    ["", false],
  ])("%s", (from, expected) => {
    expect(isFromDomain(from, "costco.com")).toBe(expected);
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
