import { expect, test } from "vitest";
import {
  DEFAULT_SEARCH_ROUTE,
  parseChronoSearch,
  parseFrontSearch,
  parsePageSearch,
  parseSearchRoute,
} from "./search-params.ts";

test("a page outside the list opens the first page", () => {
  expect(parsePageSearch({ page: "3" })).toEqual({ page: 3 });
  for (const page of [undefined, 0, 21, 1.5, "x"]) {
    expect(parsePageSearch({ page })).toEqual({ page: 1 });
  }
});

test("chrono and past ignore values they do not know", () => {
  expect(parseChronoSearch({ filter: "top20" })).toEqual({ filter: "top20" });
  expect(parseChronoSearch({ filter: "top5" })).toEqual({ filter: undefined });
  expect(parseFrontSearch({ day: "2026-12-24", page: 2 })).toEqual({
    day: "2026-12-24",
    page: 2,
  });
  expect(parseFrontSearch({ day: "yesterday" })).toEqual({
    day: undefined,
    page: 1,
  });
});

test("search keeps the valid parts of an address", () => {
  expect(parseSearchRoute({})).toEqual(DEFAULT_SEARCH_ROUTE);
  expect(
    parseSearchRoute({
      q: 1984,
      type: "comment",
      sort: "newest",
      author: " pg ",
      minPoints: "50",
      page: 2,
    }),
  ).toEqual({
    q: "1984",
    type: "comment",
    sort: "relevance",
    range: "all",
    author: "pg",
    minPoints: 50,
    page: 2,
  });
});
