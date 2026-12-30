import { describe, expect, test } from "vitest";
import { mergeVestEvents, parseEquityAwardsCsv } from "./parser.ts";

const HEADER =
  '"Date","Action","Symbol","Description","Quantity","FeesAndCommissions","DisbursementElection","Amount","AwardDate","AwardId","FairMarketValuePrice","SalePrice","SharesSoldWithheldForTaxes","NetSharesDeposited","Taxes"';

const SAMPLE = [
  HEADER,
  '"06/20/2026","Lapse","ACME","Restricted Stock Lapse","400","","","","","","","","","",""',
  '"","","","","","","","","10/10/2024","900000001","$25.50","","160","240","$4,080.00"',
  '"06/20/2026","Lapse","ACME","Restricted Stock Lapse","200","","","","","","","","","",""',
  '"","","","","","","","","04/09/2025","900000002","$25.50","","80","120","$2,040.00"',
  '"03/20/2026","Lapse","ACME","Restricted Stock Lapse","200","","","","","","","","","",""',
  '"","","","","","","","","04/09/2025","900000002","$24.00","","80","120","$1,920.00"',
].join("\n");

describe("parseEquityAwardsCsv", () => {
  test("groups the awards that release on one date into one event", () => {
    const events = parseEquityAwardsCsv(SAMPLE);
    expect(events.map((e) => e.vestDate)).toEqual(["2026-03-20", "2026-06-20"]);
    expect(events[1]?.awards).toHaveLength(2);
  });

  test("takes the quantity from the parent row and the rest from the detail row", () => {
    const [, june] = parseEquityAwardsCsv(SAMPLE);
    expect(june?.awards[0]).toEqual({
      awardDate: "2024-10-10",
      awardId: "900000001",
      quantity: 400,
      fairMarketValue: 25.5,
      sharesWithheldForTaxes: 160,
      netSharesDeposited: 240,
      taxes: 4080,
    });
  });

  test("ignores actions that are not a lapse", () => {
    const sale = [
      HEADER,
      '"05/01/2026","Sale","ACME","Share Sale","500","","","$12,500.00","","","","$25.00","","",""',
      '"","","","","","","","","10/10/2024","900000001","","$25.00","","",""',
    ].join("\n");
    expect(parseEquityAwardsCsv(sale)).toEqual([]);
  });

  test("a parent with no detail row contributes no award", () => {
    const orphan = [
      HEADER,
      '"06/20/2026","Lapse","ACME","Restricted Stock Lapse","400","","","","","","","","","",""',
    ].join("\n");
    expect(parseEquityAwardsCsv(orphan)).toEqual([]);
  });
});

describe("mergeVestEvents", () => {
  // Schwab exports cover a trailing window, so consecutive exports
  // overlap: the June 2026 lapse appears in both the September and the
  // November export. Reading only the newest silently drops March.
  test("unions windows and dedupes overlapping events", () => {
    const older = parseEquityAwardsCsv(SAMPLE);
    const newer = parseEquityAwardsCsv(
      [
        HEADER,
        '"09/20/2026","Lapse","ACME","Restricted Stock Lapse","400","","","","","","","","","",""',
        '"","","","","","","","","10/10/2024","900000001","$26.00","","150","250","$3,900.00"',
        '"06/20/2026","Lapse","ACME","Restricted Stock Lapse","400","","","","","","","","","",""',
        '"","","","","","","","","10/10/2024","900000001","$25.50","","160","240","$4,080.00"',
        '"06/20/2026","Lapse","ACME","Restricted Stock Lapse","200","","","","","","","","","",""',
        '"","","","","","","","","04/09/2025","900000002","$25.50","","80","120","$2,040.00"',
      ].join("\n"),
    );
    const merged = mergeVestEvents(older, newer);
    expect(merged.map((e) => e.vestDate)).toEqual([
      "2026-03-20",
      "2026-06-20",
      "2026-09-20",
    ]);
    expect(merged[1]?.awards).toHaveLength(2);
  });
});
