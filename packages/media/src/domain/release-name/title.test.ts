import { expect, test } from "vitest";
import { isTitle } from "#domain/release-name/title.ts";

test.each([
  ["Chicago PD", "Chicago P.D."],
  ["Dandadan", "Dan Da Dan"],
  [
    "ReZERO Starting Life in Another World",
    "Re:ZERO -Starting Life in Another World-",
  ],
  ["Big Bang Theory", "The Big Bang Theory"],
  ["Blade Runner The Final Cut", "Blade Runner"],
  ["Fight Club 10th Anniversary Edition", "Fight Club"],
  ["Avatar Extended Collector's Edition", "Avatar"],
])("%s is %s", (release, title) => {
  expect(isTitle(release, [title])).toBe(true);
});

test.each([
  ["Young Sherlock", "Sherlock"],
  ["Chicago PD", "Chicago Fire"],
  ["The Avengers Extras", "The Avengers"],
  ["Final Cut", "Cut"],
])("%s is not %s", (release, title) => {
  expect(isTitle(release, [title])).toBe(false);
});
