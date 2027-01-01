import { expect, test } from "vitest";
import { periodContaining, shiftDay } from "./periods.ts";

test("an issuer anniversary returns to leap day without a gap", () => {
  const anchor = "2028-02-29";
  expect(periodContaining("2032-02-28", anchor, 12)).toEqual({
    start: "2031-02-28",
    end: "2032-02-28",
  });
  expect(periodContaining("2032-02-29", anchor, 12)).toEqual({
    start: "2032-02-29",
    end: "2033-02-27",
  });
});

test("calendar periods cover their final day even before the anchor year", () => {
  expect(periodContaining("2030-06-30", "2031-01-01", 6)).toEqual({
    start: "2030-01-01",
    end: "2030-06-30",
  });
  expect(periodContaining("2030-07-01", "2031-01-01", 3)).toEqual({
    start: "2030-07-01",
    end: "2030-09-30",
  });
});

test("multi-year periods use the original anchor across renewals", () => {
  expect(periodContaining("2035-11-02", "2027-11-03", 48)).toEqual({
    start: "2031-11-03",
    end: "2035-11-02",
  });
  expect(shiftDay("2035-11-02", 1)).toBe("2035-11-03");
});
