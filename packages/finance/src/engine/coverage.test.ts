import { describe, expect, it } from "vitest";
import { ledgerCoverage } from "./coverage.ts";
import { monthsBetween } from "./months.ts";

/** One row in each month from `start` on. */
function account(accountId: string, start: string, last = "2030-04") {
  const day = start.slice(8);
  return monthsBetween(start.slice(0, 7), last).map((month) => ({
    accountId,
    date: `${month}-${day}`,
  }));
}

const MONTHS = monthsBetween("2027-12", "2030-04");

describe("ledgerCoverage", () => {
  it("starts when most accounts do, not when the first does", () => {
    const rows = [
      ...account("a", "2027-12-10"),
      ...account("b", "2028-03-10"),
      ...account("c", "2029-09-05"),
      ...account("d", "2029-09-06"),
      ...account("e", "2029-09-20"),
    ];
    const coverage = ledgerCoverage(rows, MONTHS);
    expect(coverage).toMatchObject({
      accounts: 5,
      startedBefore: 2,
      completeFrom: "2029-09",
    });
    expect(coverage.of("2029-08")).toBe("partial");
    expect(coverage.of("2029-09")).toBe("complete");
    expect(coverage.of("2030-04")).toBe("current");
  });

  it("skips a month whose accounts started after its first week", () => {
    const rows = ["a", "b", "c"].flatMap((id) => account(id, "2029-09-15"));
    expect(ledgerCoverage(rows, MONTHS).completeFrom).toBe("2029-10");
  });

  it("does not move for a card opened later", () => {
    const rows = [
      ...account("a", "2029-01-02"),
      ...account("b", "2029-01-03"),
      ...account("new", "2030-02-01"),
    ];
    expect(ledgerCoverage(rows, MONTHS).completeFrom).toBe("2029-01");
  });

  it("calls a month without rows missing, before and after the start", () => {
    const rows = [
      ...account("a", "2027-12-02", "2028-01"),
      ...account("a", "2028-03-02"),
    ].filter(({ date }) => !date.startsWith("2029-06"));
    const coverage = ledgerCoverage(rows, MONTHS);
    expect(coverage.of("2028-02")).toBe("missing");
    expect(coverage.of("2029-06")).toBe("missing");
    expect(coverage.of("2029-07")).toBe("complete");
  });

  it("has no complete month without rows", () => {
    expect(ledgerCoverage([], MONTHS)).toMatchObject({
      accounts: 0,
      completeFrom: null,
    });
  });
});
