import { describe, expect, test } from "vitest";
import { parseEdfinancialCsv } from "./edfinancial.ts";

// The servicer serves this file with an HTML doctype glued to the header, and
// states every payment's split outright.
const EXPORT =
  `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN">Date,Description,Principal,Interest,Fees,Total,\n` +
  `08/20/2026,PAYMENT,-$115.50,-$84.50,$0.00,-$200.00,\n` +
  `07/20/2026,PAYMENT,-$110.25,-$89.75,$0.00,-$200.00,\n` +
  `09/01/2023,CAPITALIZED INTEREST,$0.00,$0.00,$0.00,$0.00,\n` +
  `04/20/2021,DISBURSEMENT,"$15,000.00",$0.00,$0.00,"$15,000.00",\n`;

// A servicer correction: a reversal with positive amounts and the corrected
// payment, both dated the same day. Only the net is a real payment.
const CORRECTED =
  `Date,Description,Principal,Interest,Fees,Total,\n` +
  `07/20/2025,PAYMENT,$200.00,$0.00,$0.00,$200.00,\n` +
  `07/20/2025,PAYMENT,-$310.25,-$89.75,$0.00,-$400.00,\n` +
  `04/20/2021,DISBURSEMENT,"$15,000.00",$0.00,$0.00,"$15,000.00",\n`;

describe("parseEdfinancialCsv", () => {
  test("reads the split the servicer states, ignoring the doctype header", () => {
    const splits = parseEdfinancialCsv(EXPORT);

    expect(splits.map((s) => [s.date, s.principal, s.interest])).toEqual([
      ["2026-07-20", 110.25, 89.75],
      ["2026-08-20", 115.5, 84.5],
    ]);
    expect(splits.every((s) => s.origin === "stated")).toBe(true);
  });

  test("runs the balance down from the disbursement", () => {
    const splits = parseEdfinancialCsv(EXPORT);

    // 15,000.00 - 110.25, then - 115.50
    expect(splits[0]?.balanceAfter).toBe(14_889.75);
    expect(splits[1]?.balanceAfter).toBe(14_774.25);
  });

  test("nets a same-day reversal instead of emitting both rows", () => {
    // -310.25 + 200.00 = -110.25 principal against -89.75 interest, which is
    // the $200.00 that actually left the account.
    const splits = parseEdfinancialCsv(CORRECTED);

    expect(splits).toHaveLength(1);
    expect(splits[0]?.amount).toBe(200);
    expect(splits[0]?.principal).toBe(110.25);
    expect(splits[0]?.interest).toBe(89.75);
  });

  test("rejects a file whose columns do not add up", () => {
    // Misreading a column is the failure this guards: a split whose legs do
    // not sum to the payment would be written onto a real transaction.
    const wrong =
      `Date,Description,Principal,Interest,Fees,Total,\n` +
      `08/20/2026,PAYMENT,-$15.50,-$84.50,$0.00,-$200.00,\n`;

    expect(() => parseEdfinancialCsv(wrong)).toThrow(/is not the 200.00 paid/);
  });

  test("ignores a date that nets to nothing", () => {
    const reversalOnly =
      `Date,Description,Principal,Interest,Fees,Total,\n` +
      `07/20/2025,PAYMENT,$200.00,$0.00,$0.00,$200.00,\n` +
      `07/20/2025,PAYMENT,-$200.00,$0.00,$0.00,-$200.00,\n`;

    expect(parseEdfinancialCsv(reversalOnly)).toEqual([]);
  });
});
