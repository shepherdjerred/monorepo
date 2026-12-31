import { expect, it } from "vitest";
import {
  cents,
  dollars,
  longMonth,
  percentOfBps,
  shortDay,
  shortDollars,
  signedDollars,
} from "./format.ts";
import { readDetail, readTransactionSearch } from "./search.ts";

it("writes money with a real minus, and never a minus zero", () => {
  expect(dollars(-1234.5)).toBe("\u{2212}$1,234");
  expect(dollars(-0.4)).toBe("$0");
  expect(signedDollars(12.6)).toBe("+$13");
  expect(signedDollars(0.2)).toBe("$0");
  expect(cents(-1.5)).toBe("\u{2212}$1.50");
  expect(shortDollars(206_400)).toBe("$206K");
  expect(shortDollars(-1_250_000)).toBe("\u{2212}$1.25M");
  expect(percentOfBps(-1234)).toBe("\u{2212}12%");
});

it("adds the year only when it is not this one", () => {
  expect(shortDay("2030-01-05", "2030-04-01")).toBe("Jan 5");
  expect(shortDay("2029-01-05", "2030-04-01")).toBe("Jan 5, 2029");
  expect(longMonth("2029-12", "2030-04-01")).toBe("December 2029");
});

it("ignores what it does not know in an address", () => {
  expect(readDetail({ tx: "abc", figure: "nonsense" })).toMatchObject({
    tx: "abc",
    figure: undefined,
  });
  expect(
    readTransactionSearch({ search: 42, month: "2030-13", show: "hidden" }),
  ).toMatchObject({ search: "42", month: undefined, show: "hidden" });
});
