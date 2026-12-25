import { expect, test } from "vitest";
import { isDistinctSeriesTitle } from "./catalog.ts";

const named = (id: number, name: string, votes: number, original = name) => ({
  id,
  name,
  original_name: original,
  vote_count: votes,
});

// Ratings as TMDB listed them on 24 December 2026.
test("a barely rated namesake does not make a title ambiguous", () => {
  const sherlock = named(19_885, "Sherlock", 6988);
  expect(
    isDistinctSeriesTitle(sherlock, [
      sherlock,
      named(2, "Sherlock", 4),
      named(3, "Young Sherlock", 900),
    ]),
  ).toBe(true);
});

test("a remake people know keeps both titles ambiguous", () => {
  const american = named(2316, "The Office", 5852);
  const british = named(2996, "The Office", 1043);
  expect(isDistinctSeriesTitle(american, [american, british])).toBe(false);
  expect(isDistinctSeriesTitle(british, [american, british])).toBe(false);
});

test("a namesake is recognized by its original name and punctuation", () => {
  const series = named(1, "Dept. Q", 100);
  expect(
    isDistinctSeriesTitle(series, [series, named(2, "Other", 50, "Dept Q")]),
  ).toBe(false);
});

test("a namesake is recognized whatever its spacing", () => {
  const series = named(1, "Dan Da Dan", 100);
  expect(
    isDistinctSeriesTitle(series, [series, named(2, "Dandadan", 50)]),
  ).toBe(false);
});

test("a series nobody has rated yields to any rated namesake", () => {
  const upcoming = named(1, "Silo", 0);
  expect(isDistinctSeriesTitle(upcoming, [upcoming, named(2, "Silo", 1)])).toBe(
    false,
  );
  expect(isDistinctSeriesTitle(upcoming, [upcoming, named(2, "Silo", 0)])).toBe(
    true,
  );
});

test("a series its own search does not return stays ambiguous", () => {
  expect(isDistinctSeriesTitle(named(1, "Silo", 10), [])).toBe(false);
});
