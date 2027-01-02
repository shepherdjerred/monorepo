import { expect, test } from "vitest";
import { cohortCsv } from "./csv.ts";
import { EXPLORE } from "./fixtures.ts";

test("the join week's size column is named for what it counts", () => {
  const [header, first] = cohortCsv(EXPLORE.cohorts);
  expect(header?.slice(0, 3)).toEqual(["week", "new_players", "window"]);
  expect(first?.[1]).toBe(EXPLORE.cohorts[0]?.size);
});
