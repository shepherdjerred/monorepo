import { describe, expect, test } from "vitest";
import {
  addCadenceToDate,
  detectPriceChanges,
  detectRecurringSeries,
} from "./recurring.ts";

describe("recurring engine", () => {
  test("detects monthly, biweekly, and annual cadences and projects next due date", () => {
    const series = detectRecurringSeries([
      // Monthly Netflix
      { date: "2026-01-15", amountCents: -1549n, merchantName: "Netflix" },
      { date: "2026-02-15", amountCents: -1549n, merchantName: "Netflix" },
      { date: "2026-03-15", amountCents: -1799n, merchantName: "Netflix" },
      // Biweekly Paycheck
      {
        date: "2026-01-02",
        amountCents: 420_000n,
        merchantName: "Acme Payroll",
      },
      {
        date: "2026-01-16",
        amountCents: 420_000n,
        merchantName: "Acme Payroll",
      },
      {
        date: "2026-01-30",
        amountCents: 420_000n,
        merchantName: "Acme Payroll",
      },
      // Annual Amazon Prime
      {
        date: "2025-03-01",
        amountCents: -13_900n,
        merchantName: "Amazon Prime",
      },
      {
        date: "2026-03-01",
        amountCents: -13_900n,
        merchantName: "Amazon Prime",
      },
    ]);

    const byMerchant = new Map(series.map((s) => [s.merchantName, s]));
    expect(byMerchant.get("Netflix")?.cadence).toBe("monthly");
    expect(byMerchant.get("Netflix")?.nextDueDate).toBe("2026-04-15");

    expect(byMerchant.get("Acme Payroll")?.cadence).toBe("biweekly");
    expect(byMerchant.get("Acme Payroll")?.nextDueDate).toBe("2026-02-13");

    expect(byMerchant.get("Amazon Prime")?.cadence).toBe("annual");
    expect(byMerchant.get("Amazon Prime")?.nextDueDate).toBe("2027-03-01");
  });

  test("clamps month-end due dates cleanly", () => {
    expect(addCadenceToDate("2026-01-31", "monthly")).toBe("2026-02-28");
    expect(addCadenceToDate("2024-01-31", "monthly")).toBe("2024-02-29");
    expect(addCadenceToDate("2026-01-31", "quarterly")).toBe("2026-04-30");
  });

  test("detects subscription price hikes while ignoring minor noise", () => {
    const changes = detectPriceChanges([
      { date: "2026-01-15", amountCents: -1549n, merchantName: "Netflix" },
      { date: "2026-02-15", amountCents: -1549n, merchantName: "Netflix" },
      { date: "2026-03-15", amountCents: -1799n, merchantName: "Netflix" },
      // Tiny 10 cent jitter should be ignored
      { date: "2026-01-01", amountCents: -5000n, merchantName: "Utility Co" },
      { date: "2026-02-01", amountCents: -5010n, merchantName: "Utility Co" },
    ]);

    expect(changes).toHaveLength(1);
    expect(changes[0]?.merchantName).toBe("Netflix");
    expect(changes[0]?.deltaCents).toBe(250n);
    expect(changes[0]?.direction).toBe("increase");
    expect(changes[0]?.effectiveDate).toBe("2026-03-15");
  });
});
