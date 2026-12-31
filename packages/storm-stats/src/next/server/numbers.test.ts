import { expect, test } from "vitest";
import { decimalText, hourCount, hoursText, percentText } from "./numbers.ts";

test("a decimal stays only where it says something", () => {
  expect([41, 41.4, 0, 100].map((value) => percentText(value))).toEqual([
    "41%",
    "41.4%",
    "0%",
    "100%",
  ]);
  expect([34, 20.05, 1000].map((value) => decimalText(value))).toEqual([
    "34",
    "20.1",
    "1,000",
  ]);
  expect(
    [0, 0.05, 4, 4.5, 17, 17.4, 1234.4].map((value) => hoursText(value)),
  ).toEqual(["0h", "3m", "4h", "4.5h", "17h", "17h", "1,234h"]);
  expect([4.5, 17.4].map((value) => hourCount(value))).toEqual(["4.5", "17"]);
});
