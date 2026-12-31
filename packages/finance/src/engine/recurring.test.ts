import { describe, expect, test } from "vitest";
import {
  addCadenceToDate,
  detectRecurringSeries,
  findPriceChange,
  hasSteadyPrice,
} from "./recurring.ts";

const monthly = (...amounts: readonly bigint[]) =>
  amounts.map((amountCents, index) => ({
    date: `2026-0${String(index + 1)}-15`,
    amountCents,
  }));

describe("recurring engine", () => {
  test("detects monthly, biweekly, and annual cadences and projects next due date", () => {
    const series = detectRecurringSeries([
      // Monthly Example Stream
      {
        date: "2026-01-15",
        amountCents: -1549n,
        merchantName: "Example Stream",
      },
      {
        date: "2026-02-15",
        amountCents: -1549n,
        merchantName: "Example Stream",
      },
      {
        date: "2026-03-15",
        amountCents: -1799n,
        merchantName: "Example Stream",
      },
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
      // Annual Example Club
      {
        date: "2025-03-01",
        amountCents: -13_900n,
        merchantName: "Example Club",
      },
      {
        date: "2026-03-01",
        amountCents: -13_900n,
        merchantName: "Example Club",
      },
    ]);

    const byMerchant = new Map(series.map((s) => [s.merchantName, s]));
    expect(byMerchant.get("Example Stream")?.cadence).toBe("monthly");
    expect(byMerchant.get("Example Stream")?.nextDueDate).toBe("2026-04-15");

    expect(byMerchant.get("Acme Payroll")?.cadence).toBe("biweekly");
    expect(byMerchant.get("Acme Payroll")?.nextDueDate).toBe("2026-02-13");

    expect(byMerchant.get("Example Club")?.cadence).toBe("annual");
    expect(byMerchant.get("Example Club")?.nextDueDate).toBe("2027-03-01");
  });

  test("clamps month-end due dates cleanly", () => {
    expect(addCadenceToDate("2026-01-31", "monthly")).toBe("2026-02-28");
    expect(addCadenceToDate("2024-01-31", "monthly")).toBe("2024-02-29");
    expect(addCadenceToDate("2026-01-31", "quarterly")).toBe("2026-04-30");
  });

  test("finds a price rise, and when it started", () => {
    expect(findPriceChange(monthly(-1549n, -1549n, -1799n))).toEqual({
      previousCents: 1549n,
      currentCents: 1799n,
      since: "2026-03-15",
    });
    expect(
      findPriceChange(monthly(-1549n, -1549n, -1799n, -1799n))?.since,
    ).toBe("2026-03-15");
  });

  test("does not call a metered bill or a few cents a price change", () => {
    expect(findPriceChange(monthly(-5000n, -5010n))).toBeNull();
    expect(findPriceChange(monthly(-8000n, -9500n, -7000n, -9900n))).toBeNull();
    expect(findPriceChange(monthly(-1549n, -1799n))).toBeNull();
    expect(findPriceChange([])).toBeNull();
  });

  test("knows whether the next charge can be predicted", () => {
    expect(hasSteadyPrice(monthly(-1549n, -1549n, -1549n))).toBe(true);
    expect(hasSteadyPrice(monthly(-8000n, -9500n, -7000n))).toBe(false);
  });
});
