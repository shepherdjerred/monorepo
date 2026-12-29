import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  allocateEqualSplitCents,
  allocateSplitCents,
  formatCents,
  parseDollarsToCents,
  ratioBps,
  sumCents,
} from "./money.ts";

describe("money engine", () => {
  test("parses dollar strings into exact signed cents", () => {
    expect(parseDollarsToCents("$1,234.56")).toBe(123_456n);
    expect(parseDollarsToCents("-1,234.56")).toBe(-123_456n);
    expect(parseDollarsToCents("($12.34)")).toBe(-1234n);
    expect(parseDollarsToCents("42.5")).toBe(4250n);
    expect(parseDollarsToCents("+100")).toBe(10_000n);
    expect(parseDollarsToCents("-0.00")).toBe(0n);
    expect(parseDollarsToCents("10.005")).toBe(1001n);
    expect(() => parseDollarsToCents("not-a-number")).toThrow();
    expect(() => parseDollarsToCents("($10.00")).toThrow();
  });

  test("formats cents cleanly with options", () => {
    expect(formatCents(123_456n)).toBe("$1,234.56");
    expect(formatCents(-123_456n)).toBe("-$1,234.56");
    expect(formatCents(-123_456n, { accountingParens: true })).toBe(
      "($1,234.56)",
    );
    expect(formatCents(500n, { showPlus: true })).toBe("+$5.00");
    expect(formatCents(0n, { showPlus: true })).toBe("$0.00");
  });

  test("computes basis point ratios safely", () => {
    expect(ratioBps(250n, 1000n)).toBe(2500);
    expect(ratioBps(100n, 0n)).toBe(0);
    expect(ratioBps(-50n, 200n)).toBe(-2500);
  });

  test("property: formatCents and parseDollarsToCents round-trip exactly", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -100_000_000_000n, max: 100_000_000_000n }),
        (cents) => {
          expect(parseDollarsToCents(formatCents(cents))).toBe(cents);
        },
      ),
    );
  });

  test("property: allocateSplitCents sums exactly to totalCents and preserves sign", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -10_000_000n, max: 10_000_000n }),
        fc.array(fc.bigInt({ min: 1n, max: 10_000n }), {
          minLength: 1,
          maxLength: 20,
        }),
        (totalCents, weights) => {
          const shares = allocateSplitCents(totalCents, weights);
          expect(shares).toHaveLength(weights.length);
          expect(sumCents(shares)).toBe(totalCents);
          for (const share of shares) {
            if (totalCents > 0n) {
              expect(share >= 0n).toBe(true);
            } else if (totalCents < 0n) {
              expect(share <= 0n).toBe(true);
            } else {
              expect(share).toBe(0n);
            }
          }
        },
      ),
    );
  });

  test("property: allocateEqualSplitCents sums exactly and differs by at most 1 cent", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -1_000_000n, max: 1_000_000n }),
        fc.integer({ min: 1, max: 25 }),
        (totalCents, count) => {
          const shares = allocateEqualSplitCents(totalCents, count);
          expect(shares).toHaveLength(count);
          expect(sumCents(shares)).toBe(totalCents);

          let min = shares[0] ?? 0n;
          let max = shares[0] ?? 0n;
          for (const s of shares) {
            if (s < min) min = s;
            if (s > max) max = s;
          }
          expect(max - min <= 1n).toBe(true);
        },
      ),
    );
  });
});
